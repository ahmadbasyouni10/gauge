# What a replay can show

[One writing test](../../native/src/session.rs) records the model loading, reading the fixed prompt and writing a response. Chat has no recorder. A cancelled or failed run has no completed measurement. An old speed result remains usable without a replay.

[The recorder](../../native/src/trace.rs) anchors its clock at the last preflight reading. `startedAt` is Unix time in milliseconds. All other times in the trace are monotonic millisecond offsets. They include the cost of starting the local server. Downloading the weights and verifying the files happen earlier.

| Trace field | Source and scope |
| --- | --- |
| `samples` | Before loading, just after the server is ready, roughly every 750 ms and once more before release. The sampler waits between reads. Use each observed `ms` even when the driver stalls. |
| `ramTotal`, `ramAvailable` | Effective host or container memory in bytes. Shared memory has one pool. |
| `vramTotal`, `vramFree`, `vramUsed` | Bytes on the selected dedicated adapter. A driver may reserve additional memory. Other programs also affect the counters. |
| `temperature`, `thermalLimit`, `fan`, `utilization`, `watts` | [GPU readings](../../native/sensors/src/lib.rs) in degrees Celsius, percent and watts. The limit is a driver threshold. Reaching it alone does not prove throttling. A zero fan reading is a reported percentage. Missing counters stay null. |
| `busy` | A game was detected or any GPU reported at least 70% activity. The test itself can produce this reading. |
| `load` | Changes in [text-model progress](../../native/runner/src/stream.rs) reported by llama.cpp. These fractions give no information about disk or PCIe throughput. An empty list means the runtime sent no usable loading events. |
| `placement` | The [reported offload count](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-model.cpp#L2022-L2034) and layer total, when available. The parent measurement records requested GPU layers in `layers` and requested CPU expert layers in `cpuExperts`. Neither identifies the location of an individual tensor. |
| `modelBuffers` | Optional sums of [loader-reported buffer sizes](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-model.cpp#L2036-L2042). `hostMib` and `deviceMib` are rounded MiB. A mapped host buffer can reside partly on disk. These sums exclude the KV cache and compute workspace. Shared memory, an unknown buffer type or multiple devices omit this split. New trials also require the exact runtime device ID supplied to the loader. A CUDA index need not match the index in the driver’s sensor list. |
| `promptMs`, `doneMs` | HTTP submission and the last sensor sample with the model loaded. A wait for the first output includes request handling as well as prefill. The server supplies the separate prompt and generation rates. |
| `finishedMs` | On newer recordings, the HTTP worker has parsed the end of the response. A queued progress update or the final poll can finish later. For old recordings the last visible arrival ends the writing indicator. |
| `thermalSlowdown` | Optional per-sample [driver-reported thermal event](energy.md). Unavailable and idle are different. Numeric readings from a failed poll are removed when loading a recording. |
| `energy` | Optional millijoule increase over the request and earliest possible starting offset. The [counter study](energy.md) covers timing uncertainty, normalization and when this reading is suppressed. |
| `deltaMs` | One arrival for each nonempty output chunk observed by the local client. Text never enters this array. |
| `tokenMs` | Available only when the [streamed timings](https://github.com/ggml-org/llama.cpp/blob/b13171/tools/server/server-task.cpp#L1054-L1104) cover every [generated token count](https://github.com/ggml-org/llama.cpp/blob/b13171/tools/server/server-common.cpp#L140-L153) from one through the final total. These are client arrival times. If any count is missing, repeated or out of order, use `deltaMs` and label pulses as chunks. |

The [SQLite transaction](../../native/src/history.rs) saves a small summary and a separate replay under the same test ID. The immediate CLI result and completed desktop status can carry `trace`. A history list carries only `hasTrace`. Request one saved trace with `History::trace(id)`. GPU readings require an unambiguous name and backend. The live graph, launch offer and recorder also check the vendor, sensor index, memory capacity and driver. A change between the last poll and the click or while downloading invalidates the offer. A change during recording breaks the GPU readings. Two cards with identical visible details remain indistinguishable. Each replay is limited to 3,072 sensor samples, 512 loading events, 512 output arrivals per series and 1 MiB of JSON. No prompt, response, path, process name or log line is stored in the replay.

For recorded GPU tests, [the launcher](../../native/runner/src/launch.rs) requests verbosity 4 because b13171 [routes loader messages](https://github.com/ggml-org/llama.cpp/blob/b13171/common/log.cpp#L514-L532) above the [default server threshold](https://github.com/ggml-org/llama.cpp/blob/b13171/common/log.h#L22-L29). The private stderr reader extracts the final offload fraction and discards the text. It ignores the adjacent count of repeating layers. Individual expert overrides require [debug logging](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-model-loader.cpp#L1284-L1305), so the replay keeps expert placement as requested only.

A failed poll on an older version could leave numbers in an unavailable sample. A sparse SQLite index flags recordings with gaps. A saved peak that could include such a reading is recalculated from the remaining samples. If the replay is damaged or the bounded lookup budget runs out, the peak stays hidden. The original measurement and recording stay on disk.

## Measuring the observer

Set `GAUGE_TRACE=0` for the control process. This skips the sampler, extra loader diagnostics, replay storage and [per-token timing request](https://github.com/ggml-org/llama.cpp/blob/b13171/tools/server/README.md#L558). Set `GAUGE_TRACE=1` or leave it unset for a recorded trial. Both use the same fixed prompt, seed, token limit, cache policy and final llama.cpp rates.

Pin the model, device, runtime, context, cache, threads and placement. Hold foreground load and desktop view constant. Alternate control and recorded order across pairs. Report each rate and the relative change in generation speed, including uncertainty. Check the GUI separately from a CLI-only comparison. A replay that plays smoothly after a run cannot establish the cost of measurement during the run.

The [NVIDIA fan percentage](https://docs.nvidia.com/deploy/nvidia-smi/index.html#fan-speed) is the driver's target relative to its noise limit. More than 100% is possible. Preserve the number and cap only the drawing. A Linux hwmon fan input divided by its maximum is a different reading. A missing sensor or unreadable sample makes no claim that the fan stopped.
