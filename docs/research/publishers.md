# A file the app didn’t ship with

On 16 December 2026, I opened **Explore → Find on Hugging Face** in the installed Ubuntu app, looked up [unsloth/Qwen3.5-0.8B-GGUF](https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/tree/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0) and picked Q4_K_S. The reviewed file was Q4_K_M. The publisher listed both. The app knew enough about this model at this commit to let me check the other precision.

[Home quoted a 0.47 GiB download](publisher-offer.png) and about 1.0 GiB of system memory. Only **Download & test** started the [transfer](publisher-transfer.png). The runtime was already present. The model arrived as 508,104,960 bytes with SHA-256 `5f7ccfa6e9df0d9ebbaff9ee095b18202bec1e0ac313ca688d2c57c9c80a6bc9`. Gauge checked the digest and the GGUF header before the engine could open it.

I copied this private test profile to a separate environment, disconnected its network, then opened the installed app again. The CLI found the same 22 versions with the original 02:45 UTC check time. A deliberate online request failed there. The last successful listing and its date remained usable. [Home showed the two missed answers](publisher-return.png). The second test needed zero download bytes.

| UTC on 16 December | First token | Writing sample | Time for checks | Quick chat |
| --- | ---: | ---: | ---: | --- |
| 02:46 · first download | 105 ms | 72.25 tokens/s | 853 ms | 1 of 3 |
| 03:17 · offline repeat | 115 ms | 75.06 tokens/s | 842 ms | 1 of 3 |

![The offline repeat. Gauge shows 75.1 tokens per second and two missed checks.](publisher-offline.png)

Both runs passed a follow-up, chose the third word when asked for the fourth and fenced the JSON in a code block. The values inside were correct. Software expecting raw JSON would reject the response. A faster second sample didn’t fix either mistake.

During the first offline review, Home knew about the trial and Explore counted zero measured files. Explore had counted only the reviewed index. I reopened a separate copy of the original profile offline, with just the first trial. [Explore shows the added file first](publisher-compare.png) and counts it once. The test date, both misses and the 72.3 tokens/s writing rate match Home. The 75.1 tokens/s retest belongs to the separate repeat profile.

**Conditions** — Ubuntu 26.04 under WSL2, software rendering in an isolated X display, Ryzen 7 7700X3D, 15.2 GiB visible to Linux, eight processor threads, no GPU device, `b13171-linux-cpu`, 4,096 tokens of context, 128 generated tokens in each writing sample. The first installation used `2565874`, the repeat `0e366fd`. These are two separate function checks. They cannot tell us whether networking changed performance. I checked that both workers had exited, the profile lock was available and the two results were saved.

## Which files did the source check find?

