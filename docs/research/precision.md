# Does a larger Qwen3.5 4B file help?

**Q4_K_M wrote fastest. All three files missed the same two questions.** Q8_0 took 1.62 GiB more space than Q4_K_M. At a 4,096-token limit, its first token arrived 0.046 s sooner and its writing speed was 27.6 tokens/s lower.

## Measured on 15 December 2026 UTC

Each row gives medians from three runs on one RTX 3060. First-token times include the observed range. Differences use unrounded measurements. The files were Q4_K_M (2.55 GiB), Q5_K_M (2.93 GiB) and Q8_0 (4.17 GiB) from the same [model revision](../../native/data/models.json).

| File | Context limit | First token (s) | Writing | VRAM rise | Guest RAM rise | Check time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Q4_K_M | 4,096 | 0.156 (0.155–0.164) | 89.1 tokens/s | 2.92 GiB | 0.50 GiB | 1.576 s |
| Q5_K_M | 4,096 | 0.137 (0.137–0.141) | 78.4 tokens/s | 3.29 GiB | 0.48 GiB | 1.624 s |
| Q8_0 | 4,096 | 0.110 (0.109–0.142) | 61.5 tokens/s | 4.54 GiB | 0.49 GiB | 1.913 s |
| Q4_K_M | 16,384 | 0.143 (0.141–0.154) | 89.1 tokens/s | 3.33 GiB | 0.51 GiB | 1.567 s |
| Q5_K_M | 16,384 | 0.132 (0.132–0.139) | 78.2 tokens/s | 3.74 GiB | 0.49 GiB | 1.628 s |
| Q8_0 | 16,384 | 0.111 (all three) | 61.6 tokens/s | 4.97 GiB | 0.49 GiB | 1.923 s |

Q8_0 had the shortest median wait at both limits. At 4,096, one Q8_0 run took 0.142 s to deliver its first token, longer than all three Q5_K_M runs. With three observations per setting, the lead may not repeat. Server startup and model loading took 14.515 s to 24.603 s before the first-token timer began.

Every [writing sample](../../native/src/session.rs) used the same 45-token prompt and generated 128 tokens. Even with that short input, the median VRAM rise was 0.42 GiB to 0.44 GiB higher at the 16,384-token limit.

## What each file got wrong

All 18 retained runs named the shelf, extracted the packing note and requested the stock lookup correctly. Each chose the third word instead of the fourth and got both card counts wrong. That left **three passes in five attempts** and a [Cooked](verdict.md) verdict. [Deep](checks.md) needs six passes. It stopped before **Find two records**, leaving retrieval ungraded.

Repeating five fixed questions tells us little about other tasks or long prompts. Q8_0 is itself quantized. Without a full-precision reference, these results cannot measure how much quality each file lost.

## How to repeat the comparison

The release CLI at `b0c9002` ran on Ubuntu 26.04.1 LTS under WSL2. The guest reported a Ryzen 7 7700X3D, 15.18 GiB of RAM and 12 GiB of VRAM. Auto requested 33 GPU layers. llama.cpp `b13171-linux-cuda` reported all 33, with eight threads and F16 cache.

Run `gauge test --model ID --level deep --context N --output FILE` with the IDs, limits and order in the [public summary](precision.json). Bubblewrap mounted the warm model cache read-only and left the profile writable. Each run launched a fresh server under a lock. Clocks, temperature and background load were uncontrolled.

Another process extracted files during the first 4,096-token group. We marked all three runs exploratory, left them out of the medians and repeated the group in the same order at the end. Among retained runs, each file came first, second and third once at each limit.

The [first-token timer](../../native/runner/src/stream.rs) starts at request submission and stops at the first generated content, which can include reasoning. That event matched the first of 128 numbered tokens in every run. The wait from truncated offsets (`firstFromOffsetsMs`) agreed with the direct timer (`firstMs`) within 0.001 s. Writing uses the runtime generation rate. Check time covers only the questions attempted afterward.

[Memory readings](../../native/src/trace.rs) span preflight through writing. VRAM rise uses the highest observed increase in device-wide usage. Guest RAM rise uses the largest drop in available guest memory. Both include other activity. They can peak at different times and miss short spikes.

The summary pins the CLI, model files and private input records by SHA-256. Timestamps mark the end of writing in UTC. Outcomes follow suite order. A `null` means skipped. Run `node --test test/precision.test.mjs` to check file identities, exclusions and medians. The public data cannot authenticate the private runs or regrade replies.
