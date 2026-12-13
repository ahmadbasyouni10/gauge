"""Small opt-in CUDA read benchmark. The default mode only compiles PTX."""

import argparse
import ctypes
import json
import math
import os
import statistics
import sys
from pathlib import Path

THREADS = 256
WARP = 32
VECTORS_PER_THREAD = 16
TILE_BYTES = THREADS * VECTORS_PER_THREAD * 16
PASSES = 8
MIB = 1024**2


def check(call, *args):
    status, *values = call(*args)
    if status.value:
        raise RuntimeError(f"{call.__name__} failed: {status.name}")
    return values[0] if len(values) == 1 else tuple(values)


def compile_ptx(nvrtc):
    source = Path(__file__).with_name("read_bandwidth.cu").read_bytes()
    options = [b"--gpu-architecture=compute_75", f"-DVECTORS_PER_THREAD={VECTORS_PER_THREAD}".encode()]
    program = check(nvrtc.nvrtcCreateProgram, source, b"read_bandwidth.cu", 0, [], [])
    try:
        (status,) = nvrtc.nvrtcCompileProgram(program, len(options), options)
        if status.value:
            log = bytearray(check(nvrtc.nvrtcGetProgramLogSize, program))
            check(nvrtc.nvrtcGetProgramLog, program, log)
            raise RuntimeError(log.decode(errors="replace").rstrip("\0"))
        ptx = bytearray(check(nvrtc.nvrtcGetPTXSize, program))
        check(nvrtc.nvrtcGetPTX, program, ptx)
        return ptx
    finally:
        check(nvrtc.nvrtcDestroyProgram, program)


