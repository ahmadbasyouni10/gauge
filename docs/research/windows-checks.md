# Deep chat checks on Windows

**All five runs received a [Cooked](verdict.md) verdict.** Qwen3.5 4B wrote fastest at 83.7 tokens/s. It missed the same two checks as both 9B files.

One measurement per file on 15 December 2026 UTC. GPU layers show the count reported by the loader over the count requested.

| Model file | GPU layers | Writing | Check time | Passed / attempted | Missed checks |
| --- | ---: | ---: | ---: | ---: | --- |
| Qwen3.5 4B Q4_K_M | 33/33 | 83.7 tokens/s | 1.590 s | 3/5 | Follow instructions, Calculate totals |
| Qwen3.5 9B Q4_K_M | 33/33 | 52.9 tokens/s | 2.356 s | 3/5 | Follow instructions, Calculate totals |
| Qwen3.5 9B Q5_K_M | 33/33 | 46.6 tokens/s | 2.650 s | 3/5 | Follow instructions, Calculate totals |
| Qwen2.5 Coder 7B Q4_K_M | 29/29 | 60.6 tokens/s | 1.320 s | 2/4 | Extract JSON, Call a tool |
| Gemma 4 E4B Q4_K_M | 43/43 | 71.0 tokens/s | 1.470 s | 3/5 | Extract JSON, Calculate totals |

[Deep](checks.md) requires six passes. It stops after at least three attempts and two misses. No run reached **Find two records**. Coder also skipped **Calculate totals**. On totals, the three Qwen3.5 files returned wrong counts. Gemma failed the JSON format check, so its arithmetic remains unknown.

## What ran

The installed CLI came from [MSVC build d7e495b](https://github.com/ahmadbasyouni10/gauge/actions/runs/49501660264) in an isolated per-user installation. llama.cpp `b13171-win-cuda` used eight threads, a 4,096-token context and F16 cache on an RTX 3060 with 12 GiB.

[Writing](../../native/src/session.rs) measures generation over 128 tokens. Check time covers only the questions attempted afterward. Each file had the same outcomes in the separate [Linux runs under WSL2](chat-results.md). Background load is unknown. These samples cannot isolate an operating system effect.

The [redacted measurements](windows-checks.json) include SHA-256 digests for the installed CLI, model files and private input records. Timestamps mark the machine reading after writing. In suite order, `null` means skipped. `loadMs` times server startup including model loading. `firstMs` measures the wait for generated content, which can include reasoning. `elapsedMs` covers the local job through server shutdown, before saving.

Run `node --test test/windows-checks.test.mjs` to check the table and public fields. The summary cannot authenticate the private records or regrade replies.
