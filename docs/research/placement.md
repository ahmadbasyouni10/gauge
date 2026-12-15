# How Gauge picks a first chat test

The recommendation chooses a file to try. A speed result says how quickly the model wrote text. Only a separate check can say whether an answer was right.

## What gets compared

[The planner](../../native/src/plan.rs) reads one machine snapshot, the bundled catalog, local file locations and saved runs. It makes no network requests. Counts on Home are file variants across the catalog. A split model counts once. Home chooses from chat models unless the operator explicitly selected a file.

[The comparison](../../native/src/plan/evidence.rs) first checks fit, then correctness, then the requested preference. A passing check wins over an untested setup, which wins over a failed one. All three can be tested again. An explicit selection keeps its file identity even when the setup is blocked.

| Preference | With equal fit and correctness |
| --- | --- |
| Balanced | Reuse an installed candidate. Prefer a comparable speed test, full placement, then prior evidence for that file. For a new download, favor room for other apps, a dense model and the most compact file available for each original model. Break remaining ties toward the larger file. |
| Speed | Use the highest comparable writing rate. Without a comparable rate, prefer a single processor or GPU over a split, then the smaller file. |
| Quiet | Favor a single device and a smaller file. Use one quarter of available processor threads, rounded up and capped at four. This cannot guarantee a particular fan speed. |
| Larger file | Favor full placement, then the largest fitting file. More bytes could mean more weights, a different quantization or additional tables. File size cannot predict accuracy. |

The default thread count is half the available threads, rounded up and capped at twelve. At least one thread is requested. The thread limits and memory reserves are policies, not measured performance limits. For a first download on a processor or shared memory, Balanced favors files using at most half of the unreserved free memory when such a file exists. A file already on disk does not incur that preference.

## Two meanings of measured

- **This file.** Match every ordered SHA-256, the processor name and, for accelerated runs, a GPU name on this computer. Show the latest zero-depth speed test for that file, including an older `llama-bench` run. This lets a previous test stay visible after changing settings.
- **This setup.** For a ranking comparison, require the desktop writing protocol, runtime build, backend, selected GPU, quantization, context length, cache format, processor threads, layer placement and CPU expert count. Read the last actual check separately from the last speed test. A new speed-only run cannot erase a known failure. Rates also require the same coarse application categories. Apps with the same label can use different amounts of memory.

The current evidence window is the latest 500 stored rows. Matching a hardware name does not establish the same clock settings, driver or power limit. A long-context run, an agent score or another quantization cannot silently become a chat speed measurement.

## What fits

- Use one distinguishable accelerator with the most reported free memory. Different adapters' memory is never added together. When two cards have the same runtime name, the runner cannot safely choose between them by that name. If no usable adapter remains, Auto quotes the processor.
- A manual choice of zero GPU layers always quotes the CPU build and no GPU. Apple silicon uses a shared Metal and CPU package. Shared memory is counted once.
- For a dedicated GPU, subtract a 768 MiB display reserve, a 768 MiB runtime estimate and the context cache from current free graphics memory. With the extra-app option, the display reserve becomes 2 GiB. Allocate a proportional number of transformer blocks and one output layer from the remaining budget. The GPU estimate includes the whole cache. The unplaced bytes and 384 MiB of workspace count against system memory.
- For CPU execution, allow 512 MiB of workspace. For shared GPU execution, allow 768 MiB. Both count the file and context cache once. System memory reserves one eighth of total RAM, bounded to 512 MiB through 2 GiB, or 3 GiB with the extra-app option.
- The F16 cache estimate multiplies the context limit by the catalog's per-token KV bytes. Actual tensors have different sizes. Sparse models may map more data than they actively read. Counting the entire file can reject a workable split. This is an estimate and does not prove the runtime will allocate successfully.
- Unknown free RAM blocks a launch. Insufficient disk blocks a write. Unknown free disk blocks a download. Include archive extraction and 64 MiB of free space in the budget. A busy graphics workload or a detected game pauses testing independently of fit.

## Before a transfer

[Runtime candidate checks](../../native/acquire/src/runtime.rs) inspect the file layout without reading gigabytes of libraries on every preference change. The session recomputes the offer, verifies the runtime and every model digest, and checks free memory again before launch. A file with the right name and length can still fail hashing. An incomplete runtime directory is left alone.

On Windows, [the prerequisite check](../../native/src/plan/prerequisites.rs) looks for the matching [Microsoft C++ runtime](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist?view=msvc-170) and, when relevant, the [Vulkan loader](https://github.com/KhronosGroup/Vulkan-Loader/blob/main/docs/LoaderApplicationInterface.md) or [NVIDIA driver library](https://developer.nvidia.com/cuda/faq) in System32. It never loads a DLL to test for its presence. A responding NVIDIA driver is enough for a provisional CUDA quote if the library location is uncertain. Driver Store layouts can differ. Neither the presence of files nor a driver version proves device compatibility.

On 15 December 2026 the development PC had all five x64 dependency files. The missing-file cases, changing memory, Mac capacities and mismatched cards are [simulated checks](../../native/src/plan/tests.rs). They establish how the planner reacts, without claiming a run on those devices.
