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

For [Qwen4 35B IQ3_XXS](https://huggingface.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF/tree/5ad37d0645bfce69cab202c1077fad1243e25bed), the comparison target supplied on 15 December 2026 for the second shard is 192 bytes before the data and 21,760,487,424 payload bytes. Together they match the 21,760,487,616 bytes pinned in the catalog.

Run `node --test test/layout.test.mjs` for the [offline fixtures](../../test/layout.test.mjs). The split fixture uses a 192-byte second header and a 96-byte payload. It verifies the CLI result and rejects a change to the final byte. Real weights require a separate run.
