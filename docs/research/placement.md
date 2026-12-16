# How Gauge picks a setup to test

The recommendation chooses a file to try. A speed result says how quickly the model wrote text. Only a separate check can say whether an answer was right.

## What gets compared

[The planner](../../native/src/plan.rs) reads one machine snapshot, the last reviewed local catalog, local file locations and saved runs. It makes no network requests. Explore counts file choices across the catalog. A split model counts once. Home chooses from chat models unless the operator explicitly selected a file.

[The planner compares](../../native/src/plan/evidence.rs) files that fit first. It tries another fitting file before repeating a setup that missed an answer for this job or wrote below 3 tokens/s in a comparable test. Among viable choices, [passed checks](verdict.md) take priority over missing results. Room to load comes before the requested preference. An explicit selection keeps its file identity even when the setup is blocked.

| Preference | With equal fit and correctness |
| --- | --- |
| Balanced | Reuse an installed file. Prefer a comparable writing sample. Within those samples favor at least 15 tokens/s with first output within 2 seconds. Then compare writing rates. Remaining ties favor full placement, room for other apps, a dense model, the smallest file per original model and finally the larger of the remaining files. |
| Speed | Use the highest comparable writing rate. Without a comparable rate, prefer a single processor or GPU over a split, then the smaller file. |
| Quiet | Favor a single device and a smaller file. Use one quarter of available processor threads, rounded up and capped at four. This cannot guarantee a particular fan speed. |
| Quality | Favor the deepest chat test passed, even beyond the requested questions. A focused job still has just three questions. For ties, favor full placement, then a larger file. That last choice is a guess. More bytes could mean more weights, a different quantization or additional tables. |

The default thread count is half the available threads, rounded up and capped at twelve. Gauge requests at least one thread. Thread limits and memory reserves are planning rules.

On a processor or shared memory, Balanced tries to leave half the unreserved free memory available on a first download. If none of the eligible files can do that, it prefers the smallest shortfall. On a dedicated GPU in Windows the soft target is room for the file cache during loading. The same rule applies when every loading estimate misses. A file’s eligibility and actual quote stay the same. The [regression examples](../../native/src/plan/tests.rs) use simulated 8 GiB computers with 256 MiB differences in free memory. Previously, more free memory could lead to a smaller first download because the largest file won whenever all missed the cushion.

## See why two files came out in this order

On 15 December 2026 UTC I reopened the same [40 saved trials](tasks.md) with the original CLI and a new build, then checked the installed Ubuntu package under WSL2. The app read a private copy of the study database and the original RTX 3060 sensors. Network access was off. The display used software rendering. No test started during the comparison. The count was still 40 and the worker lock was free afterward.

| Job | Original Balanced | Revised Balanced | Latest matching writing samples in tokens/s |
| --- | --- | --- | --- |
| JSON extraction | Qwen3.5 9B | Qwen3.5 2B | 171.1 for 2B and 53.6 for 9B |
| Tool requests | Qwen3.5 9B | Qwen3.5 2B | 171.1 for 2B and 84.8 for 4B |
| Record lookup | Qwen3.5 9B | Qwen3.5 4B | 84.8 for 4B and 73.2 for Gemma 4 E4B |
| Arithmetic | No passing file | No passing file | No comparison. Five tested files missed answers. |

The speed column compares the revised top two eligible files. [Home](../desktop.png) names the other file only when both passed the requested test in matching conditions and speed decided their order. [Setup details](choice.png) opens the exact tests. In this example the 9B answered the JSON questions at 15:10 UTC. It wrote the common sample at 53.2 tokens/s. The 53.6 reading came from the next record lookup run at 15:11. Gauge uses that newer writing sample without changing the stored JSON verdict. All files wrote the same kind of short reply before any scored answers. A faster reply on this prompt cannot establish higher accuracy or a faster time on a new job.

## Two meanings of measured

- **This file** requires the same ordered SHA-256 hashes, processor name and, for accelerated runs, a GPU name on this computer. An earlier test with no prior tokens can stay visible after a settings change, including a `llama-bench` run.
- **This setup** requires the same writing test, runtime build, backend, GPU, quantization, context, cache, processor threads, layer placement and CPU expert count. Any reported layer count must agree. To compare speeds, Gauge also requires a full 128-token sample, stable app categories matching the current ones and [matching system readings](../../native/src/conditions.rs). Metal and Vulkan allow a missing driver version on both sides. Apps in the same category can use different amounts of memory.

`gauge history` lists up to 500 recent measurements. [Home and Explore](../../native/src/history.rs) also check older records from each file’s first answer check onward. If the recent list has no comparable speed, the planner keeps the latest matching speed from those older records, including a later speed-only test. That speed cannot clear a failed answer. Home includes the records behind the choice, including any unresolved chat failure beside a focused test.

If the visible list has no baseline for an indexed file on this computer, a separate SQLite index looks for a previous writing sample or imported llama-bench baseline. It matches the ordered file hashes, precision and hardware and rechecks the saved record in Rust. It retains at most one fallback per file, for display only. A probe reads the two newest candidates for each file and device, so repeated damaged records can hide a valid older one. Hardware names differing only by non-ASCII capitalization or unusual whitespace can miss the index. A failed lookup cannot promote a file or supply an answer verdict.

