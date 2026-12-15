# How X-ray observes a forward pass

X-ray asks the installed model to process a fixed, short phrase. The model picks the highest-scoring next token, then processes that single token using the state it just built. The two sequences of operations explain prompt processing and generation. Nothing from a chat, repository or coding task enters the run.

## What the readings mean

The [llama.cpp example](https://github.com/ggml-org/llama.cpp/blob/88405c1afe4557e6e90e078650d94d61a3a568aa/examples/eval-callback/eval-callback.cpp) wires an evaluation callback into a context. The [pinned scheduler](https://github.com/ggml-org/llama.cpp/blob/88405c1afe4557e6e90e078650d94d61a3a568aa/ggml/src/ggml-backend.cpp#L2395-L2429) asks before a node, executes it and synchronizes before calling back again. [The recorder](../../native/xray/src/record.rs) accepts each request and records only completed nodes.

| Field | Interpretation |
| --- | --- |
| Operation | The runtime's operation name. A graph node can describe a view of existing data. Counting nodes cannot tell us the number of GPU kernels. |
| Shape | Four dimension sizes in GGML order, fastest-changing first. The product counts elements. A view can share storage. |
| Layer | Zero-based index when a recognized [graph label](https://github.com/ggml-org/llama.cpp/blob/88405c1afe4557e6e90e078650d94d61a3a568aa/src/llama-context.cpp#L3300-L3314) identifies it. An unnamed neighbor gets no guessed layer. |
| Stage | An interpretation of a recognized label or operation. The [Qwen2 builder](https://github.com/ggml-org/llama.cpp/blob/88405c1afe4557e6e90e078650d94d61a3a568aa/src/models/qwen2.cpp) shows where the names come from. Other means the evidence stops at the operation itself. |
| Device | The output buffer's device or host storage when identifiable. The callback omits the executing backend. This field cannot establish where every kernel ran, what crossed PCIe or where expert weights lived. |

The extra synchronization changes how operations run. Keep X-ray separate from speed, memory, thermal and correctness trials. Replay order comes from callbacks. Any playback interval belongs to the viewer. No per-node timings are collected.

## A measured example

15 December 2026 UTC, Ubuntu under WSL, llama.cpp b13171 CPU, 4 threads, 4,096 context, F16 cache. [Catalog](../../native/data/models.json) model `q25-05`, Qwen2.5 0.5B Instruct Q4_K_M, SHA-256 `6eb923e7d26e9cea28811e1a8e852009b21242fb157b26149d3b188f3a8c8653`.

| Observation | Prompt | Next token |
| --- | --- | --- |
| Tokens processed | 6 | 1 |
| First GET_ROWS | 896 × 6 × 1 × 1 | 896 × 1 × 1 × 1 |
| Completed nodes | 825 | 825 |
| With a layer label | 624 across 24 layers | 624 across 24 layers |
| Last MUL_MAT | 151,936 × 1 × 1 × 1 | 151,936 × 1 × 1 × 1 |

Both graphs reported CPU buffers and zero omissions. Equal operation counts can hide very different amounts of work. The first prompt operation returned six embedding vectors while the corresponding generation operation returned one.

The second check exercised the parent, child and return pipe with a 290-character Unicode model alias and an invalid plugin override in the parent. The test host supplied a private Ubuntu `libgomp.so.1` because the WSL image lacked OpenMP. Linux users need the [runtime dependencies](../../native/acquire/README.md). Linux and Windows x64 exports matched the required symbol set. The GNU Windows GUI-subsystem test ran on Windows and exited successfully. It exercised a synthetic pipe response, invalid runtime rejection, interruption and cancellation without loading a model. These CPU observations provide no evidence for GPU placement or macOS execution.

## Process boundary

1. The host checks foreground load, holds the normal inference lock and verifies the model and shards. It calls [trace](../../native/xray/src/lib.rs) on a worker thread. Both executable entry points must dispatch `worker_if_requested()` before ordinary startup.
2. The same executable starts in an owned child process. It gets local setup data through a private environment variable. The child [rechecks the pinned libraries](../../native/xray/src/runtime.rs) before loading them by absolute path. Explicit backend discovery blocks an external plugin override and requires a CPU backend before llama.cpp can attempt its [automatic search](https://github.com/ggml-org/llama.cpp/blob/88405c1afe4557e6e90e078650d94d61a3a568aa/src/llama.cpp#L122-L135).
3. One sequence, a 64-token batch limit and greedy sampling keep the example small. The selected device, requested layer split, [CPU expert rule](https://github.com/ggml-org/llama.cpp/blob/88405c1afe4557e6e90e078650d94d61a3a568aa/common/common.h#L1300-L1320), threads, cache type and context come from the setup.
4. Each pass keeps up to 8,192 nodes and counts omissions. The parent caps the pipe at 8 MiB and accepts only a complete, validated pair. No tensor values, raw labels, prompt, token IDs, logs or paths enter the trace. Cancellation, a crash, an invalid response or the ten-minute deadline yields no result.

The child contains native faults. It runs as the same user and offers no sandbox against untrusted code. Keep the runtime directory private and use verified models.

## Updating the ABI

[bindings.py](../../native/xray/bindings.py) is a development tool. The app builds from the [checked-in declarations](../../native/xray/src/abi.rs) and needs no compiler at runtime. To reproduce them, use rust-bindgen 0.72.1, libclang and rustfmt on 64-bit Linux. Collect `include/llama.h` and the six headers listed under `HEADERS` from `ggml/include` in one directory, all from [the pinned source](https://github.com/ggml-org/llama.cpp/tree/88405c1afe4557e6e90e078650d94d61a3a568aa). From `native/xray` run

```sh
python3 bindings.py /path/to/headers > /tmp/gauge-abi.rs
diff -u src/abi.rs /tmp/gauge-abi.rs
cargo test
cargo clippy --all-targets -- -D warnings
```

The generator checks header digests before emitting symbols, types and layout assertions. For a release change, review the new headers, callback semantics, exports and acquisition pins together. Repeat a live comparison before enabling the new ABI. The worker rejects other release IDs.
