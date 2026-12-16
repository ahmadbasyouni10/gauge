# Which layers move the cache?

On a dedicated GPU, the first step moves the output. The attention cache stays in system memory. For Qwen3.5 9B the second step moves one eighth of that cache.

Checked 16 December 2026 UTC against [llama.cpp b13171](https://github.com/ggml-org/llama.cpp/tree/88405c1afe4557e6e90e078650d94d61a3a568aa) and the [15 December catalog](../../native/data/models.json) at `0851811`. The first step used published code and configurations. A [separate measurement](#check-the-estimate-on-a-real-card) compared the resulting estimates with four installed files.

## Follow the block

The [launcher](../../native/runner/src/launch.rs#L228-L274) requests one slot, one device, an explicit layer count and no automatic fitting. Auto uses F16 for keys and values. At zero GPU layers Gauge disables [cache offload](https://github.com/ggml-org/llama.cpp/blob/b13171/common/common.cpp#L1748-L1779). `--cache-ram 0` disables a separate [prompt cache](https://github.com/ggml-org/llama.cpp/blob/b13171/tools/server/server-context.cpp#L1636-L1645). `--n-cpu-moe` places [expert weights](https://github.com/ggml-org/llama.cpp/blob/b13171/common/arg.cpp#L2754-L2762) independently.

Number blocks from zero. For `N` blocks and `g` requested GPU layers, [the loader](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-model.cpp#L1949-L1974) puts block `i` on the GPU when `i ≥ max(0, N + 1 − g)`. Charge each [key and value (KV) buffer](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-kv-cache.cpp#L165-L234) to the device of the block that stores it. Charge earlier blocks to system memory. Count shared physical memory once. Round context up to a [multiple of 256 tokens](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-context.cpp#L407-L420).

## Check the catalog

Open the pinned configs below and use `text_config` where present. Multiply KV heads by head width and four bytes per F16 key and value pair. Use `head_dim` when supplied, otherwise `hidden_size / num_attention_heads`. Sum over blocks that store KV. This reproduces `kvBytes` for 17 of 19 entries, covering every variant in the table.

| Publisher config | Blocks storing KV | Bytes per block per token |
| --- | --- | ---: |
| [Qwen2.5 0.5B](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct/blob/7ae557604adf67be50417f59c2c2f167def9a775/config.json#L9) | All 24 | 512 |
| [Qwen2.5 Coder 7B](https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct/blob/c03e6d358207e414f1eca0bb1891e29f1db0e242/config.json#L9) and [Qwen3 Coder 30B](https://huggingface.co/Qwen/Qwen3-Coder-30B-A3B-Instruct/blob/b2cff646eb4bb1d68355c01b18ae02e7cf42d120/config.json#L10) | All 28 and 48 respectively | 2,048 |
| [Granite 4.0 350M](https://huggingface.co/ibm-granite/granite-4.0-350m/blob/bd8a1497065c0d6ba1ef19af6b0d2b14bacf71c2/config.json#L16) | All 28 | 1,024 |
| [SmolLM3 3B](https://huggingface.co/HuggingFaceTB/SmolLM3-3B/blob/fcdab600285a1a9288ed2b08a38e2499bb9cca79/config.json#L13) | All 36, including those [without rotary encoding](https://github.com/ggml-org/llama.cpp/blob/b13171/src/models/smollm3.cpp#L5-L35) | 2,048 |
| [Ministral 3 3B](https://huggingface.co/mistralai/Ministral-3-3B-Instruct-2512/blob/d07744a1b69c36ce86636d90ac03c7ca710d40d4/config.json#L25) and [Phi-4 mini](https://huggingface.co/microsoft/Phi-4-mini-instruct/blob/cfbefacb99257ffa30c83adab238a50856ac3083/config.json#L18) | All 26 and 32 respectively. [Phi disables the sliding window](https://github.com/ggml-org/llama.cpp/blob/b13171/src/models/phi3.cpp#L13-L24). | 4,096 |
| [Qwen3.5 0.8B](https://huggingface.co/Qwen/Qwen3.5-0.8B/blob/2fc06364715b967f1860aea9cf38778875588b17/config.json#L13) and [2B](https://huggingface.co/Qwen/Qwen3.5-2B/blob/15852e8c16360a2fea060d615a32b45270f8a8fc/config.json#L13) | 3, 7, 11, 15, 19, 23 | 2,048 |
| [Qwen3.5 4B](https://huggingface.co/Qwen/Qwen3.5-4B/blob/851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a/config.json#L13) and [9B](https://huggingface.co/Qwen/Qwen3.5-9B/blob/c202236235762e1c871ad0ccb60c8ee5ba337b9a/config.json#L13) | Same six plus 27 and 31 | 4,096 |

[Qwen3.5](https://github.com/ggml-org/llama.cpp/blob/b13171/src/models/qwen35.cpp#L15-L23) keeps [recurrent state](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-memory-recurrent.cpp#L83-L155) on each intervening block’s device. With one slot and [no speculative decoding](https://github.com/ggml-org/llama.cpp/blob/b13171/common/common.h#L399-L434), this costs a fixed 1,122,304 bytes per linear block for the smaller pair or 2,195,456 for the larger pair. Use the [converted dimensions](https://github.com/ggml-org/llama.cpp/blob/b13171/conversion/qwen.py#L457-L471) and multiply the sum of [convolution and state lengths](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-hparams.cpp#L236-L273) by [four bytes](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-model.cpp#L3539-L3566).

## Two exceptions

**[Gemma 4 E4B](https://huggingface.co/google/gemma-4-E4B-it/blob/4ecc2ba63bcac23ba4a767fc87025b1450f84c9c/config.json#L69)** has a catalog allowance of 42 × 4,096 bytes per token. Only blocks 0–23 allocate KV. The last 18 [read sliding keys and values from block 22 and global ones from block 23](https://github.com/ggml-org/llama.cpp/blob/b13171/src/models/gemma4.cpp#L5-L26). The first cache moves at step 20, with block 23.

Global blocks 5, 11, 17 and 23 each use 4,096 bytes per token. The 20 sliding blocks each use 2,048 bytes per cell, or 3,072 if the cache [pads transposed values](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-kv-cache.cpp#L208-L210). With [full window storage off](https://github.com/ggml-org/llama.cpp/blob/b13171/common/common.h#L606), the 512-token window plus the [default 512-token microbatch](https://github.com/ggml-org/llama.cpp/blob/b13171/common/common.h#L485-L486) gives [1,024 cells](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-kv-cache-iswa.cpp#L69-L81). At 4,096 tokens that gives 104 MiB, or 124 MiB with padding. The catalog’s 672 MiB includes an allowance for blocks that share storage.

**[Qwen4 35B A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B/blob/c93e56b88723044caa5fb44d752795e41f7a0cc8/config.json#L14)** has 41 catalog blocks. The [ordinary context](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-model.cpp#L3482-L3505) skips the prediction block at 40. The first KV buffer moves at step 3. Blocks 3, 7, …, 39 each use 2,048 bytes per token plus 512 for [raw and pooled](https://github.com/ggml-org/llama.cpp/blob/b13171/src/models/qwen4exp.cpp#L57-L84) [indexer keys](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-memory-hybrid-idx.cpp#L51-L71). At 4,096 tokens the catalog’s 88 MiB falls 12 MiB short of the estimated 100 MiB. The 30 linear blocks also keep 2,195,456 bytes each and [block 1](https://github.com/ggml-org/llama.cpp/blob/b13171/conversion/qwen4exp.py#L135-L144) has [294,912 extra bytes](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-hparams.cpp#L283-L289) of convolution history.

## Reproduce a split

Use Qwen3.5 9B with `N = 32`, `g = 16` and 4,096 tokens. Blocks 17–31 include four KV blocks and 11 linear blocks. Each side holds `4 × 4,096 × 4,096` bytes of KV, or 64 MiB. Add 23.03 MiB of recurrent state on the GPU and 27.22 MiB on the CPU.

For a loader comparison, sum [KV](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-kv-cache.cpp#L276-L290) and [RS](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-memory-recurrent.cpp#L151-L155) buffer lines separately per device in one context. A device may report multiple KV buffers. The figures exclude weights, workspace and other programs. Conversion settings can change block counts, including [optional prediction layers](https://github.com/ggml-org/llama.cpp/blob/b13171/conversion/qwen.py#L334-L340). Check the GGUF before applying these counts to another conversion. Peak use remains unknown.

## Check the estimate on a real card

At 03:55–04:03 UTC on 16 December, I used four verified GGUFs on an RTX 3060 in Ubuntu under WSL2. One server ran at a time, offline, on loopback with an ephemeral key. I checked the runtime tree and model digests, asked for each split explicitly and stopped the server after initialization. I sent no prompt. The [loader readings](cache-loads.json) include the hashes and times. The [integration check](../../native/tests/placement_boundaries.rs) compares each reported side with the current planner to within half the loader’s last decimal place.

| File | GPU steps | Context | KV in RAM, MiB | KV on GPU, MiB | Recurrent state in RAM / GPU, MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Qwen3.5 9B Q4_K_M | 1 | 32,768 | 1,024 | — | 50.25 / — |
| Same file | 2 | 32,768 | 896 | 128 | 50.25 / — |
| Same file | 16 | 32,768 | 512 | 512 | 27.22 / 23.03 |
| Same file | 33 | 32,768 | — | 1,024 | — / 50.25 |
| Gemma 4 E4B | 19 | 4,096 | 104 | — | — / — |
| Same file | 20 | 4,096 | 88 | 16 | — / — |
| Same file | 21 | 32,768 | 422 | 130 | — / — |
| Qwen3.5 2B | 12 | 4,096 | 24 | 24 | 10.70 / 8.56 |
| Qwen2.5 Coder 7B | 16 | 4,096 | 104 | 120 | — / — |

A dash means there was no row for that side. For Qwen3.5 2B the state rows add up to 19.26 MiB while the loader’s total says 19.27. It rounded three numbers independently. Gemma’s 104 MiB included 40 MiB for 20 windows. Its last 18 blocks borrowed storage. For these settings, switching from 19 to 20 moved one full-length cache. At 21, one window also moved. On a path that pads the values, allow another 20 MiB across the 20 windows.

The local measurements cover these 16 loads with one build on one GPU. The Qwen4 calculation remains a source estimate. Different attention implementations, extra slots, padding or a different converter can change the numbers. The replay stores rounded loader values separately from whole-system readings. A saved result never inherits a buffer size from this study.

## Go from the quote to a recording

At 04:13 UTC a [separate Quick chat test](cache-trial.json) ran offline in an isolated Ubuntu profile with the same RTX 3060. This check used the development CLI at `238bb00` and the downloaded b13171 server. The file was on the mounted Windows volume. Verification alone reads several GiB. The full run took 153.93 seconds in this debug build. The machine recording starts after verification. It spans 39.74 seconds, including 29.84 seconds before the prompt. Avoid using this timing to predict a packaged install.

With the verified Qwen3.5 9B Q4_K_M file and matching engine already installed, run `gauge recommend --model q35-9 --layers 16 --context 4096`. Inspect `setup.contextMemory` in bytes. If the three transfer and staging fields are zero, `gauge test --model q35-9 --layers 16 --context 4096` can run offline. Use the returned ID with `gauge replay ID`. New transfers require the exact quote. A different GPU or a busy computer can change what fits.

The saved recording matched the CLI’s test output. It had 64 MiB of KV on each device and 27.22 MiB of recurrent state on the host versus 23.03 MiB on the card. The loader confirmed 16 of 33 layers. It reported 2,703.38 MiB of model buffers on the host and 2,703.53 on the GPU. The 128-token writing trial reached 13.55 tokens/s. The model answered the follow-up and returned the correct JSON, but chose the third word instead of the fourth. It earned **Cooked**. The worker exited and its lock was available again.

I opened a copy of that profile in the installed Ubuntu desktop from `66a68b7`. The isolated desktop had no network or access to the GPU. In **Test history → Qwen3.5 9B → Replay test**, I moved to 30.71 seconds and opened **What was measured**. The recording still showed the original GPU, six tokens and all six buffer readings. After exit, the database still held one test, the server was absent and the lock was free.

![The installed app replaying the saved 9B test. The table separates model, KV and recurrent memory.](cache-replay.png)
