# How much memory for a file outside the index?

A publisher can answer part of that question before anyone runs Gauge. Open **Explore → Find on Hugging Face**. Enter `bartowski/Qwen2.5-1.5B-Instruct-GGUF` and choose **Check files**. If **Estimate memory** appears, read the name of the original model beside it. Checking the original is optional. It reads at most another 128 KiB from Hugging Face.

## What the estimate means

Use one file at a time. File size is the storage for the published weights. The memory estimate assumes that the processor uses the full file, a 16-bit conversation cache, and a 512 MiB allowance for the engine. The allowance is the [same planning assumption](../../native/src/plan.rs) used when the CPU runs a reviewed file. It is neither a measurement nor an upper bound. A system can map only some pages, and engine workspace varies with the build, prompt, batches and threads.

For [Qwen2.5 1.5B](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct/blob/989aa7980e4cf806f80c7fef2b1adb7bc71aa306/config.json), a key and a value take four bytes per position in a head. Multiply by 28 layers, two key/value heads and 128 values per head. That gives 28,672 bytes per token. Gauge allocates a whole number of 256-token blocks for this estimate. A 4,096-token conversation takes 112 MiB. Add the engine allowance to get 654,311,424 bytes beyond the file.

| [Published file](https://huggingface.co/bartowski/Qwen2.5-1.5B-Instruct-GGUF/tree/9eadc66189c7641e1ddd226b8267a9119b2ce2d4) | File bytes | Estimated bytes in memory | Estimated GiB |
| --- | ---: | ---: | ---: |
| Q4_K_M | 986,048,768 | 1,640,360,192 | 1.53 |
| Q8_0 | 1,646,573,312 | 2,300,884,736 | 2.14 |
| F16 | 3,093,669,376 | 3,747,980,800 | 3.49 |

The [two GiB comparison](memory-example.png) uses selected public files and a **simulated** budget. Q8_0 illustrates why sorting by file size alone is misleading. [Inspect the four rows](../../desktop/spec/publisher-memory.json). Gauge compares whole bytes before rounding and checks that the reported available memory is plausible. The budget comes from the machine reading taken when Explore opened, less the space reserved for other apps. If the reading is missing, the estimates stay visible without a fit claim. Open Explore again for another reading.

## How it earns an estimate

1. The [Hub reader](../../native/src/index/hub.rs) pairs sizes with file hashes. It only carries dimensions for an unambiguous series of single-file text models matching the stated original. Duplicate aliases can be excluded while other distinct files remain. Mixed stems, incomplete splits and unsupported architectures get no estimate.
2. [Check the original](../../native/src/index/publisher/estimate.rs) confirms the displayed listing, its revision, source and check time. The Hub must identify a public, ungated text generator. Its safetensors count must match the GGUF summary before Gauge asks for a configuration. The file request is bound to the exact commit returned for the original. These two requests each have a 64 KiB limit. There is no redirect, source link to follow, executable or weight download.
3. The [shape check](../../native/src/index/publisher/shape.rs) reconstructs the parameter count and context limit from the original dimensions. Unknown options, active sliding windows, custom code, repeated layers and experts are outside this estimate. A matching total still does not prove that a converter used the intended weights or layout.
4. [The window](../../desktop/src/publisher-view.ts) caps the comparison at the original model’s context limit. Processor memory says nothing about the speed or quality of the model, how much might fit on a GPU, or the effect of multiple conversations. A file marked `listed` stays outside Home and cannot start inference.

## Live exercise on 16 December 2026 UTC

I called the public Hub from the Linux CLI. A second process with networking disabled returned byte-for-byte identical JSON for the three successful replies. No test data came from other users. The response dates are [independent of the catalog](listings.md).

| Published family | Complete sets kept | Cache bytes per token | Context limit | Outcome |
| --- | ---: | ---: | ---: | --- |
| [Qwen2.5 1.5B](https://huggingface.co/bartowski/Qwen2.5-1.5B-Instruct-GGUF/tree/9eadc66189c7641e1ddd226b8267a9119b2ce2d4) | 24 | 28,672 | 32,768 | Count and dimensions agree |
| [Qwen3 4B Instruct 2507](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/tree/a06e946bb6b655725eafa393f4a9745d460374c9) | 24 | 147,456 | 262,144 | Two aliases left out |
| [TinyLlama 1.1B Chat](https://huggingface.co/TheBloke/TinyLlama-1.1B-Chat-v1.0-GGUF/tree/52e7645ba7c309695bec7ac98f4f005b139cf465) | 12 | 22,528 | 2,048 | A longer request uses the 2,048 limit |
| [Qwen3 0.6B](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF) | 1 | — | — | Publisher totals disagree |
| [Nanbeige4.3 3B](https://huggingface.co/Nanbeige/Nanbeige4.3-3B-GGUF/tree/fe50591c889c2beeb957f0bc39a9bec23783846f) | 4 | — | — | Architecture outside the estimator |

For [Qwen3 4B](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507/blob/cdbee75f17c01a7cc42f958dc650907174af0554/config.json), dividing 2,560 by 32 yields 80. The actual head width is 128. The shortcut would miss 37.5% of the cache. [TinyLlama](https://huggingface.co/TinyLlama/TinyLlama-1.1B-Chat-v1.0/blob/fe8a4ea1ffedaf415f4da2f062534de366a451e6/config.json) uses 22 layers, four KV heads and 64 values per head. The unfamiliar [Nanbeige configuration](https://huggingface.co/Nanbeige/Nanbeige4.3-3B/blob/2840e39d4ab71e0b7fc34c9ee2b3acfcae134a12/config.json) has a loop count. Treating it as a generic dense model would require evidence the estimator does not have.

```sh
gauge discover --files bartowski/Qwen2.5-1.5B-Instruct-GGUF --online --memory
gauge discover --files bartowski/Qwen2.5-1.5B-Instruct-GGUF
```

The first call checks the latest file listing and asks for the original settings. The second reads the last saved copy. `checkedAt` dates the listing and `memory.checkedAt` dates the settings. Rechecking a listing at the same revision can keep that estimate with its own date. A new listing revision requires another check. If the original cannot be checked, the CLI exits with an error. Read the listing offline to inspect what survived. A provider refusal or an interrupted request leaves a previous estimate in place with its earlier date.

The [transport tests](../../native/acquire/src/publisher_tests.rs) cover an unconfirmed commit and excess data. The [offline integration tests](../../native/src/index/publisher/estimate/tests.rs) exercise a provider delay on the second request, a change to the file between clicks, cancellation, corruption and a conflicting configuration at the same commit.

## Installed app

The packaged Ubuntu app at `b5101a4` ran in an isolated profile on Ubuntu under WSL with no GPU exposed. On 16 December 2026 at 06:07 UTC it [read 24 file listings](memory-hub.png) for the Qwen2.5 repository above. At 06:08 UTC it [checked the original](memory-calculation.png). The memory reading came from opening Explore. The calculation stays next to the settings date, above the first file.

For the [disconnected run](memory-restored.png) I installed the same package with network access removed. A copy of an earlier profile retained its 05:58 UTC listing and original settings through the upgrade. A failed live request left both timestamps intact. The saved layout still gave 28,672 cache bytes per token. Neither run started an engine, acquired model weights or wrote a trial.

### When it cannot fit

The [two-part Qwen4 file](memory-capacity.png) would need about 37.3 GiB including room for other apps in this processor setup. Linux reported 15.2 GiB in the virtual machine. Windows can see a different amount. I tried two clicks at the same point, 163 ms apart. The first asked for a [new estimate for Qwen3.5 9B](memory-next.png). The second landed where **Download & test** now lives. It started nothing. The isolated profile still had no trials, server or lock after exit.

This route applies when the selected setup exceeds the reported total and a smaller choice has a credible estimate. If the shortage may be temporary, rechecking the same file is useful. A different file gets its own cost, device check and explicit start.
