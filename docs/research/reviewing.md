# From a public file to a choice on Home

A model can reach Explore the day its publisher adds it, even with zero Gauge installations online. Search **Find on Hugging Face** for the repository. Check the model card and open a file. For familiar layouts, Gauge can verify a different precision at the same revision. For a new layout it can sometimes estimate processor memory. A new automatic choice needs an independent review.

## What a review changes

On 16 December 2026 the two [Qwen3 repositories](model-sources.md#who-released-what) had been public for over a year. Both advertised one Q8_0 file. The official [release](https://qwenlm.github.io/blog/qwen3/) was 29 April 2025. The conversions were last changed on 9 May 2025. A review in December can add them to the index without changing either date.

At 07:50 UTC we added the two exact file identities below. The 07:52 [collector check](freshness.md) verified 22 file pins for 21 choices and reached 118 source pages. It did not run a model. None of these checks measures speed, answer quality, peak memory or the compatibility of a particular driver.

| Review | Qwen3 0.6B | Qwen3 1.7B |
| --- | ---: | ---: |
| Original configuration | [c1899de2](https://huggingface.co/Qwen/Qwen3-0.6B/blob/c1899de289a04d12100db370d81485cdf75e47ca/config.json) | [70d244cc](https://huggingface.co/Qwen/Qwen3-1.7B/blob/70d244cc86ccca08cf5af4e1e306ecf908b1ad5e/config.json) |
| GGUF repository | [23749fef](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/tree/23749fefcc72300e3a2ad315e1317431b06b590a) | [90862c4b](https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/tree/90862c4b9d2787eaed51d12237eafdfe7c5f6077) |
| Published total with a second vocabulary table | 751,632,384 | 2,031,739,904 |
| Parameters stored in the file | 596,049,920 | 1,720,574,976 |
| Bytes in the complete file | 639,446,688 | 1,834,426,016 |
| Estimated processor bytes at 4,096 tokens, before the reserve | 1,646,079,648 | 2,841,058,976 |

### How to check the file without loading weights

1. Run the public metadata check. Omit `--online --memory` to read an earlier answer locally. Inspect `data.value` for the exact repository, revision, original, ordered parts, file size and SHA-256. Compare the result with the [current review](../../native/data/models.json). A missing part, an adapter, conflicting names and a different original are reasons to stop.

```sh
gauge discover --files Qwen/Qwen3-0.6B-GGUF --online --memory
gauge discover --files Qwen/Qwen3-1.7B-GGUF --online --memory
```

2. Read the original settings at the commit in `settingsLink`. Check the [loader for this architecture](https://github.com/ggml-org/llama.cpp/blob/b13171/src/models/qwen3.cpp#L7-L25). Both files use 28 layers, 16 query heads, 8 KV heads and 128 values per head. At 16 bits, keys and values need 28 × 8 × 128 × 2 × 2 = **114,688 bytes per position**. That is 448 MiB at 4,096 positions and 3.5 GiB at 32,768. Gauge adds the file bytes and 512 MiB for the engine to its processor estimate. The configuration permits 40,960 positions. Qwen advertises a 32,768-token context.
3. Check the directory in the actual conversion. For **these two specific files**, we requested `Range: bytes=0-5951135` at the pinned HTTPS resolve URLs, with identity encoding. We verified the linked SHA-256 against Hub metadata, accepted only HTTP 206 with matching range and total size, then read exactly 5,951,136 bytes per file. Other files can have different directory sizes. Do not assume this offset elsewhere.

| File | SHA-256 of the directory prefix only |
| --- | --- |
| 0.6B | `1f8a364a8f904368255bacc24fd2e2add508fb62f1efdedc56fa79e344065cbc` |
| 1.7B | `5d46ffdb396c6713119fda2a9c8f1b218367b2582de54ac1bb43a6bc1295458f` |

4. Read the little-endian GGUF v3 directory. We found 28 metadata entries and 310 tensors per file. Each directory contained 197 Q8_0 matrices at 34 bytes per 32 values, 113 float32 vectors, and a 4,100-byte chat template with an `enable_thinking` switch. We did not execute the template. The offset of each tensor agreed with the preceding tensor’s size after 32-byte alignment. Summing the lengths reached the exact published file size. Both files omit `output.weight` and contain `token_embd.weight`. The [shared-table calculation](memory.md#one-table-two-counts) explains both parameter counts. The projected GPU split stays approximate because the loader may need a second buffer.
5. Treat the prefix and full-file hashes separately. This inspection ended **before the first tensor**. At launch Gauge verifies the entire file against the publisher’s full SHA-256. Check support for the requested context, cache precision, chat template and tool format on the target engine before making claims about them. Qwen’s [non-thinking results](https://arxiv.org/html/2505.09388v1#S4.T20) describe the originals. Only a local test earns a verdict for the exact conversion.

## Prepare and review a change

### Start with a pinned public file

The discovery issue links to the revision the collector actually saw. A candidate stays at that revision until review. Older entries can say **Revision not recorded**. Never use a newly fetched branch tip as evidence about the earlier file.

From a source checkout, use the [review example](../../native/examples/review.rs). The example never writes an index, opens a profile or requests weights. The `--online` flag allows one pinned listing and up to two checks of the original. Gauge checks the requested commit before going to the original. The second commit identifies the original settings checked today. A publisher can have used different settings when making the conversion.

```sh
cargo run --quiet --locked --manifest-path native/Cargo.toml --example review -- \
  --online bartowski/Qwen2.5-1.5B-Instruct-GGUF 9eadc66189c7641e1ddd226b8267a9119b2ce2d4 Q4_K_M
```

The output is a worksheet. `listing` holds the selected precision, full paths, byte counts, hashes and the publisher’s claims. `settings` holds the calculated layer count, context limit and bytes per KV position. `startedAt` dates the check in milliseconds since the Unix epoch. It deliberately lacks a launch ID, human review, speed and correctness. The calculation is limited to single-file dense layouts whose parameter counts can be checked independently. If this fails, inspect the metadata manually before going further.

On 16 December 2026 at 08:17 UTC I checked both Qwen files above and two other repositories with the example. The Qwen files agreed on every source path, byte count, SHA-256, architecture, original, layer count and cache size with the review. For the [bartowski conversion](https://huggingface.co/bartowski/Qwen2.5-1.5B-Instruct-GGUF/tree/9eadc66189c7641e1ddd226b8267a9119b2ce2d4), the Q4_K_M file was 986,048,768 bytes with 28,672 F16 cache bytes per token. For [Unsloth’s Qwen3 0.6B](https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/tree/50968a4468ef4233ed78cd7c3de230dd1d61a56b), the Q8_0 file used 639,447,744 bytes. Its SHA-256 starts with `e150ed54`. Qwen’s starts with `9465e63a`. The original settings were the same.

### Retire a conflicting candidate

Open the original revision in the review issue. Check every part of the proposed file against the other complete sets at that commit. [Shared middle parts](freshness.md#what-the-workflow-observes) with different endings can make a numbered set ambiguous. Leave a conflicting set out of the index. If another set is independent, review it separately.

An extra SHA marked **files not checked** came from the Hub search page. It does not prove an upload is newer or that the conflict was fixed. Inspect that revision independently before proposing it. Keep the original SHA and the reason for rejecting it in a review comment if you need a record. The workflow rewrites the issue body. Once every item in the issue has been reviewed, close it to retire the pending pins together. Acknowledged repositories stay in the recent history, so do not wait for the bot to rediscover a corrected upload. Closing an issue cannot withdraw a file already in the reviewed index.

### Propose the change

- In [models.json](../../native/data/models.json) give each new file set a permanent ID. Keep every source path, loader name, size and SHA-256 in order. Use the full GGUF commit. Record the publisher’s timestamp separately from the UTC review time. Avoid repurposing an ID or loader name, even if the old file has disappeared.
- In [families.json](../../native/data/families.json) keep one entry per original. Record release evidence, the original license, terms, a useful limitation and source links. Check the license on both repositories, including any notices, before distributing a copy. Link scores in context. Update the [release table](model-sources.md). Give both changed data files a forward review date.
- Rebuild the placement fixture and offline guide from the root. Run the [catalog checks](../../native/src/index/refresh_tests.rs) with an empty profile and with a previous review. Test one saved public listing before adding it, after adding it and after withdrawing the review. Validate the source links online once. A dry run uses public API requests.

```sh
GAUGE_UPDATE_PLACEMENTS=1 cargo test --manifest-path native/Cargo.toml --test catalog_placements
cargo test --workspace --locked --manifest-path native/Cargo.toml
node --test test/families.test.mjs test/signals.test.mjs
node tools/catalog/refresh.mjs --dry
node docs/guide/build.mjs
node docs/guide/build.mjs --check
```

- Review the diff and let all three platform checks finish. A compatible installed reader follows one main commit for the reviewed files. New architectures, engine releases and additional supported settings may require executable changes. A data refresh cannot install code. On the earlier build open **Explore → index date → Check for updates**, or run `gauge explore --refresh` and then `gauge explore` offline. A matching public listing keeps its original date. Check that Home asks before any transfer.
- To retire a choice, remove its entry and any unused family in a newer review. Simply reverting the dates would make the client reject the update. A profile that saw the review remembers its file digests. It can keep showing a public listing without offering the retired file as a personal precision. [Reopening a saved profile](../../native/src/index/publisher/tests/precision.rs) checks both a verified choice and a previously untested one. An exact re-review can restore the original ID. A fresh install has no record of earlier removals. For a problem with a conversion, remove every affected anchor and test existing personal copies. An offline computer cannot learn of a withdrawal until it reconnects. Preserve local files and historical results.

## Restart with a newer bundled index

I installed the Ubuntu package at `37cec17` in an isolated WSL filesystem and launched it in a software-rendered display. A fresh profile showed its recommendation in 801 ms. I then copied a test profile from the earlier `51ccc48` installation and disconnected networking. The original 19 reviews and one personal file became 21 reviews and one personal file. The two saved listings kept their times, 07:51:33.144 and 07:51:33.348 UTC on 16 December 2026. Both acquired an indexed choice. Each processor quote returned the exact bytes above, no engine download and no earlier result.

The single [Qwen3.5 0.8B Q4_K_S](publishers.md) already on disk kept its full SHA-256. Its Quick test, the failed answers and the link to run the same file again survived. The index said it came with the app and had no network check date. A package update alone cannot claim to have checked GitHub.

## Same app, new choices

On 16 December 2026 I kept the Ubuntu package at `51ccc48` installed in a private WSL2 environment. The only change came from the public index. [The original selection](https://github.com/ahmadbasyouni10/gauge/tree/52a70077f6001d23d01978cbd37b6d474ba16eea/native/data) had 19 reviewed file sets. Both Qwen listings were already saved from Hugging Face at 07:51 UTC. They were visible, with no action to test them.

| Check | What the installation showed |
| --- | --- |
| 08:36 UTC · CLI | `gauge explore --refresh` accepted [the newer review](https://github.com/ahmadbasyouni10/gauge/tree/1e98c193ad9ebf3e99297b7e0e39b12e9b80a8af/native/data). A second `gauge explore` showed 21 reviews. Both listings now pointed at exact file IDs. Each original listing and its timestamp were unchanged. |
| 08:37 UTC · desktop | From a separate copy of the original profile, [19 reviews](index-before.png) became [21](index-after.png) after **Explore → Index → Check for updates**. The personal file stayed separate. A [live check with Qwen](index-publisher.png) matched the 1.7B fingerprint and [Home](index-quote.png) quoted 1.7 GiB to download and 2.6 GiB of memory. |
| 08:38 UTC · receipt | I repeated the update in `32c7cbc`, which has the newer interface and the earlier 19 reviews. The window [named both additions](index-changes.png). I opened [0.6B](index-detail.png), went back, pressed Enter on the same row and [checked Home](index-small.png). The estimate was 0.60 GiB to download and 1.5 GiB of memory. |
| 08:39 UTC · disconnected restart | I restarted that installation with the 08:38 data and only a loopback interface. [GitHub was unavailable](index-retained.png). The index still had 21 choices and the same last successful time. [Hugging Face was also unavailable](index-disconnected.png). The saved 07:51 listing still matched the 08:38 review. |

The two Windows-hosted WSL environments above used the CPU and software rendering. Memory figures describe those environments. Both Q8_0 files remained absent, without a speed or answer grade. The existing 508,104,960-byte Qwen3.5 0.8B file kept SHA-256 `5f7ccfa6e9df0d9ebbaff9ee095b18202bec1e0ac313ca688d2c57c9c80a6bc9`. The stored result was identical before and after the CLI refresh, including the 72.3 tokens/s sample, one of three checks passed and the link to the same file. No inference ran during these checks.

The desktop SHA-256 was `008dd121ef5d025fe660ea189a73fd42206df864c0f9eaec7f48af3fb533b355` for the earlier interface and `938013a198e9c428a16ce0ac5bc1dd6db8826c105b7ea99a0fc3b91642305ae5` for the receipt. Both used the CLI with SHA-256 `25efe0c8797029bac894417c7582a40f91c1d3542cc949b35aff554d73b551e8`. Within each comparison the package was mounted read-only.
