# Five JavaScript repairs on one RTX 3060

On 15 December 2026, **Qwen4 35B A3B with OpenCode** fixed three problems twice on this PC. It merged intervals, expired cache entries and synced a paginated feed. It missed queue cancellation and streamed CSV both times. Those four misses cost 131.9 seconds. No pair passed all ten attempts, the requirement for unattended work.

| Model file | Client | Solved twice | Attempts solved | Median | Total |
| --- | --- | ---: | ---: | ---: | ---: |
| Qwen4 35B A3B IQ3_XXS | OpenCode | 3/5 | 6/10 | 27.8 s | 288.6 s |
| Qwen4 35B A3B IQ3_XXS | Aider | 2/5 | 4/10 | 16.2 s | 166.9 s |
| Qwen3.5 9B Q4_K_M | OpenCode | 1/5 | 2/10 | 41.8 s | 368.8 s |
| Qwen3.5 9B Q4_K_M | Aider | 0/5 | 0/10 | 13.5 s | 181.4 s |
| Qwen2.5 Coder 7B Q4_K_M | OpenCode | 0/5 | 0/10 | 8.1 s | 78.7 s |
| Qwen2.5 Coder 7B Q4_K_M | Aider | 0/5 | 0/10 | 7.8 s | 75.3 s |

For assisted repairs, the [protocol](coding-protocol.md) ranked pairs by how many problems they solved twice, then by total solves. No timing tiebreak was needed. Times include client startup, tools, retries and losses. They exclude file verification, server launch and grading.

## What the visible tests missed

A solve required a completed submission, a changed file and every check passing. **19 of 31 attempts that passed all visible checks failed a held-out check.** On CSV, the 35B with OpenCode passed all three visible checks twice. Each time it passed only three of six held-out checks.

One problem separated the 35B clients. Aider finished sooner but missed one held-out paging check each time. It fixed intervals and cache expiration twice.

With OpenCode, the 7B left every starter unchanged. The 9B fixed intervals twice but hit the token limit on all four queue and CSV attempts. Those stops earned zero credit.

The [five tasks](../../coding/tasks) had 15 visible and 30 held-out checks. Both clients saw the same issues, starter files and visible checks in isolation. Their prompts and tools differed. The second round reversed the order of all 30 attempts. Each client went first five times per model. Every pass and loss repeated. Five selected problems with a fixed seed cannot predict a success rate for another repository.

A separate sandbox ran submissions alongside the grader. Manual inspection of all five distinct passing changes found no sign of tampering. It cannot rule out a bypass.

## Measured setup · 15 December 2026, 07:11–07:32 UTC

- Windows x64 reported an AMD Ryzen 7 7700X3D, 31.1 GiB usable RAM and NVIDIA GeForce RTX 3060 with 12 GiB VRAM, driver 621.24.
- llama.cpp b13171 used CUDA 12.4, eight threads, one slot, 16,384 tokens of context, Q8_0 cache, Flash Attention on and reasoning off. Each first request reused zero prompt tokens. The loader reported 33/33 GPU layers for 9B, 29/29 for 7B and 42/42 for 35B. The 35B recipe also requested CPU placement for experts in 29 layers.
- An 11 GiB server working set cap could force disk rereads. The browser category stayed present. Across 604 samples with none missed, available RAM dipped to 4.37 GiB and whole-device VRAM use reached 7.11 GiB. Samples can miss spikes and changes in background load.
- WSL2 ran OpenCode 1.19.6 in Build mode with file tools and Aider 0.86.2 in whole-file mode. Each attempt had a limit of eight calls, 2,048 generated tokens and 180 seconds. Temperature was zero and the seed was 42.

## Why the earlier 40 attempts stay separate

In the [13 December study](audit.md) the 9B scored 0/10 with each client. The 35B scored 6/10 with OpenCode and 5/10 with Aider. The [earlier setup](../../coding/rtx3060.json) used a shared GPU layer request. This run added the 7B, specified placement per model and capped the working set. The studies cannot isolate why scores changed.

## Check the numbers

The [Linux comparison](linux-repairs.md) repeated the five repairs under WSL2 with four files, including two quantizations of the 9B. The [Windows chat checks](windows-checks.md) asked different questions. Neither changes this ranking.

The [public record](paired-summary.json) lists both rounds per task. Each entry gives the submission state, visible and held-out pass counts, then elapsed milliseconds. Run `node --test test/paired-summary.test.mjs` to recalculate the table. This checks arithmetic. It cannot authenticate the run or regrade private submissions.

Gauge `ad04853d93ce7fe0b7ed6972bc6bec9c057987dd` ran the [three-model recipe](../../coding/compare.example.json). The record pins the Windows executable, [runtime archives](../../native/acquire/src/pins.rs), [ordered model files](../../native/data/models.json), tasks and adapter by SHA-256. At that revision the protocol hash excluded the [client verifier](../../coding/bootstrap.py), so its hash appears separately. The app does not read this record to choose a setup.
