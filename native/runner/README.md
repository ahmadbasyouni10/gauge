# Local inference runner

The desktop and CLI verify the model, its shards and the pinned llama.cpp
release before calling `start`. They hold the inference lock until the
`Server` drops. The runner owns one local process and one slot. It never
downloads a file or executes a tool call.

- The server binds an OS-selected IPv4 loopback port. Windows and Linux read
  the child's listener during startup. macOS waits for the child to report
  its port after loading, so intermediate fractions may be absent.
- The server requires a fresh key passed through its environment. A keyless
  probe must fail. A private event stream must then name the expected model
  alias. Requests cannot be proxied or redirected. Text messages, schemas
  and tool descriptions stay in memory. Do not log returned model output.
- Before downloading or copying weights, Gauge checks the pinned engine with
  `--offline --list-devices`. CPU mode needs a successful exit. GPU mode also
  needs one device matching the selected name and backend. A definite shortage
  of dedicated memory reported by the engine stops the transfer. Its whole-MiB
  counters cannot settle a fractional difference. A fresh system reading checks
  the approved split, memory reserves, device, driver, open apps and remaining
  disk space. Metal uses the shared pool, and a zero total with zero free leaves
  the engine reading unknown. None of these checks proves a model will load.
  After transfer, Gauge verifies the engine files again.
- Zero GPU layers disables offload. GPU launches resolve the device again
  because the engine may renumber devices during a transfer.
- Windows starts the process suspended, attaches a job that kills its
  children on close, then resumes it.
  On Unix, the parent holds a pipe to a guard in a separate process group.
  Closing that pipe also stops the group after a crash.
- Load samples are the runtime's text-model progress, which can differ from
  physical reads with memory mapping. Token events are emitted text fragments
  and can span several model tokens. Counts and rates come from the final
  [b13171 timing record](https://github.com/ggml-org/llama.cpp/blob/b13171/tools/server/server-common.h#L452-L486).
  Prompt count excludes reused tokens. One generated token has no decode
  interval. Exclude those zero rates from speed comparisons.
- First response time starts immediately before sending the request. It ends
  at the first nonempty text, reasoning or tool delta. An empty role header
  does not count. Model output remains untrusted, including tool arguments.

## Verification

Run `cargo test --manifest-path native/runner/Cargo.toml` from the repo root.
The fixtures use local sockets and owned subprocesses. No model is required.
On Unix, `cargo test --manifest-path native/Cargo.toml --lib session::device_tests`
exercises the pre-transfer checks with a disposable executable.

For the optional offline smoke test, first check system load, then set
`GAUGE_CPU_RUNTIME` to a verified CPU release folder, `GAUGE_CPU_MODEL`
to a verified small chat GGUF and `GAUGE_INFERENCE_LOCK` to the existing
shared lock file. On Linux the release requires the OpenMP runtime
(`libgomp.so.1`). Use a native lock for the operating system under test.

```sh
cargo test --manifest-path native/runner/Cargo.toml --test cpu -- --ignored --nocapture
```

The smoke test locks first, runs two fixed 32-token requests on two CPU
threads, and cancels a third. It prints measurements and checks that the
first two streams reconstruct their replies and the last process exits.
