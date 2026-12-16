# What the publisher changed

Gauge starts with the files it knows how to run. That gives a first answer with no network, account or activity from other people. **Explore → New → Find on Hugging Face** can reach beyond this list. Select **Show new listings** for recent public repositories. A new upload can contain an older model. **Trending models** uses Hugging Face’s order. The separate Hot comparison in Explore needs two actual readings a week apart.

The finder reads public [Hub metadata](https://huggingface.co/docs/hub/en/api), at most 1 MiB per request. It asks for up to 48 listings and keeps only usable results. Either feed can refresh on open, at most once a day automatically, after you opt in to that list. A manual check can run sooner. Only submitting the search sends your text. Neither search text nor its results enter the saved lists.

## Run it twice

```sh
gauge discover --recent --online
gauge discover --recent
gauge discover --online
gauge discover
```

Try the second call without a network. Compare `checkedAt`, the time of the last successful check, with `created` and `updated`, which come from the publisher. The two lists have separate dates. A failed check leaves the existing data in place.

On 16 December 2026 the installed Ubuntu app ran with a new profile inside WSL. At 05:04 UTC the Hub returned 32 usable recent and 42 trending listings. A copy of the profile was reopened with no network devices or GPU access. Refresh failed on both lists. The app still showed 32 and 42 entries with their original check times. The command-line reader confirmed the original dates and both Qwen4 revisions. No weights, conversation or test rows appeared.

At 05:21 UTC a separate CLI profile saw 32 recent and 41 trending entries. The newest repository was created at 05:16:40 UTC. That listing did not exist at the earlier check. A fresh install at 05:24 UTC showed it first, with 31 recent entries and 41 trending. The counts reflect the response, filtering and time of each check.

![New Hugging Face repositories ordered by creation time in the installed Ubuntu app](hub-created.png)

## One model, two files, four dates

```sh
gauge discover --files ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF --online
gauge discover --files ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF --revision 5ad37d0645bfce69cab202c1077fad1243e25bed --online
```

The [reviewed revision](https://huggingface.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF/tree/5ad37d0645bfce69cab202c1077fad1243e25bed) has four file sets with gaps in the numbering. The [publisher revision seen later](https://huggingface.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF/tree/6a7eea27f3085e7e74834fc20e4267ef8665f4db) has eight. For IQ3_XXS the project knows both paths. Both listings confirmed the same lengths and SHA-256 fingerprints.

| Part at the publisher | Bytes | SHA-256 |
| --- | ---: | --- |
| `Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS-00001-of-00002.gguf` | 15,537,914,144 | `6c9edd5ee7913f23bb57160408b0f9c7acf9d92354b84dcaba7bdbc0a0e5b033` |
| `ngram/Qwen4-35B-A3B-ngram-Q8_0.gguf` | 21,760,487,616 | `537fac733dd303202d4d13e517fd27eb0726b4e6452a45ae6540fa5db067ba0e` |

The second part is a [lookup table](https://huggingface.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF/blob/6a7eea27f3085e7e74834fc20e4267ef8665f4db/README.md). Quoting only the numbered file would miss over half the bytes. The pair adds up to 37,298,401,760 bytes. In the installed app it appeared once, at 34.7 GiB. The other sets remained unconfirmed. Gauge keeps the original release date, repository creation time, last modification and successful check separate.

[See the publisher’s eight sets](hub-split.png) and the [actual memory check on Home](hub-too-large.png). This processor-only environment needed a 37.3 GiB budget including a reserve. Only 15.2 GiB was visible to this system. It could not start the test. The graphics card in the Windows host was deliberately unavailable.

The opposite error is counting an optional tool as a model. The [DeepSeek publisher](https://huggingface.co/unsloth/DeepSeek-V4.1-Flash-1214-GGUF/blob/d84dcdef7b153330554f89c54070152486b12b8f/dspark/README.md) identifies two DSpark draft modules. Gauge excluded both from the listing on 16 December. Of the five complete sets it could identify, the smallest was UD-IQ1_S with five parts and 232,979,612,925 bytes.

### A change during the test

On 16 December 2026 at 10:06 UTC, a dry run flagged a [new revision of the Qwen4 files](https://huggingface.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF/tree/38e9fe264223145a2c0b52e77d569da0a1161e9f), published at 10:00:54 UTC. The repository had grown from 19 paths at the reviewed revision to 28. Four new first parts, four allocation notes and a chart accounted for the difference. The two IQ3_XXS paths still had the exact lengths and hashes above.

At 10:10 UTC the [installed build](https://github.com/ahmadbasyouni10/gauge/tree/4fc3ab6f22292e137cc620734c34a8907bd1fc20) ran both commands above in a new profile under Ubuntu in WSL2. The reviewed listing had four unmatched sets and the new one had eight. Both mapped IQ3_XXS to `q4-35`. A separate process saw the new listing without going online. No download of model weights or new test result.

I restarted with a copy of that database and only loopback networking. A fresh online check reported a connection error. Without `--online`, the JSON still matched the live response byte for byte, including its original check time. The SHA-256 of both responses was `caefb3a593a1c49babf4f673c10c30bd64ea4bcea6a8e7e9f2560f45e2c5d157`. Neither a new upload nor a lost connection turned the eight other sets into supported files.

## Can the full list survive offline?

The [earlier run](publishers.md) could make estimates for 119 of 243 file sets across 13 reviewed revisions. At 05:21 UTC the same revisions yielded 130. Seven additional choices came from verifying two names for the same Qwen2.5 file. A dot before the precision or lowercase letters accounted for four more across Granite, Phi and Qwen Coder. Gauge keeps the path exactly as the publisher wrote it.

| Result on the 13 reviews | Sets |
| --- | ---: |
| Already in the reviewed list | 19 |
| Another precision eligible for a separate estimate | 111 |
| Listed without a runnable layout | 113 |

With 17 file lookups saved, a new process ran without the network or a visible GPU. It reread both feeds, two GitHub results, DeepSeek and the 13 reviews. It asked `gauge recommend --model ID --layers 0` about each of the 130 eligible IDs and compared the precision, ordered paths, names, lengths and digests with the earlier online report. All matched. The processor check used a 4,096-token context and 15.2 GiB of visible system memory. 116 estimates fit the budget, 14 were blocked by memory. None downloaded weights or measured a reply. The memory result depends on that environment.

An earlier attempt at 17 lookups evicted the first review. The cache now has room for 32 reviewed revisions, 16 ordinary repository listings and 64 GitHub release records within a shared 2 MiB limit with Trending. Large responses can displace older ones sooner. The oldest unpinned file lists go first. New listings have a separate row. A verified personal file keeps its evidence separately. A profile that already lost a listing needs one successful check to save it again. The repeat on that profile also returned all 130 quotes.

[Try the live contract check](publishers.md#repeat-the-check) or follow the [desktop trace](../../Inside-Will-It-Cook.html#explore/6).

## Which release?

```sh
gauge discover --release qwen-code --online
gauge discover --release qwen-code
```

The [Qwen Code repository](https://github.com/QwenLM/qwen-code/releases) publishes the command-line tool, a desktop app and a software development kit. GitHub’s latest tag pointed to the TypeScript kit during this check. Gauge examines up to 12 recent releases, verifies their project and dates, skips draft and preview versions and selects the latest published stable command-line tag. A page with no match leaves the last good CLI result in place.

The native reader and [scheduled collector](../../tools/catalog/signals.mjs) both selected [v0.30.3](https://github.com/QwenLM/qwen-code/releases/tag/v0.30.3), published 15 December 2026 at 19:20:46 UTC. This checks what shipped. It cannot install or update a client.
