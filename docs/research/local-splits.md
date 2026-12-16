# Where the model runs

## What changed on one PC

Windows x64, RTX 3060 12 GiB, Ryzen 7 7700X3D, eight processor threads. Qwen3.5 9B Q4_K_M, SHA-256 `03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8`. Pinned llama.cpp b13171 Windows CPU at zero layers and Windows CUDA at every other point. One slot, 4,096-token context, F16 cache, no prior messages. The native writing test submitted the same 45 prompt tokens and generated 128 tokens per row. It unloaded the model between runs. The coarse app detector reported a browser throughout. Nothing here controls other background processes, OS caches or power management.

These trials probe a few anchor points. They are not a ranking. Full GPU placement was fastest here. Interpreting the first four-layer run alone would put it behind CPU-only. The repeat went the other way.

| 15 December 2026 UTC | GPU layers requested | Tokens/s | First token ms | Final GPU °C |
| --- | ---: | ---: | ---: | ---: |
| 05:22:36 | 0 | 9.439 | 869 | — |
| 05:22:53 | 16 | 16.226 | 317 | 51 |
| 05:23:03 | 33 | 52.236 | 96 | 63 |
| 05:23:23 | 8 | 11.773 | 422 | 53 |
| 05:23:36 | 24 | 24.995 | 212 | 60 |
| 05:23:48 | 32 | 46.019 | 119 | 67 |
| 05:24:11 | 4 | 8.635 | 584 | 50 |
| 05:24:27 | 20 | 16.924 | 307 | 48 |
| 05:24:41 | 28 | 30.380 | 188 | 54 |
| 05:24:59 | 12 | 13.389 | 389 | 44 |
| 05:32:29 | 1 | 9.775 | 536 | 46 |
| 05:32:40 | 31 | 42.991 | 123 | 60 |
| 05:33:02 | 4 | 10.014 | 484 | 50 |
| 05:33:12 | 33 | 53.167 | 91 | 63 |

Use `gauge recommend --model q35-9` first. Check the model, backend, costs and busy state. With an installed file and runtime, `gauge test --speed-only --model q35-9 --layers 16 --output split-16.json` repeats the midpoint. Change the output filename for every trial. Zero layers needs the CPU runtime.

## How to read the slider

[The planner](../../native/src/plan/projection.rs) quotes every permitted layer count for one selected file. Moving the slider launches nothing. The final action returns to Home for a fresh check of space and download costs. The session worker checks again after file verification.

The historical sweep used a proportional estimate. The current planner can read [reviewed tensor sizes](../../native/data/layouts.json) for an exact ordered set of files on dedicated CUDA and Vulkan devices. It follows [llama.cpp b13171 placement](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-model.cpp#L1949-L1974) from the output back through the final blocks. The input stays on the host. Other files use a proportional estimate. Runtime buffers, the estimated cache and a reserve for other apps have separate costs.

Gauge budgets mapped pages conservatively. On the [DASLab Qwen4 file](https://huggingface.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF), the second part holds one 21,760,487,424-byte lookup table and a 192-byte header. Sliding to full GPU placement cannot move that table. Reserving the entire table on the host can rule out a test that fits by reading a few pages at a time. The measured coding study used a separate mapped setup. Unified memory counts a single pool.

At a measured point use the latest writing trial that matches the file hashes, CPU, GPU, runtime, context, cache, threads, expert setting, split and foreground categories. The disclosure includes the range of repeated measurements. For an unmeasured point between two matching trials with the same runtime, [interpolate the time per token](../../desktop/src/split.ts), then invert to get tokens per second. Do not extrapolate, interpolate between CPU-only and CUDA builds or borrow a different model’s rate. This approximation can miss bottlenecks. A speed test makes no claim about correctness.

## One saved recording

The [Windows test fixture](../../desktop/spec/recorded-splits.json) includes the most recent selected measurements at capture, with earlier rows removed, and a subsequent full-placement recording at 2026-12-15T05:43:09.252Z. The loader confirmed 33 of 33 layers and reported 4861.28 MiB in device model buffers and 545.62 MiB in mapped host model buffers. Model buffers differ from whole-machine memory readings. All 128 token arrivals were observed. The first reached the client 92 ms after submission. The replay strip begins at preflight, before the 2941 ms server startup. Generation measured 52.375 tokens/s.

The [recorder](trace.md) stores only offsets, aggregate sensor readings, progress, layer counts and buffer totals. A newer viewer can still show an old speed result when no recording is available. The fixture lives outside the installed frontend.
