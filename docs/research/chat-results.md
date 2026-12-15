# Five model files on the Deep chat checks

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

## How to read the measurements

Gauge ran each trial separately with a native Linux release build on Ubuntu 26.04.1 LTS under WSL2. The model files were read-only on the Windows volume. The runtime used a private copy of `libgomp1`.

llama.cpp `b13171-linux-cuda` used eight threads, a 4,096-token context and F16 cache. The loader reported all requested layers on one RTX 3060 (12 GiB).

Each [writing sample](../../native/src/session.rs) generated 128 tokens before the checks began. Check time covers only the questions attempted. The same writing prompt took 43 to 62 tokens. Background load is unknown. These timings describe individual trials. The [Windows coding study](paired-results.md) used different tasks and settings.

The [summary](chat-summary.json) pairs each input SHA-256 with its [model file](../../native/data/models.json). Timestamps mark the end of the writing sample. Outcomes follow suite order. A `null` means skipped. Run `node --test test/chat-summary.test.mjs` to check the table and stopping points. The public data cannot authenticate the inputs or regrade the replies.