At 02:56:33–37 UTC on 16 December, the CLI asked the [Hub API](https://huggingface.co/docs/hub/en/api) for the exact commits used by the [reviewed catalog](../../native/data/models.json). The three middle columns count complete file sets. One set may require more than one part.

| Publisher and revision | Reviewed | Other fit checks | Listed only | Parts |
| --- | ---: | ---: | ---: | ---: |
| [unsloth/gemma-4-E4B-it-GGUF · bfc15c38](https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF/tree/bfc15c382204943c3a8fff0c750b94ae2364d7a3) | 1 | 10 | 10 | 21 |
| [ibm-granite/granite-4.0-350m-GGUF · e9eb7109](https://huggingface.co/ibm-granite/granite-4.0-350m-GGUF/tree/e9eb7109c8415b16669bb0a2207c151babc4d18a) | 1 | 13 | 1 | 15 |
| [unsloth/Ministral-3-3B-Instruct-2512-GGUF · 7564922f](https://huggingface.co/unsloth/Ministral-3-3B-Instruct-2512-GGUF/tree/7564922f37fa5bbb62b87f09a55c12f1f91d7a6a) | 1 | 10 | 13 | 24 |
| [unsloth/Phi-4-mini-instruct-GGUF · 78eb92a4](https://huggingface.co/unsloth/Phi-4-mini-instruct-GGUF/tree/78eb92a46fc37e6b524df991ed9aca9bc6aa7b80) | 1 | 3 | 2 | 6 |
| [bartowski/Qwen2.5-0.5B-Instruct-GGUF · 41ba88db](https://huggingface.co/bartowski/Qwen2.5-0.5B-Instruct-GGUF/tree/41ba88dbac95fed2528c92514c131d73eb5a174b) | 1 | 0 | 14 | 15 |
| [bartowski/Qwen2.5-Coder-7B-Instruct-GGUF · 1f629da0](https://huggingface.co/bartowski/Qwen2.5-Coder-7B-Instruct-GGUF/tree/1f629da0c8bed16b9e50cee91c70693650e66c35) | 3 | 8 | 13 | 24 |
| [unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF · b17cb02d](https://huggingface.co/unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF/tree/b17cb02dd882d5b6ab62fc777ad2995f19668350) | 1 | 10 | 16 | 28 |
| [unsloth/Qwen3.5-0.8B-GGUF · 6ab46149](https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/tree/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0) | 1 | 10 | 11 | 22 |
| [unsloth/Qwen3.5-2B-GGUF · f6d5376b](https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/tree/f6d5376be1edb4d416d56da11e5397a961aca8ae) | 1 | 10 | 11 | 22 |
| [unsloth/Qwen3.5-4B-GGUF · e87f1764](https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/tree/e87f176479d0855a907a41277aca2f8ee7a09523) | 3 | 8 | 11 | 22 |
| [unsloth/Qwen3.5-9B-GGUF · 3885219b](https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/tree/3885219b6810b007914f3a7950a8d1b469d598a5) | 3 | 8 | 11 | 22 |
| [ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF · 5ad37d06](https://huggingface.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF/tree/5ad37d0645bfce69cab202c1077fad1243e25bed) | 1 | 0 | 0 | 2 |
| [unsloth/SmolLM3-3B-GGUF · a7bc1720](https://huggingface.co/unsloth/SmolLM3-3B-GGUF/tree/a7bc17204c8a326d6bd6e466e076959eddae2025) | 1 | 10 | 11 | 22 |
| **13 revisions** | **19** | **100** | **124** | **245** |

With the network disabled and no installed weights, I asked the Linux CLI for a processor estimate for all 119 eligible choices. Each quote returned the same precision, ordered parts and byte total. At the available memory on that run, 106 passed preflight and 13 were blocked. Only the 0.8B file above was downloaded for this experiment. Fit is an estimate. No answer or speed can be inferred for the others.

The [9B file list](https://huggingface.co/unsloth/Qwen3.5-9B-GGUF) shows why reading just one size fails. At the time of the check the Hub’s `gguf.totalFileSize` was 17,920,697,312 bytes. Q4_K_M was 5,680,522,464. A single repository can also include separate image projectors, multiple choices under one precision label, shared tail shards and alternative names for the same bytes. The [parser](../../native/src/index/hub.rs) checks each set separately.

Two Q8_0 files from the same base model both round to 8.9 GiB. On 16 December, [lmstudio-community](https://huggingface.co/lmstudio-community/Qwen3.5-9B-GGUF) reported 9,527,501,216 bytes. [Unsloth](https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/tree/3885219b6810b007914f3a7950a8d1b469d598a5) reported 9,527,502,048 bytes. The [captured metadata](../../desktop/spec/publisher-files.json) gives different SHA-256 hashes. A matching original, architecture, license and precision can point to a separate reviewed copy. Only that exact copy can claim its test results.

For a listed file Gauge can still compare the sum of its parts with free disk space on the Gauge volume when Explore opened. A warning here refers to writing a complete new copy. It doesn’t account for a partial file, other drives or future changes. Even if there is room on disk, this check cannot establish memory use or compatibility.

At 03:43 UTC the installed package from `b079d72` opened [the public alternative](publisher-alternative.png) at [revision 1379f25c](https://huggingface.co/lmstudio-community/Qwen3.5-9B-GGUF/tree/1379f25c6b505a3fc737bd7818cb09389cf807c1) with an empty history. The reviewed Unsloth copy had a separate processor estimate of 9.5 GiB at 4,096 tokens. **Back to files** returned to the open Q8_0 row. At 03:44 the same window [checked OpenCode on GitHub](publisher-release.png). GitHub reported [v2.5.1](https://github.com/anomalyco/opencode/releases/tag/v2.5.1), published 9 December. The requests left zero results and no server running. This is a point-in-time reading. Checking the release did not run it.

## Can this work without a community?

| Question | Source | When the source is missing |
| --- | --- | --- |
| What should I try first? | The reviewed [catalog](../../native/data/models.json), machine readings and local test results | The bundled files and last good update work offline. No ratings or user count required. |
| What else exists? | Public text-capable GGUF listings from Hugging Face. The finder can ask for a public name, a repository or up to 48 new or trending entries. | Previously opened repositories and the two public lists have individual dates. Gauge stores neither the search terms nor the search response. |
| Which sizes can I try? | Verified model layout and files at an exact publisher commit | An unfamiliar layout stays listed. Check another size or inspect the original source. No guessed download. |
| What is the current tool release? | [GitHub’s latest stable release](https://docs.github.com/en/rest/releases/releases#get-the-latest-release) for a known project | Show the last successful check if there was one. A project may have no stable releases. A tag does not install the tool or change the measured version. |
| What gained interest in a week? | [Daily project readings](freshness.md) of public likes and stars | Use two dates exactly seven days apart or leave the comparison empty. A dormant feed keeps its actual dates. Hub trending is a different signal. |

A public search on this run returned 47 usable results for `Qwen3.5-9B-GGUF`. The 48-entry public trending request yielded 42 usable repositories. Those numbers can change. A [tool review](tools-update.md) separately checks what each tool actually supports.

A file from the finder has to share a reviewed publisher, revision, original model, architecture and license. The automatic extension supports unambiguous single files with known precision and file layout. A publisher edit cannot install an engine. After verification, the personal file joins Explore with its own date. It stays out of the shared index and the default automatic choices. A revoked layout removes the offer, while test history stays readable.

## Repeat the check

The [later upstream and offline check](listings.md) adds the results after handling more precision labels and a duplicate file. Its separate measurements leave the earlier run above intact.

See the [command examples](../../native/README.md#explore-files-and-compare-other-machines) or follow [the code in the offline guide](../../Inside-Will-It-Cook.html#explore/6). The live contract test sends metadata requests for the reviewed revisions to Hugging Face. It checks for each reviewed file, tries adding one alternative at a time, reads the result again offline and confirms that Auto still sees only the original set. It stops at the first error and refuses more than 32 distinct revisions.

```sh
cd native
cargo test --locked --test publisher_revisions -- --ignored --nocapture
```

This test runs only when explicitly requested. The normal tests use local fixtures for delayed replies, user cancellation, partial metadata, alias paths, rate limits and conflicting digests. A successful live check verifies what the provider reported that day. New layouts, changed APIs and new executable code still need review.
