# File bytes by layer

Run `node tools/catalog/layout.mjs MODEL_ID FOLDER` with Node 24 and an existing local copy of every part. Use the ID and exact loader filenames in [the bundled catalog](../../native/data/models.json). For example, `node tools/catalog/layout.mjs q4-35 .` checks both shards in the current folder. The second file has a different name at its source.

The [extractor](../../tools/catalog/layout.mjs) reads each file once, checks its size and hashes every byte with SHA-256. It keeps up to 32 MiB from the front of each file for the little-endian GGUF v2 or v3 directory. Run it outside a timed study. It makes no network requests and writes one compact JSON record to stdout only after all checks pass. A failure leaves stdout empty and returns a nonzero exit code.

## Reading the record

`identity` joins the verified hashes in loader order with a dot. Each shard contributes its own aligned directory size to `header`. Sort tensor offsets within that shard. Charge each tensor the bytes up to the next offset, including padding. The last span ends at the end of that file.

| Field | Tensor spans in bytes |
| --- | --- |
| `host` | `token_embd.weight` |
| `mapped` | `per_layer_token_embd.weight`, zero when absent |
| `output` | `output.weight`, `output_norm.weight` and `output_hc_*` |
| `blocks[N]` | Every `blk.N.*` tensor, including experts and any `ple_x` tensors in that block |

The sum of all spans and headers must equal the catalog byte total. Unknown tensor groups, duplicate names, missing blocks and out-of-range indices stop extraction. Files without a separate `output.weight` are unsupported. A tied embedding can need an additional device buffer for the output, which this format cannot represent.

These numbers describe file storage. Actual resident memory depends on mapping, placement and the runtime. Verify the planner against measured buffer sizes separately.

## Reproduction check

On 15 December 2026 UTC, full reads of 13 local file sets produced [four reviewed records](../../native/data/layouts.json). The other nine had tied weights or tensor groups the extractor could not place. Their estimates use the proportional fallback. The Qwen4 second shard contained a 192-byte header and 21,760,487,424 bytes in one tensor. [The publisher](https://huggingface.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF) explains how the loader maps this table.

The [earlier Windows recording](../../desktop/spec/recorded-splits.json) is a separate check. With 33 of 33 layers on the RTX 3060, Qwen3.5 9B Q4_K_M reported **4,861.28 MiB** of GPU model buffers. Counting the entire file would predict 5,417.37 MiB. Summing this file’s output and 32 blocks gives 4,861.2832 MiB. Another 545.625 MiB stayed on the host. Neither figure includes the context cache, other GPU programs or all allocations inside the driver. One match at full placement does not calibrate another model, split, backend or runtime.

Run `node --test test/layout.test.mjs` for the [offline checks](../../test/layout.test.mjs). The synthetic split uses a 192-byte second header and a 96-byte payload. It verifies the CLI result and rejects a change to the final byte.

## One slider step on Vulkan

On 16 December 2026 UTC the [boundary test](../../native/tests/placement_boundaries.rs) used a simulated dedicated Vulkan adapter. The same [9B file](../../native/data/layouts.json) has 32 blocks and an output layer. Dividing its bytes into 33 shares prices the first step at 164.16 MiB. The output alone occupies **795.72 MiB** in that file.

The [pinned loader](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-model.cpp#L1949-L1974) assigns the output first and adds blocks from the end. The [input tensors](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-arch.cpp#L987) and [per-layer input table](https://github.com/ggml-org/llama.cpp/blob/b13171/src/llama-arch.cpp#L1233) use the host side. Gauge now uses those same reviewed spans for dedicated Vulkan and CUDA estimates. It counts the full file for Windows loading. Shared memory uses one pool.

At 834,371,584 bytes plus the two 768 MiB allowances, the test admitted one GPU step. A one-byte shortage kept Auto on the processor and blocked the manual choice. For the reviewed Qwen4 file, the planner still budgets the whole 21,760,487,424-byte lookup table on the host and leaves room for the prediction block even if the runtime skips it. These are planning checks. They cannot establish physical Vulkan allocations or how quickly a card runs the model.
