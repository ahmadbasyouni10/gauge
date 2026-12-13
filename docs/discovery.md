# From model files to a shortlist

Start in [Model finder](http://127.0.0.1:4317/#models). The six starter choices work from bundled assumptions. **Inspect more models** can check another publisher or a GGUF already on disk.

## A five-minute experiment

1. Set the workload to Coding and the context to 16,384. Use the available memory in the desktop state you intend to keep. Reserve space for applications you might reopen.
2. Search for `unsloth/Qwen3.5-9B-GGUF` or choose a local GGUF. For a split model, select all numbered files together. Select Q4_K_M and expand its row. Find its file size, estimated cache, placement and sources.
3. Change context to 32,768. The file size stays fixed. The FP16 attention cache for this example doubles from 512 MiB to 1 GiB. If the recommendation switches from GPU to hybrid, you crossed the chosen GPU budget.
4. Check another repository alongside the first. **Export filtered JSON** records the visible selection across all pages. A short list should cover different tradeoffs, for example a small fully resident model and a larger hybrid. Check the publisher's instructions and license before obtaining any model.
5. Run the same coding task and tests. Record failures, tool calls, input and output tokens, and wall time. A size estimate alone cannot tell you which model will finish the job.

## What the badges mean

| Badge | Interpretation | Verify next |
| --- | --- | --- |
| GPU | The estimate fits within dedicated VRAM after reserves. | Measure actual allocation and room for other apps. |
| Hybrid | The estimate fits only when combining host memory and a dedicated GPU. | Try partial offload. Whole layers, expert placement and transfers matter. |
| CPU | RAM alone covers this estimate. | Measure decode speed before committing to the model. |
| Unified | One shared pool covers the estimate. | Confirm device allocation limits and memory pressure. |
| Review | Some assumptions are unverified, such as an unusual cache, access restrictions or missing metadata. | Inspect the card, check the engine and try local headers. |
| Excluded | A hard bound failed or the file group is incomplete. | Read the reason. A fully resident estimate can exceed the budget even when disk-backed paging works. |

**Memory layout and assumptions** overrides the available host RAM and reserve for inspected variants. Set Unified on shared-memory systems to avoid counting the same bytes twice. CPU mode also ignores VRAM. These settings do not change the six starter choices. Use a single dedicated GPU budget. Adding unrelated devices together can hide placement constraints.

## Work through the math

For one sequence, half-precision keys and values each take two bytes per scalar. The model's key and value head widths may differ. Full attention retains the entire sequence. The [Transformers cache guide](https://huggingface.co/docs/transformers/kv_cache) describes how sliding layers saturate at their window size.

```text
stored positions = full layers × context
                 + windowed layers × min(context, window)
KV bytes = 2 × KV heads × (key width + value width) × stored positions
resident estimate = file bytes + KV bytes + 1 GiB allowance
```

The [Qwen3.5 9B config](https://huggingface.co/Qwen/Qwen3.5-9B/blob/c202236235762e1c871ad0ccb60c8ee5ba337b9a/config.json) has eight full-attention layers across 32 blocks. With four KV heads and 256-wide keys and values the calculation is `2 × 4 × (256 + 256) × 8 × 16,384 = 536,870,912` bytes. Add [5,680,522,464 bytes of weights](https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/blob/3885219b6810b007914f3a7950a8d1b469d598a5/Qwen3.5-9B-Q4_K_M.gguf) and the allowance to get about 6.79 GiB. Download limits use decimal GB. RAM and VRAM use binary GiB.

The allowance is a planning assumption. It does not measure recurrent state, device staging, graph buffers, fragmentation or concurrent slots. Engines can reserve more cache than the logical window or use a different precision. Binary search finds the largest estimated context within the smaller of the published limits and the selected memory budget. Treat it as a trial boundary. Check a shorter context first.

Mixture-of-experts routing reduces the experts used for a token. The [Qwen3 Coder config](https://huggingface.co/Qwen/Qwen3-Coder-30B-A3B-Instruct/blob/b2cff646eb4bb1d68355c01b18ae02e7cf42d120/config.json) routes to eight of 128 experts. The download still needs all weight files. Architecture-specific caches and separate tables can require a different memory model. For example, [DASLab's Qwen4 release](https://huggingface.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF/tree/5ad37d0645bfce69cab202c1077fad1243e25bed) lists n-gram tables separately. The browser refuses to guess which table fills a missing shard. Use the [verified launcher](../qwen4/README.md) for that package, then inspect the two assembled local shards. Its specialized cache remains under Review.

## Provenance and trust

- A keyword search sends the query and public GGUF filters to the [Hugging Face Hub API](https://huggingface.co/docs/hub/api). It lists up to 15 repositories by downloads. An exact `owner/model` name bypasses keyword search.
- The [Hub metadata interface](https://huggingface.co/docs/huggingface_hub/package_reference/hf_api#huggingface_hub.HfApi.model_info) provides file sizes and optional LFS hashes on request. Gauge uses one repository snapshot per inspection. If there is a unique tagged base model, it can also request its public `config.json`. The base config must have an exposed revision and matching architecture. Its revision can differ from the original conversion. A mixed repository can contain exceptions. Prefer checking actual headers.
- Metadata requests omit credentials and referrals, reject redirects and time out after 15 seconds. Responses have a 4 MiB limit, or 512 KiB for configuration. No weights are fetched by the inspector. Access-controlled models may require a separate agreement.
- [GGUF naming conventions](https://github.com/ggml-org/ggml/blob/master/docs/gguf.md#naming-convention) guide conservative grouping by path, stem and shard count. Names are hints. Suspected projectors, adapters, tokenizer files, draft models and side tables are excluded. A custom layout might be missed. The browser never runs model repository code.
- Local inspection reads at most the first 16 MiB per file through browser file APIs. It accepts up to 32 files per selection and 12 comparison sources. Select little-endian GGUF v2 or v3. Headers with nested arrays, excessive lengths, inconsistent shards or unavailable metadata may be rejected. A header scan cannot verify every tensor or a whole-file digest. A local filename alone cannot prove a remote download is already installed.
- The optional JSON export includes selected file names, public links, published hashes when present and memory settings. Review it before sharing. Selection state lasts for the current view.

## Why start with this file?

Hard limits come first. Balanced ordering favors a single memory pool, workload keywords, local availability and a common Q4_K_M baseline among comparable variants. Small footprint instead sorts by estimated size first. Task suitability moves workload keywords ahead of placement. Names and tags can mislead. A keyword match cannot establish agent reliability, license suitability or backend support. The planner makes no claim about absolute coding quality.

For broader tooling, [llmfit](https://github.com/AlexsJones/llmfit) inventories hardware and ranks models. [llama-parameter-scout](https://github.com/LStoneyy/llama-parameter-scout) explores llama.cpp settings for a chosen model. Gauge connects a file-level shortlist to [controlled task checks](../lab/README.md) and paired cache measurements.

## Reproduce or extend

Read [the GGUF reader](../web/gguf-header.mjs), [planning logic](../web/planner.mjs) and [browser controls](../web/discovery.mjs) in that order. Use the test fixtures before adding a layout. Include a verified key/value width, context limit, layer pattern and a case where missing fields force Review.

```sh
node --test test/planner.test.mjs test/discovery.test.mjs test/gguf-header.test.mjs
```

These tests use synthetic headers and mocked Hub responses. Manual browser checks on Windows used Edge at desktop and phone widths with three local files, public model inspection and CPU or unified memory overrides. Other operating systems and actual shared-memory devices still need hardware validation.
