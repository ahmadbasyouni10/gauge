# What does recording cost?

On one RTX 3060, the installed Gauge window with replay recording slowed generation by **0.47%**. The paired 95% interval for the slowdown was **0.24% to 0.70%**. That fits inside the [one percent limit set before collection](overhead-protocol.md).

| Windows x64 on 15 December 2026 UTC | Geometric mean tokens/s |
| --- | ---: |
| Installed CLI, recording off | 52.400 |
| Installed desktop, recording on | 52.156 |

[Trial table with both warmups and all 80 timed rates](overhead-3060.json) · [Analysis](../../tools/overhead/report.mjs) · [Source revision](https://github.com/ahmadbasyouni10/gauge/tree/c01b231804de90cdb2380d3e4c19a15b72f82bc2)

## What ran

The same installed Windows package supplied both executables. Each run started a new llama.cpp b13171 CUDA server with Qwen3.5 9B Q4_K_M, 33 GPU layers requested, F16 cache, 4,096 context and eight CPU threads. Each prompt had 45 tokens. Each response had 128. Work started with a warmup in each mode. The 20 blocks of four launches followed the fixed order from 05:46 to 06:04 UTC. All scheduled runs completed. The loader reported 33 of 33 layers on the GPU for all 41 desktop launches, including the warmup. The CLI intentionally kept loader reporting off. A second read of the local receipts reproduced the summary.

The desktop started from Home and used the normal test control. Its simple progress view, polling, stream metadata, placement logs and sensor sampling are included together. Chat, the full animated instrument, playback and X-ray are outside this comparison. The rate measures generation, excluding launch, verification, prompt processing and first-token latency. This Windows build predates the in-test game check and GPU energy sampling.

## What can change the answer

The browser category remained present. Other development work continued, including software-rendered UI checks. App detection cannot tell two browser workloads apart. End temperatures ranged from 56 to 65 °C in timed runs. Three of the 20 blocks exceeded one percent. The interval applies to the average paired log difference for this session. It cannot rule out drift between blocks, other hardware behaving differently or later code changing the cost.

The [protocol](overhead-protocol.md) explains how to repeat the study in a separate profile. The public summary contains timestamps, hashes, categories, settings and rates. Raw launch reports stay on the machine and out of recommendation history.

## Ubuntu under WSL2, with energy sampling

On the same RTX 3060, the later Ubuntu desktop wrote **53.197 tokens/s** and the CLI wrote **53.201 tokens/s**. The estimated change was **−0.008%**, with a paired 95% interval from **−0.136% to +0.132%**. Both bounds lie inside ±1%. The interval includes zero.

[All launches](overhead-wsl.json) · [Build source](https://github.com/ahmadbasyouni10/gauge/tree/477d4990f10c884f3bd9745d36110fd4f2451dde) · [Energy measurement](energy.md)

The Ubuntu 26.04 package ran in an isolated, offline filesystem. Inference used CUDA and driver 621.24. The desktop used WebKitGTK 2.52.6 with software rendering on an Xvfb display. This measures recording, polling and the simple test screen together in that environment. It does **not** establish the cost of hardware compositing on Windows. The Windows result above remains separate.

The first attempt stopped before the first warmup produced a token. The sensor could see the GPU, but the runtime's clean environment couldn't resolve the WSL driver libraries. I registered the existing driver directory in a private loader cache for this isolated image, verified the runtime's own device list with an empty environment, and started the one fresh attempt allowed by the protocol. No change to the host or system driver.

From 16:33 to 16:47 UTC on 15 December 2026, the two warmups and 80 scheduled measurements all completed. Same model digest, 33 layers, eight threads, F16 cache, 4,096 context, 45 input and 128 output tokens. Neither arm ran the answer checks. Both included the game check. The desktop recorded every output token and a pair of GPU energy readings around each reply. All 41 desktop launches confirmed 33 of 33 layers. The untraced CLI did not save loader counts. A second pass over the receipts reproduced the saved summary byte for byte.

The 20 blocks ranged from −0.450% to +0.818%. By order, ABBA averaged −0.073% and BAAB +0.058%. The first ten blocks averaged −0.009% and the last ten −0.006%. These are descriptive splits of the same data. End temperatures in the timed trials ranged from 55 to 64 °C. No desktop sample reported a thermal slowdown. The isolated app list cannot describe the host desktop, where source review continued.

## The redesigned window, 22 December

Version 0.4.0 wrote **56.435 tokens/s** with its window open and recording. The CLI wrote **56.466**. The change was **−0.056%**, with a paired 95% interval from **−0.107% to −0.002%**. That is a real cost, and it is far inside the 1% limit.

[All launches](overhead-0.4.json) · [Build source](https://github.com/ahmadbasyouni10/gauge/tree/7c42a951ebb638a7001dc4a31d6acdb0edc73d82) · [Protocol](overhead-protocol.md)

Same RTX 3060, same Qwen3.5 9B Q4_K_M file, 33 GPU layers, F16 cache, 4,096 context, 45 input and 128 output tokens. Two warmups and 80 timed launches ran from 06:43 to 06:57 UTC in WSL2 Ubuntu. None failed or was dropped. The 20 blocks ranged from −0.251% to +0.257%. End temperatures ranged from 55 to 65 °C.

The window drew on a virtual display with software rendering. A second Gauge window sat idle on the PC. A few GitHub status checks ran during the study. None of this measures a hardware-drawn window on Windows. [The 15 December study](#what-can-change-the-answer) did that with the previous design.
