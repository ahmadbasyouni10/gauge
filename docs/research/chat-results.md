# Deep chat checks on Ubuntu under WSL2

## Release build with five model files

**All seven runs received a [Cooked](verdict.md) verdict after two failed checks.** Qwen3.5 4B wrote fastest at 89.1 tokens/s. It missed the same checks as both 9B files. The 9B Q5_K_M file took 0.84 GiB more space than Q4_K_M.

Each row shows the latest run for that file on 15 December 2026 UTC. Deep requires six passes. The table counts only attempted checks.

| Model file | Size | Writing | Check time | Passed / attempted | Missed checks |
| --- | ---: | ---: | ---: | ---: | --- |
| Qwen3.5 4B Q4_K_M | 2.55 GiB | 89.1 tokens/s | 1.582 s | 3/5 | Follow instructions, Calculate totals |
| Qwen3.5 9B Q4_K_M | 5.29 GiB | 54.7 tokens/s | 2.455 s | 3/5 | Follow instructions, Calculate totals |
| Qwen3.5 9B Q5_K_M | 6.13 GiB | 48.7 tokens/s | 2.654 s | 3/5 | Follow instructions, Calculate totals |
| Qwen2.5 Coder 7B Q4_K_M | 4.36 GiB | 63.2 tokens/s | 1.265 s | 2/4 | Extract JSON, Call a tool |
| Gemma 4 E4B Q4_K_M | 4.64 GiB | 74.1 tokens/s | 1.399 s | 3/5 | Extract JSON, Calculate totals |

The [suite](checks.md) stops at the first point with at least three checks and two failures. **No run reached the retrieval check, Find two records.** Both Coder runs also skipped totals. On totals, Qwen3.5 returned a wrong count. Gemma failed the single JSON object requirement, so its arithmetic remains unknown.

Two files ran twice. Both repeated every pass and miss. In the earlier runs, Qwen3.5 9B Q4_K_M wrote 54.9 tokens/s and Qwen2.5 Coder 7B Q4_K_M wrote 62.8 tokens/s.

### How to read the measurements

Gauge ran each trial separately with a native Linux release build on Ubuntu 26.04.1 LTS under WSL2. The model files were read-only on the Windows volume. The runtime used a private copy of `libgomp1`.

llama.cpp `b13171-linux-cuda` used eight threads, a 4,096-token context and F16 cache. The loader reported all requested layers on one RTX 3060 (12 GiB).

Each [writing sample](../../native/src/session.rs) generated 128 tokens before the checks began. Check time covers only the questions attempted. The same writing prompt took 43 to 62 tokens. Background load is unknown. These timings describe individual trials. The [Windows coding study](paired-results.md) used different tasks and settings.

## Debug build with four model files

**Granite wrote 427.9 tokens/s and missed all three questions it attempted.** Each file ran once on 15 December 2026 UTC. All four runs earned a [Cooked](verdict.md) verdict.

| Model file | Size | Writing | Check time | Passed / attempted | Missed checks |
| --- | ---: | ---: | ---: | ---: | --- |
| Granite 4.0 350M Q4_K_M | 0.22 GiB | 427.9 tokens/s | 0.109 s | 0/3 | Chat follow-up, Follow instructions, Extract JSON |
| SmolLM3 3B Q4_K_M | 1.78 GiB | 125.9 tokens/s | 0.939 s | 2/4 | Extract JSON, Call a tool |
| Ministral 3 3B Instruct Q4_K_M | 2.00 GiB | 103.6 tokens/s | 0.748 s | 1/3 | Follow instructions, Extract JSON |
| Phi-4 mini Q4_K_M | 2.32 GiB | 106.9 tokens/s | 0.374 s | 0/3 | Chat follow-up, Follow instructions, Extract JSON |

All four missed **Extract JSON**. SmolLM3, Ministral and Phi-4 mini got every value right but wrapped the object in a code block. The [grader](../../native/src/checks/grade.rs) accepts only the object itself. Granite also failed the single-object rule. Its values remain unknown.

Granite and Phi-4 mini missed the exact shelf answer (`oak`). Both also missed the word pair (`tea/water`), as did Ministral. The saved grades leave open whether the words or the formatting were wrong.

Three runs stopped after the minimum of three questions. Only SmolLM3 reached **Call a tool**. It sent a message instead of requesting a stock lookup. **All four skipped Calculate totals and Find two records.**

### What ran

The Linux debug build at `7d0f853` ran `gauge test --model ID --level deep --download` on Ubuntu 26.04.1 LTS under WSL2. The guest used the model directory on the Windows volume. The `b13171-linux-cuda` loader reported all requested layers on the RTX 3060. Each run used eight threads, a 4,096-token context and F16 cache.

The same writing prompt took 34 to 568 tokens after formatting. Each sample generated 128 tokens. Check time excludes the download, startup and writing sample. Total elapsed time was unavailable.

A GPU lock kept the runs separate. No other model ran. The guest detected no foreground app categories. On Windows, headless Edge rendered a preview of the index in software around 10:05:13 UTC during the Ministral download. Ministral finished its writing sample at 10:05:47 UTC. Background load was uncontrolled. Avoid ranking speeds across builds.

## Qwen3.5 2B on the same guest

On 15 December 2026 at 10:42:49 UTC, a [release CLI](../../native/src/main.rs) built from the native sources at `6e5b145` reused the Windows Q4_K_M file. One Deep trial wrote 128 tokens at 179.5 tokens/s. It passed the conversation, JSON and stock request, chose the first word instead of the fourth and got both card counts wrong. Two misses stopped the trial before retrieval. Verdict **Cooked**. An individual extraction pass still appears under that task in Explore.

The driver reported 25 of 25 layers on the same GPU with `b13171-linux-cuda`, 4,096 tokens, F16 and eight threads. The first generated token took 100 ms. The checks took 751 ms. The job took 17,449 ms before saving. No foreground categories were detected in the guest. Host load was uncontrolled.

- File SHA-256 `aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223`
- CLI SHA-256 `d8325a68726de9d9f2dead77e0fbd1071a61c5b3dcc904e095250c7b5a9666bb`
- Private result SHA-256 `8b0dda969d95e4b0a23c367c051839321cf138af45aca8d78fe1503bb54ab1ae`

## Check the measurements

The [release summary](chat-summary.json) and [debug summary](chat-debug.json) pair each private record’s SHA-256 with its [model file](../../native/data/models.json). The debug summary also pins the CLI binary. Timestamps mark the machine reading after writing. Outcomes follow suite order. A `null` means skipped.

Run `node --test test/chat-summary.test.mjs` to check both tables and stopping points. The public data cannot authenticate the inputs or regrade the replies.