## What fits

- Use one distinguishable accelerator with the most reported free memory. Different adapters' memory is never added together. When two cards have the same runtime name, the runner cannot safely choose between them by that name. If no usable adapter remains, Auto quotes the processor.
- A manual choice of zero GPU layers always quotes the CPU build and no GPU. Apple silicon uses a shared Metal and CPU package. Shared memory is counted once.
- For a dedicated GPU, set aside a 768 MiB display reserve and 768 MiB for the engine. With the extra-app option, the display reserve becomes 2 GiB. For [reviewed files on dedicated CUDA or Vulkan devices](layout.md), allocate the output first and then blocks in reverse order using the file’s measured tensor spans. Other files divide weight bytes into equal shares. Each device pays for [the cache and recurrent state it holds](cache-sources.md). The host pays for unplaced weights and another 384 MiB of workspace.
- Auto finds the largest GPU split within budget by checking the same byte counts as the slider. Each additional block moves weights, sometimes with a full-length cache and sometimes with a fixed amount of state. Inverting a linear fraction could disagree with the manual quote at the last byte. [Boundary tests](../../native/tests/placement_boundaries.rs) check both sides of each step.
- When Windows loads onto a dedicated GPU, allow for the *possibility* that all file pages stay in system memory alongside the host cache, recurrent state and 384 MiB buffers. If the full file, buffers and normal reserve would exceed available RAM, rank a roomy alternative higher and warn on Home. The system can reclaim backed pages. Treating every byte as permanently resident would reject viable configurations.
- For CPU execution, allow 512 MiB of workspace. For shared GPU execution, allow 768 MiB. Both count the file and context cache once. System memory reserves one eighth of total RAM, bounded to 512 MiB through 2 GiB, or 3 GiB with the extra-app option.
- The F16 cache estimate normally multiplies the context limit by the catalog’s per-token KV bytes and distributes them among all model blocks. [Loader profiles](../../native/data/cache.json) describe exceptions, including shared storage, sliding windows and hybrid models. A reviewed precision can carry its profile to a new source revision with identical bytes. An additional precision can only borrow a profile at its reviewed conversion revision. Sparse models may map more data than they actively read. A fit estimate alone cannot guarantee that loading will succeed.
- Unknown free RAM blocks a launch. Insufficient disk blocks a write. Unknown free disk blocks downloads and temporary copies. Include archive extraction and 64 MiB of free space in the budget. A busy graphics workload or a detected game pauses testing independently of fit.

## Check the memory estimate against a recording

On the [recorded Windows 9B example](../../desktop/spec/recorded-splits.json), system memory available before launch was 17,250,893,824 bytes. At the lowest observed sample it was 11,397,685,248. That is a 5.45 GiB increase in system memory used during the run. The loader also reported 33 of 33 GPU layers. This aggregate count cannot establish where every tensor lived. That combination illustrates why the 384 MiB host workspace estimate alone cannot predict peak memory. The other 5.1 GiB cannot be attributed solely to loading. The OS and all other programs share the counters.

[The recorder](../../native/src/trace.rs) calculates maximum sampled increases in used system and graphics memory from their own preflight baselines. It requires two usable readings per memory pool. A sampled increase cannot be a negative value. The system and GPU peaks may be at different times. Do not add them together. Missing GPU usage cannot be inferred from free bytes.

[Local history](../../native/src/history.rs) stores the summaries for new runs. Each listing can open up to eight older recordings to recover missing placement and memory summaries. A separate allowance of eight handles older peaks that may include a failed poll. A partial index finds the gaps without expanding every recording on Home. No repair changes an old row. Beyond these limits, suspect peaks stay hidden and unconfirmed GPU recordings cannot decide a recommendation. Reopening one result requests its recording directly.

## Before a transfer

[Runtime candidate checks](../../native/acquire/src/runtime.rs) inspect the file layout without reading gigabytes of libraries on every preference change. The session recomputes the offer, verifies the runtime and every model digest, and checks free memory again before launch. A file with the right name and length can still fail hashing. An incomplete runtime directory is left alone.

On Windows, [the prerequisite check](../../native/src/plan/prerequisites.rs) looks for the matching [Microsoft C++ runtime](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist?view=msvc-170) and, when relevant, the [Vulkan loader](https://github.com/KhronosGroup/Vulkan-Loader/blob/main/docs/LoaderApplicationInterface.md) or [NVIDIA driver library](https://developer.nvidia.com/cuda/faq) in System32. It never loads a DLL to test for its presence. A responding NVIDIA driver is enough for a provisional CUDA quote if the library location is uncertain. Driver Store layouts can differ. Neither the presence of files nor a driver version proves device compatibility.

On 15 December 2026 the development PC had all five x64 dependency files. The missing-file cases, changing memory, Mac capacities and mismatched cards are [simulated checks](../../native/src/plan/tests.rs). They establish how the planner reacts, without claiming a run on those devices.
