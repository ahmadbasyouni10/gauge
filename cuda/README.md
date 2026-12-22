# How quickly can the GPU read a large buffer?

This optional experiment reads synthetic vectors in GPU memory and checks the result against a CPU calculation. The reported figure is **effective input bandwidth**. Run it after your coding experiments so the measurements do not compete. No chat server, model, source repository or API key is needed.

## Isolated setup on Linux or WSL 2

Use Python 3.12 on x86-64, an NVIDIA GPU with compute capability 7.5 or newer and a driver compatible with CUDA 12.9 PTX. On WSL, GPU access comes from the Windows driver. Follow [NVIDIA’s WSL guide](https://docs.nvidia.com/cuda/wsl-user-guide/index.html) and leave the Linux display driver alone. The packages below provide Python bindings and the runtime compiler. An installed CUDA toolkit and `nvcc` are unnecessary for this experiment.

From the repository root, in Bash, create an isolated environment in a temporary directory. These commands assume Python’s `venv` and pip are available.

```bash
envdir="$(mktemp -d)"
python3.12 -m venv "$envdir"
py="$envdir/bin/python"
"$py" -m pip install --no-cache-dir --only-binary=:all: -r cuda/requirements.txt
"$py" -B -m unittest discover -s cuda -v
"$py" -B cuda/bandwidth.py
```

The tests exercise the CPU reference and rate calculations. The last command only compiles the two kernels into PTX with [NVRTC](https://docs.nvidia.com/cuda/nvrtc/index.html). Expect `"mode": "compile_only"`. These steps neither create a CUDA context nor measure the GPU.

If NVRTC is installed but its shared library cannot be found, prepend the wheel’s library path for this shell only and retry compilation.

```bash
lib="$("$py" -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')"
export LD_LIBRARY_PATH="$lib/nvidia/cuda_nvrtc/lib:/usr/lib/wsl/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
```

## Opt into device work

Close other GPU workloads for a quiet measurement. The default run uses one visible GPU, a 256 MiB input, a 128 KiB output and a private CUDA context. It checks for at least 256 MiB of spare VRAM beyond the buffers after creating the context. CUDA releases the allocations when the [private context is destroyed](https://docs.nvidia.com/cuda/cuda-driver-api/group__CUDA__CTX.html). The probe disables its own persistent JIT cache unless configured otherwise.

```bash
"$py" -B cuda/bandwidth.py --run
"$py" -B cuda/bandwidth.py --run --device 0 --mib 512 --repeats 9
```

Use `--mib 64` on a small device. For an optional local record, redirect successful stdout to a fresh JSON file in `runs/`. The schema `gauge.cuda.read.v1` is separate from llama-bench and agent reports. The browser's Run history accepts llama-bench measurements only.

## Follow a single sample

1. [Read the CUDA source](read_bandwidth.cu). The initializer generates four independent arithmetic sequences in each 16-byte vector. An extra tile tag distinguishes high-index blocks after unsigned overflow.
2. Each block has 256 threads. A thread loads 16 vectors. Adjacent lanes read adjacent vectors, so each block covers 64 KiB. Each 32-thread warp reduces its values to one 32-bit sum. Every read contributes to that result.
3. [Read the Python host](bandwidth.py). It computes the expected sum for each warp from an arithmetic progression. Two warmup passes precede the first check. The measured region brackets eight whole-buffer passes with [CUDA events](https://docs.nvidia.com/cuda/cuda-driver-api/group__CUDA__EVENT.html). Initialization, PTX compilation, host copies and validation happen outside those events.
4. The host checks the final checksum array after each timed sample, along with the warmup result. A mismatch stops the run. The [CPU tests](test_bandwidth.py) also compare the formula with direct lane-by-lane sums. A checksum can catch corruption. It cannot prove that every intermediate read was correct.

## Read the JSON

[Example result](rtx3060.json) from one computer, an RTX 3060 under WSL 2 with NVRTC 12.9. The app doesn’t read this file. Expect different numbers on another GPU. The median pass took 0.854 ms for 256 MiB of requested reads, or 314.4 GB/s. The CPU verified the output checksums. This diagnostic runs separately from the model workloads.

| Field | Meaning |
| --- | --- |
| `samples_ms` | Event duration per group of eight reads, in milliseconds |
| `median_ms_per_pass` | Median duration divided by eight |
| `median_read_GB_s` | Median of the input rates, in decimal GB per second |
| `cache_warning` | L2 size unknown or input smaller than four times L2. Try a larger working set. |
| `validated` | All final per-warp checksums matched in every group |

```text
effective input GB/s = input bytes × passes / (milliseconds × 1,000,000)
```

[NVIDIA's bandwidth guide](https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html#bandwidth) distinguishes requested bytes from traffic at the memory controller. Here the numerator counts input only. Timing includes the reductions, checksum writes, scheduling and any gaps between launches. The cache warning is a heuristic. Even a large buffer does not prove where the bytes came from.

**How this relates to decoding.** If a hypothetical step streams 6 GB through a path sustaining 300 GB/s, that read alone takes about 20 ms. Those numbers are illustrative. Actual inference can involve quantization, expert routing, prior-token cache reads, attention, CPU work, interconnect transfers and batching. Keep measured tokens per second in the inference report. Do not turn this isolated kernel into a model speed claim.

For the launch mechanics, see the [CUDA Python bindings walkthrough](https://nvidia.github.io/cuda-python/cuda-bindings/12.9.0/overview.html).