def expected_checksum(warp):
    """Sum the arithmetic progressions independently of GPU iteration order."""
    block, lane_group = divmod(warp, THREADS // WARP)
    first = block * THREADS * VECTORS_PER_THREAD + lane_group * WARP
    count = WARP * VECTORS_PER_THREAD
    last = first + WARP - 1 + THREADS * (VECTORS_PER_THREAD - 1)
    indices = count * (first + last) // 2
    slope = 0x9E3779B9 + 0x85EBCA6B + 0xC2B2AE35 + 0x27D4EB2D
    return (indices * slope + count * (7 + 13 + 31 + 17 + block)) & 0xFFFFFFFF


def verify(actual, expected):
    if len(actual) != len(expected):
        raise ValueError("Incomplete checksum output.")
    for warp, (got, want) in enumerate(zip(actual, expected)):
        if got != want:
            raise ValueError(f"Checksum mismatch at warp {warp}: {got} != {want}")


def summarize(size, samples_ms):
    if not samples_ms or not all(math.isfinite(x) and x > 0 for x in samples_ms):
        raise ValueError("Invalid event timing.")
    rates = [size * PASSES / (ms * 1e6) for ms in samples_ms]
    return {
        "samples_ms": samples_ms,
        "read_GB_s": rates,
        "median_read_GB_s": statistics.median(rates),
        "median_ms_per_pass": statistics.median(samples_ms) / PASSES,
    }


def launch(cu, kernel, blocks, *addresses):
    # cuLaunchKernel expects an array of pointers to the argument values.
    pointers = [ctypes.c_uint64(int(addr)) for addr in addresses]
    params = (ctypes.c_void_p * len(pointers))(*(ctypes.addressof(p) for p in pointers))
    check(cu.cuLaunchKernel, kernel, blocks, 1, 1, THREADS, 1, 1, 0, 0, ctypes.addressof(params), 0)


def measure(cu, ptx, device, mib, repeats):
    check(cu.cuInit, 0)
    gpu = check(cu.cuDeviceGet, device)

    def attribute(name):
        key = getattr(cu.CUdevice_attribute, "CU_DEVICE_ATTRIBUTE_" + name)
        return check(cu.cuDeviceGetAttribute, key, gpu)

    capability = (attribute("COMPUTE_CAPABILITY_MAJOR"), attribute("COMPUTE_CAPABILITY_MINOR"))
    if capability < (7, 5):
        raise ValueError("This PTX build requires compute capability 7.5 or newer.")
    name = check(cu.cuDeviceGetName, 256, gpu).split(b"\0")[0].decode(errors="replace")
    l2 = attribute("L2_CACHE_SIZE")
    size = mib * MIB
    blocks = size // TILE_BYTES
    warps = blocks * (THREADS // WARP)
    expected = [expected_checksum(i) for i in range(warps)]
    host = (ctypes.c_uint32 * warps)()
    # A private context owns the allocations, events and loaded module.
    context = check(cu.cuCtxCreate, 0, gpu)
    try:
        image = (ctypes.c_char * len(ptx)).from_buffer(ptx)
        module = check(cu.cuModuleLoadData, ctypes.addressof(image))
        init = check(cu.cuModuleGetFunction, module, b"initialize")
        read = check(cu.cuModuleGetFunction, module, b"read_tiles")
        free, _ = check(cu.cuMemGetInfo)
        if free < size + ctypes.sizeof(host) + 256 * MIB:
            raise ValueError("Insufficient free VRAM including 256 MiB headroom. Try a smaller --mib.")
        data = check(cu.cuMemAlloc, size)
        sums = check(cu.cuMemAlloc, ctypes.sizeof(host))
        start = check(cu.cuEventCreate, 0)
        stop = check(cu.cuEventCreate, 0)
        launch(cu, init, blocks * VECTORS_PER_THREAD, data)

        def validate():
            check(cu.cuMemcpyDtoH, ctypes.addressof(host), sums, ctypes.sizeof(host))
            verify(host, expected)

        for _ in range(2):
            launch(cu, read, blocks, data, sums)
        validate()
        times = []
        for _ in range(repeats):
            check(cu.cuMemsetD32, sums, 0, warps)
            check(cu.cuEventRecord, start, 0)
            for _ in range(PASSES):
                launch(cu, read, blocks, data, sums)
            check(cu.cuEventRecord, stop, 0)
            check(cu.cuEventSynchronize, stop)
            times.append(check(cu.cuEventElapsedTime, start, stop))
            validate()
        return {
            "schema": "gauge.cuda.read.v1",
            "device": device,
            "name": name,
            "compute_capability": ".".join(map(str, capability)),
            "cuda_driver_api": check(cu.cuDriverGetVersion),
            "l2_bytes": l2,
            "input_bytes_per_pass": size,
            "output_bytes_per_pass": ctypes.sizeof(host),
            "passes_per_sample": PASSES,
            "checksums_per_validation": warps,
            "validated": True,
            "cache_warning": l2 <= 0 or size < 4 * l2,
            **summarize(size, times),
        }
    finally:
        check(cu.cuCtxDestroy, context)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", action="store_true", help="run on the GPU after compilation")
    parser.add_argument("--device", type=int, default=0, help="visible CUDA device index")
    parser.add_argument("--mib", type=int, choices=[32, 64, 128, 256, 512, 1024], default=256)
    parser.add_argument("--repeats", type=int, choices=range(3, 32), metavar="3..31", default=7)
    args = parser.parse_args()
    if args.device < 0:
        parser.error("--device must be nonnegative")
    os.environ.setdefault("CUDA_CACHE_DISABLE", "1")
    try:
        from cuda.bindings import nvrtc

        ptx = compile_ptx(nvrtc)
        report = {"nvrtc": ".".join(map(str, check(nvrtc.nvrtcVersion))), "ptx_bytes": len(ptx)}
        if args.run:
            from cuda.bindings import driver

            report.update(measure(driver, ptx, args.device, args.mib, args.repeats))
        else:
            report["mode"] = "compile_only"
        print(json.dumps(report, indent=2, allow_nan=False))
    except (ImportError, OSError, RuntimeError, ValueError) as error:
        print(f"CUDA probe failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
