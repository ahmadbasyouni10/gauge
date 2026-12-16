# Verified local files and llama.cpp

`gauge-acquire` downloads public files into storage owned by Gauge and verifies a
pinned [llama.cpp release](https://github.com/ggml-org/llama.cpp/releases/tag/b13171).
The crate never launches a binary, starts inference, installs drivers or sends telemetry.

## Calling it

- Call `resolve_engine(root, backend, locations, false)` locally. The returned byte count includes
  both archives for CUDA. `installed` checks names, sizes and library aliases.
  A same-size edit can pass this quick check. Rehash every file before launch.
  On a conflict, passing `true` requests a quote for one separate store in
  `root/repair/runtimes`. An installed second copy takes priority on later calls.
- Show the transfer cost and obtain consent before calling either ensure function.
  `runtime_storage_bytes(backend)` estimates peak disk use for a new installation.
  Add model bytes, filesystem overhead and the 64 MiB free-space reserve. The crate
  checks the actual destination volume again before transfer and extraction.
- Pass the accepted store flag to `ensure_engine` for a new install. It returns
  the verified release directory. `validate_runtime` checks an existing folder read-only.
  It permits additional GGUF, JSON, Markdown and text files plus simple shard
  folders containing only these file types. It refuses unexpected binaries and links.
- `ensure_file` takes a trusted catalog URL, positive byte length, SHA-256 and
  full local destination. It never replaces a conflicting destination. Reserve
  `.gauge-*.part` beside it for resumable transfers. `hash_file` also works with
  explicitly selected read-only cache symlinks.
- Call these synchronous functions off the UI thread. Progress reports bytes,
  coalesced to roughly 10 Hz. Reaching the last byte can precede verification.
  Use the return value to decide success. Cancellation is checked between reads
  and writes. An outstanding network call can wait for its timeout. DNS has 8 s,
  connection setup 15 s, response headers 20 s and individual socket reads 10 s.

## Download policy

Public Hugging Face resolve URLs and official ggml-org llama.cpp release URLs
are accepted over HTTPS. Redirects stay with the original provider, including
[Hugging Face storage and CDN hosts](https://huggingface.co/docs/hub/models-downloading#downloading-behind-a-proxy-or-firewall).
Signed redirect parameters stay in memory. No bearer token, account, cookie jar
or URL credentials are needed. Rustls uses the platform certificate verifier.
The HTTP client honors `ALL_PROXY`, `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`.
Use an HTTP or HTTPS CONNECT proxy without embedded credentials. Authenticated
proxies and gated repositories are outside this path.

A locked partial file survives an interrupted request. The client validates
the exact range and length before appending. A full response to a range
request restarts the partial. A digest mismatch resets it for the next retry.
Only a complete on-disk digest match can be published. The runtime uses a
separate installation lock and private staging directory. It rejects duplicate
names, traversal, devices, oversized entries and unsupported archive types.
Unix library aliases must resolve to regular files in the same folder.
The complete layout and contents are checked again before publication.
Keep the app directory private and choose a separate location for user files.

## What the runtime still needs

These observations come from static PE imports, ELF dynamic tables and symbol
versions, and Mach-O load commands in b13171, inspected 2026-12-15 UTC.
They describe archive dependencies. Hardware compatibility and driver readiness
still require a separate launch test.

| Target | Available builds | External requirements |
| --- | --- | --- |
| Windows x64 and Arm64 | CPU, Vulkan, CUDA | [Microsoft Visual C++ v14 runtime](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist?view=msvc-170) for the matching architecture. Imports include `msvcp140.dll`, `vcruntime140.dll` and on x64 `vcruntime140_1.dll`. |
| Ubuntu x64 and Arm64 | CPU, Vulkan, CUDA | GNU OpenMP `libgomp.so.1`, `libstdc++.so.6`, `libgcc_s.so.1`, `libssl.so.3`, `libcrypto.so.3` and glibc. Highest referenced symbol versions for x64 CPU and Vulkan are GLIBC 2.34 and GLIBCXX 3.4.30. For CUDA x64 and all Arm64 archives they are GLIBC 2.38 and GLIBCXX 3.4.32. |
| macOS Intel | CPU | The highest deployment target found was macOS 13.3. |
| macOS Apple Silicon | CPU and Metal share one download | The highest deployment target found was macOS 13.3. The archive links Apple Metal and Accelerate frameworks. |

The [Windows x64 preview installer](../../packaging/windows/README.md)
also includes a separate [static CPU server](../../packaging/windows/build-cpu.ps1).
A fresh processor quote uses it without a runtime download. A compatible CPU
archive already on disk can retain its existing identity if VC++ is available.
Gauge checks the [compiled fingerprint and directory layout](../src/plan/bundled.rs)
before use. This path supports inference. X-ray requires the shared libraries
from the archive. The archive requirements in the table still apply to GPU use.

Vulkan needs a working driver and `vulkan-1.dll` or `libvulkan.so.1`. CUDA
needs a compatible NVIDIA driver. The second official archive supplies cuBLAS
and the CUDA runtime. This release uses CUDA 12.4 on Windows x64, 12.8 on
Ubuntu x64 and 13.5 on Arm64. Never silently fall back to a different backend.

On both Ubuntu architectures, `readelf -d` on the hash-checked b13171 files
shows `libvulkan.so.1` in the `DT_NEEDED` entries of `libggml-vulkan.so` and
`libcuda.so.1` in those of `libggml-cuda.so`. Neither is in the CPU build.
The CUDA companion archive includes `libcudart`, `libcublas` and `libcublasLt`.
The driver library comes from the host.

On GNU/Linux the [planner](../src/plan/prerequisites.rs) checks the common
libraries above and the extra library for the selected backend. It looks in
standard directories and accepts private entries in the glibc loader cache.
For CUDA it also checks `/usr/lib/wsl/lib`. An absent or unfamiliar cache leaves
the check inconclusive. Gauge neither runs `ldconfig` nor loads a library
for this check. A GPU library issue leaves a separate CPU quote possible.
File presence cannot confirm ABI compatibility or device access.

## Reproducing the pins

The [release metadata](https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/b13171)
pins tag b13171 to commit `88405c1afe4557e6e90e078650d94d61a3a568aa`.
Review the release and save the metadata as `release.json`. Put the original
archives named by [the generated pins](src/pins.rs) in a local folder.
From this crate, run the offline generator with Python 3.11 or later.

```sh
python3 pins.py release.json /path/to/archives
git diff -- src/pins.rs
cargo test
cargo clippy --all-targets -- -D warnings
```

[The generator](pins.py) checks each URL, size and SHA-256 against GitHub's
metadata before reading any members. The layout pin covers sorted names, sizes
and link targets. The content pin hashes the concatenated raw SHA-256 digests
of regular files in the same order. Neither check establishes build provenance
or verifies a publisher signature.

Offline tests run by default. These additional checks are explicit.

- `GAUGE_ARCHIVES=/path/to/archives cargo test official_archive_matrix -- --ignored`
  verifies the archive pins and extracted contents. Unix checks all platforms.
  Windows checks ZIPs. Multiple folders use the system path separator.
- `GAUGE_LOCAL_CUDA=/path/to/runtime cargo test external_windows_cuda_hashes -- --ignored`
  checks a pre-existing Windows x64 CUDA installation without executing it.
- `cargo test official_cpu_round_trip -- --ignored` downloads the host CPU build,
  checks offline reuse and deliberately alters only a temporary copy.
  Set `GAUGE_CPU_PREFIX` to the matching local archive to start with a 64 KiB
  prefix and exercise an actual range request.
