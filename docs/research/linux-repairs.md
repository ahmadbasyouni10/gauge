# Four model files on the same five JavaScript repairs

On 15 December 2026, **Gemma 4 E4B Q4_K_M with Aider** fixed interval merging and cache expiration twice. It failed on pagination, cancellation and CSV. No pair cleared the bar for unattended work. For small supervised changes in this Linux setup, Gemma with Aider is the first pair I would try.

| Model file | Client | Solved twice | Attempts solved | Median | Total |
| --- | --- | ---: | ---: | ---: | ---: |
| Gemma 4 E4B Q4_K_M | Aider | 2/5 | 4/10 | 11.5 s | 152.5 s |
| Qwen3.5 9B Q4_K_M | OpenCode | 1/5 | 2/10 | 40.6 s | 357.0 s |
| Gemma 4 E4B Q4_K_M | OpenCode | 0/5 | 0/10 | 10.0 s | 90.4 s |
| Qwen3.5 9B Q4_K_M | Aider | 0/5 | 0/10 | 14.3 s | 179.9 s |
| Qwen3.5 9B Q5_K_M | OpenCode | 0/5 | 0/10 | 26.2 s | 316.7 s |
| Qwen3.5 9B Q5_K_M | Aider | 0/5 | 0/10 | 17.9 s | 264.7 s |
| Qwen3.5 4B Q4_K_M | OpenCode | 0/5 | 0/10 | 10.0 s | 147.9 s |
| Qwen3.5 4B Q4_K_M | Aider | 0/5 | 0/10 | 8.8 s | 86.5 s |

Times include client startup, tools and unsuccessful attempts. They exclude server load, file verification and grading. The second round reversed all 40 attempts. A solve required a changed file and every visible and hidden check passing. Each task gave the same pass or loss in both rounds. Repeats with seed 42 are a stability check. Five selected tasks are too few to predict success on a new repository.

## What changed with the file and the tool

- **24 of 30 attempts** that passed every visible check missed a hidden check. With Aider, Gemma passed six of seven hidden pagination checks twice. Its patch retried after a truthy flag when the issue required literal `true`.
- With OpenCode, the 9B Q4 file passed all five hidden interval checks twice. Q5 passed four both times. Frozen, unsorted input exposed the missed case. This is one task that split two files, far too little evidence to call either quantization better in general.
- Of 80 attempts, 10 ran out of budget, 4 were cut off and 2 returned a JavaScript syntax error. All 14 budget and truncation stops reached 2,048 output tokens. Neither syntax error got past loading the module. The [public record](linux-summary.json) uses `null` when no named checks ran. All 16 attempts count as losses.
- The three distinct passing changes were inspected. No tampering was apparent. The generated cache fix scans the map while evicting items. Passing these functional tests says nothing about constant-time performance.

## What was held constant

The [recipe](../../coding/variants.example.json) and [protocol](coding-protocol.md) ran from 08:30 to 09:04 UTC under Ubuntu 26.04.1 LTS on WSL2. The guest reported a Ryzen 7 7700X3D, 15.18 GiB of RAM and a single RTX 3060 with 12 GiB of VRAM, driver 621.24. Model files were read-only on the Windows volume. The Linux runtime used a private copy of `libgomp1`.

llama.cpp b13171 used CUDA 12.8, one slot, eight threads, 16,384 tokens of context, Q8_0 cache, Flash Attention on and reasoning off. It reported 33 of 33 GPU layers for each Qwen file and 43 of 43 for Gemma. The first request of every attempt reused zero prompt tokens. Each client had up to eight calls, 2,048 generated tokens and 180 seconds. Temperature was zero. OpenCode 1.19.6 used the Build agent and file tools. Aider 0.86.2 used whole-file replacement.

Across 1,199 samples, with none missed, available guest RAM dipped to 12.69 GiB. Whole-device VRAM usage peaked at 7.31 GiB and the hottest sample was 70 °C. Samples can miss spikes. WSL could not see Windows foreground activity. A software-rendered Windows browser check overlapped the first Q5 interval attempts and the beginning of the cache task between 08:39:12 and 08:39:52 UTC. Some file copies and documentation work also took place. Treat small timing differences with caution.

The [Windows comparison](paired-results.md) used a different runtime build, a working set limit and a different lineup. It included the 35B. This run did not. Keep the rankings separate.

## Check the record

Gauge `4d2c145e3d102ba5d25c30d63cd7e01c434b4129` produced these results. The snapshot pins the release executable, exact recipe, client adapter, source revisions, archive digests, ordered model files and task hashes. It omits submitted code, log text and machine identifiers. Each row contains a submission state, the number of visible and hidden checks passed and milliseconds spent. Run `node --test test/paired-summary.test.mjs` to recalculate both comparison tables. Arithmetic checks cannot authenticate a private run.

A later single-function draft used the Linux recommendation. Aider with Gemma returned a replacement in one call and 4.588 seconds after loading. The draft used explicit null and undefined checks to preserve zero and false. It was inspected, stayed unapplied and did not enter the score.
