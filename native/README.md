# Gauge native

A command-line companion to the [Gauge dashboard](../README.md). Discover the local runtime, inspect a GGUF header, measure prompt processing and generation or audit timing JSON. The executable can run without Node, a browser or a network connection. Inference still needs a separate trusted installation of [llama.cpp](https://github.com/ggml-org/llama.cpp/releases).

## First five minutes

Commands below start in `Bench/native`. Build with current stable [Rust](https://www.rust-lang.org/tools/install) using `cargo build --release --locked`. On Windows the executable is `target\release\gauge.exe`. On Linux and macOS use `./target/release/gauge`. In the examples, replace `gauge` with your executable path. Use an OS-native llama.cpp release matching the CPU architecture and accelerator. On Windows, [Microsoft documents the Rust build tools](https://learn.microsoft.com/en-us/windows/dev-environment/rust/setup).

For the local handoff, `dist/` contains unsigned binaries built from this checkout. These files are excluded from Git. They do not add anything to PATH or change system settings. In Windows PowerShell verify the release and read a measured run with

```powershell
Get-FileHash .\dist\gauge.exe -Algorithm SHA256
.\dist\gauge.exe doctor --runtime-dir ..\..\LocalAI --model ..\..\LocalAI\Qwen3.5-9B-Q4_K_M.gguf
.\dist\gauge.exe check --input ..\Baseline.json
```

Match the hash against `dist/SHA256SUMS` to catch accidental corruption. When using WSL from this directory, try `./dist/gauge-linux-x86_64 check --input ../Baseline.json`. The Windows and Linux tools see different runtime filenames and memory limits. The WSL command probes its own VM. An installed Windows `llama-bench.exe` does not satisfy a Linux runtime lookup.

1. Run `gauge check --input ../Baseline.json`. This recalculates rates and variation from the recorded nanoseconds. It requires no GPU or model. Check that the empty-context row reads about 261 ms and writes in 2.34 s.
2. Run `gauge doctor --runtime-dir ../../LocalAI`. The runtime booleans indicate file discovery only. Omit the directory to search absolute PATH entries. Pass an explicit path like `--nvidia-smi /usr/bin/nvidia-smi` to read NVIDIA counters. This executes just the named monitoring utility. Without it, GPU data is unknown. AMD, Intel and Apple accelerators are not treated as NVIDIA devices.
3. Add `--model /models/model.gguf` to inspect the file. Use shard 00001 for conventionally named splits. This opens the first 24 bytes of each expected shard. It checks the [GGUF](https://github.com/ggml-org/ggml/blob/master/docs/gguf.md) magic, version, bounds on tensor counts and presence of siblings. A pass cannot guarantee complete tensor data, runtime support or memory fit.
4. Preview a run with `gauge plan --model /models/model.gguf --depths 0,4096 --gpu-layers 0`. Planning never launches llama.cpp. The array of flags deliberately excludes the model path.
5. When ready to benchmark, stop local inference servers and keep other activity stable. Choose the desktop profile yourself. The CLI does not identify or close your apps.

```sh
gauge run --runtime-dir /opt/llama/bin --model /models/model.gguf --profile desktop --depths 0,4096 --repeats 3 --threads 4 --gpu-layers 0 --output trial.json
```

Open **Run history → Import JSON** in Gauge. To make a standalone HTML report without a running server, run `node ../server/report.mjs trial.json trial.html` from this folder with Node 24. The browser sees model filenames, timings and hardware details. Other source paths and raw command lines are omitted. Review filenames and hardware names before publishing a result.

## Compare a different setup

Use the same model file, build, task, CPU thread count, background load, repeat count, KV format and depth list. Change one option, repeat, then reverse the order. Check a new model's headroom at depth zero before expanding the sweep. An illustrative split-model plan from this workspace is

```sh
gauge plan --model ../../LocalAI/qwen4/Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS-00001-of-00002.gguf --depths 0 --gpu-layers 99 --cpu-experts 29 --cache q8_0
```

| Argument | Meaning |
| --- | --- |
| `--gpu-layers 0` | Conservative start. Requests zero weight layers on the GPU. A GPU-enabled build can still initialize its backend or allocate buffers. |
| `--cpu-experts N` | Keep expert tensors for the first N mixture-of-experts layers on the CPU. Check the architecture supports this option. |
| `--cache f16`, `--cache q8_0` | KV formats, independent of weight quantization. Q8_0 requests flash attention. |
| `--depths 0,4096,8192,16384` | Extra prior tokens before the timed phase. Include zero once. Up to 64 distinct depths. |
| `--repeats N` | One to 100 trials per phase. One trial cannot measure dispersion. |
| `--profile quiet`, `desktop`, `busy` | Label chosen by the person running the experiment. |
| `--timeout 900` | Seconds allowed for the benchmark child, excluding hashing. A timeout or Ctrl+C requests termination of the child. |

The runner hashes all model shards with SHA-256, captures the memory snapshot, then calls the trusted executable directly with separate arguments. Hashing may warm the file cache. This measures prompt processing and token generation, excluding model load and tool execution. Never modify or swap model files during a measurement. Run one benchmark at a time. Timings can differ across CPU placement, thermal state and competing work.

## Bring measurements from another machine

```sh
gauge doctor --output before.json
llama-bench -m /models/model.gguf -p 512 -n 128 -d 0,4096 -r 3 -o json > raw.json
gauge check --input raw.json
gauge ingest --input raw.json --snapshot before.json --profile desktop --output result.json
```

Only use the **pre-run** snapshot from the machine that collected the data. The CLI cannot prove its provenance. If that snapshot is missing, use `check` alone. Imports do not manufacture hashes or reconstruct command lines from memory. The runner's own reports carry first-shard and full per-shard hashes. Both modes preserve the core engine settings, depth, timestamps and individual samples. Keep the raw [llama-bench output](https://github.com/ggml-org/llama.cpp/blob/master/tools/llama-bench/README.md) for additional fields.

Gauge v1 expects separate 512-token reading and 128-token writing rows, depth zero plus any requested depths, at most 128 rows and a 2 MB UTF-8 JSON cap. The reader rejects duplicate phases, missing pairs, mixed core configurations, bad sample counts, nonpositive timings, mismatched rates and inconsistent sample standard deviations. Summary durations use mean nanoseconds. Speed retained divides the writing rate at each depth by the empty-context writing rate. Results do not predict coding quality.

## Development

```sh
cargo fmt --all -- --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```

The tests include real measured rows from `../Baseline.json`, tampered rows and temporary GGUF headers. Unix tests exercise a stub executable, failure paths, quoting and timeout handling. No weights or GPU are required for tests. Read `src/main.rs` for flag generation, `machine.rs` for platform counters, `model.rs` for file inspection, `process.rs` for bounded subprocess handling and `report.rs` for the schema and timing audit.

Run `node verify.mjs PATH_TO_GAUGE` for a round trip into the dashboard's actual JavaScript validator. This synthetic interoperability check uses the baseline timings, a fresh snapshot and deliberately altered source paths. It writes only a temporary fixture.

## Platform evidence

| Target | Verification | Still to test |
| --- | --- | --- |
| Windows x86-64 GNU | Windows execution of the cross-built release, hardware discovery, model header checks and report conversion | Live child benchmark on Windows, MSVC build |
| Linux x86-64 GNU | Unit tests and command-line process tests in Ubuntu on WSL 2 | Separate bare-metal Linux installation |
| Linux x86-64 musl | Static build, WSL 2 smoke tests | Other Linux distributions |
| macOS Apple Silicon | Rust target type check only | Native linking, execution and Metal telemetry |

These checks cover the native CLI. The dashboard's existing live hardware controls still rely on its Windows backend. This CLI delegates inference to llama.cpp. It does not implement CUDA kernels, install drivers, download weights, inspect personal files or start a server.
