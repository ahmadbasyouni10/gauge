# What does recording cost?

On one RTX 3060, the installed Gauge window with replay recording slowed generation by **0.47%**. The paired 95% interval for the slowdown was **0.24% to 0.70%**. That fits inside the [one percent limit set before collection](overhead-protocol.md).

| Windows x64 on 15 December 2026 UTC | Geometric mean tokens/s |
| --- | ---: |
| Installed CLI, recording off | 52.400 |
| Installed desktop, recording on | 52.156 |

[Trial table with both warmups and all 80 timed rates](overhead-3060.json) · [Analysis](../../tools/overhead/report.mjs) · [Source revision](https://github.com/ahmadbasyouni10/gauge/tree/c01b231804de90cdb2380d3e4c19a15b72f82bc2)

## What ran

The same installed Windows package supplied both executables. Each run started a new llama.cpp b13171 CUDA server with Qwen3.5 9B Q4_K_M, 33 GPU layers requested, F16 cache, 4,096 context and eight CPU threads. Each prompt had 45 tokens. Each response had 128. Work started with a warmup in each mode. The 20 blocks of four launches followed the fixed order from 05:46 to 06:04 UTC. All scheduled runs completed. The loader reported 33 of 33 layers on the GPU for all 41 desktop launches, including the warmup. The CLI intentionally kept loader reporting off. A second read of the local receipts reproduced the summary.

The desktop started from Home and used the normal test control. Its simple progress view, polling, stream metadata, placement logs and sensor sampling are included together. Chat, the full animated instrument, playback and X-ray are outside this comparison. The rate measures generation, excluding launch, verification, prompt processing and first-token latency.

## What can change the answer

The browser category remained present. Other development work continued, including software-rendered UI checks. App detection cannot tell two browser workloads apart. End temperatures ranged from 56 to 65 °C in timed runs. Three of the 20 blocks exceeded one percent. The interval applies to the average paired log difference for this session. It cannot rule out drift between blocks, other hardware behaving differently or later code changing the cost.

The [protocol](overhead-protocol.md) explains how to repeat the study in a separate profile. The public summary contains timestamps, hashes, categories, settings and rates. Raw launch reports stay on the machine and out of recommendation history.
