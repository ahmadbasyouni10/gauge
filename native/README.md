# Gauge CLI

The native CLI shares [Gauge’s](../README.md) desktop model catalog, verified llama.cpp runtime, local profile and test history. Start with `gauge recommend`. A normal chat test needs no Node installation or separate server. Coding comparisons and suggestions use [optional isolated clients](../coding/INSTALL.md).

Use the executable for your host OS. The [Windows package](../packaging/windows/README.md) can include `gauge.exe` beside `gauge-desktop.exe`. The [Linux package](../packaging/linux/package.sh) installs `gauge` and `gauge-desktop`. On macOS the [app bundle](../packaging/macos/package.sh) places both in `Contents/MacOS`. Replace `gauge` below with the executable path if needed. Running a Linux binary under WSL measures the VM. Use the Windows CLI to measure the Windows host.

Commands below start in the repository root when using its examples. Successful commands return JSON on standard output. Use `--output NAME.json` for a new file. Gauge refuses to overwrite an existing file. Progress goes to standard error. Run `gauge --help` or `gauge test --help` for the installed build.

## Choose and test a setup

```sh
gauge recommend
gauge recommend --model q35-9 --level json
```

The default is Quick chat. The second command selects JSON extraction on one [catalog file](data/models.json). Substitute your chosen ID and level throughout. Check `setup.model.id`, `setup.model.quant` and `setup.blocked`. Review the maximum download in `setup.modelBytes` and `setup.runtimeBytes`. A retry may reuse `setup.resumableBytes` on disk. Check `setup.diskNeeded` for additional space.

`measured` counts indexed files with a saved reading for this recommendation. The optional `imported` count tells you how many of those files have only a llama-bench speed sample as evidence. A file appears once even if you measured it repeatedly. An imported speed cannot rank a file or supply an answer grade.

To reproduce a choice from Home, use the same level, context and [preference](../docs/research/placement.md). The CLI defaults to `--priority balanced` without the extra memory reserve. For example, `gauge recommend --level json --priority speed --reserve` leaves more room for other apps. Keep those flags on `gauge test` too. A new preference requires a new transfer quote. `explore` and `xray` also accept `--priority` and `--reserve`. Quality can prefer a file that passed Deep without changing the test you asked to run. Quiet changes the thread count and can require a fresh measurement.

`setup.checkRunId` identifies the decisive answer test. Only when `setup.timing` is present does `setup.last` give the writing speed used for ranking. These can be two different runs. The optional `alternative.checks` and `alternative.writing` point to the other file’s trials when speed broke a tie between two complete passes. Resolve each ID in `history`.

If this setup has no qualifying check for the job, `otherSetupId` can point to a result for the same file with other settings or hardware. That test cannot determine the current verdict, speed or ranking. A newer short test on the other setup cannot clear a failure on questions it skipped.

- To reuse weights, run `gauge link FOLDER`. A reply of `"linked": true` means the folder was saved, even if empty. `matchedSets` counts [complete sets](src/library.rs) recognized by name and size in that folder and its immediate subfolders. Gauge inspects up to 128 directory entries there. If the count is zero, choose the folder containing the parts directly. Include `--model ID` to check only one file set, including a saved Hugging Face choice. Request a fresh recommendation and check the costs. Gauge verifies all hashes before loading.
- If your cache uses hash names for split parts, Gauge tries to give the files temporary numbered names without copying the contents. A separate volume can require a temporary local copy. Review `setup.localCopyBytes` and free disk space. If links fail on the same volume, set `GAUGE_COPY_SPLITS=1` in the environment for both `recommend` and `test` or `xray`. Review the new quote and pass `--accept QUOTE`. Already numbered sets stay in place.
- To set placement, use the same `--model`, `--layers` and `--context` on the recommendation and test. Omit layers for Auto or set `--layers 0` for CPU only. Context defaults to 4,096 tokens. Supported sizes double from 2,048 through 32,768.
- If the example setup is installed, run `gauge test --model q35-9 --level json`. If a download or local copy is needed, review the publisher, costs and settings first. To accept, run `gauge test --model q35-9 --level json --accept QUOTE` with the returned `quote`. Keep the same model, level, context and layer options on both commands. A changed setup requires a fresh quote. Gauge checks the weights and [pinned runtime](acquire/README.md) before launch.

[The worker](src/session.rs) holds the profile lock, verifies files, rechecks memory and load, and starts its own local server. It measures a writing sample of up to 128 generated tokens, runs the requested checks, unloads the model and saves the completed measurement. Ctrl+C requests cancellation. Stop any open chat before another workload.

`recommend`, `test` and `explore` accept the same `--level` choices. Each focused job runs three [answer checks](../docs/research/checks.md), even after two misses. Standard and Deep chat stop at the first point with at least three attempts and two or more misses.

| Option | Desktop test | Checks after the writing sample |
| --- | --- | --- |
| `--level quick` (default) | Quick chat | A follow-up, instructions and JSON extraction |
| `--level standard` | Standard chat | Quick plus a tool request and arithmetic |
| `--level deep` | Deep chat | Standard plus a search for two records |
| `--level json` | JSON extraction | A packing note, open orders and a corrected booking |
| `--level tools` | Tool requests | Request stock, choose a lookup and skip an unnecessary call. No tool runs. |
| `--level math` | Arithmetic | Packs, a discount and a budget |
| `--level recall` | Record lookup | Seal codes, a bin change and a driver assignment |

`gauge test --speed-only` skips answer checks and has no verdict. Omit `--level` for this option. If you need a quote for `--speed-only` or `xray`, omit `--level` on `recommend` too.

Read `decode` in tokens/s, `firstMs` for the first token and `loadMs` for server startup. For answers, read `checkLevel`, `checks`, `checkMs` and the [verdict](../docs/research/verdict.md).

If all answers pass but an earlier failure still matters, `test` can return that run under `previousFailure`. For example, a JSON extraction pass leaves a failed Deep chat test in place. In `recommend`, `setup.checkRunId` identifies the deciding test and `chatFailureId` identifies a separate unresolved chat failure. Look up those IDs in the same response’s `history`.

## Inspect a saved measurement

```sh
gauge history
gauge history --page
gauge history --after CURSOR
gauge replay ID
gauge xray --model q35-9 --output graph.json
```

- `history` lists up to 500 recent completed measurements. Replace `ID` with a measurement ID whose `hasTrace` is true. `replay` returns its [recording](../docs/research/trace.md) without loading weights.
- `history --page` starts at the newest test and reads up to 40 records or 2 MB of summaries per page. `runs` contains the readable tests. `skipped` counts damaged entries on this page. `reviewable` maps test IDs to model IDs that still match every file hash and the same precision. Pass `next` unchanged as `CURSOR` until it is `null`, even if a page has no readable runs. Start again with `--page` to include new tests or imports.
- `gauge compare-apps ID` looks for a [matching local test](../docs/research/apps.md) with different app activity. Both runs need the same settings and `checkLevel`.
- [X-ray](../docs/research/xray-view.md) starts a **new, untimed** run on installed files. It records graph operations while reading a prompt and generating a token. Keep the model, layers and context consistent when comparing graphs. This creates no speed result.
- `gauge import FOLDER` reads supported legacy speed results into the profile. It reports added, skipped and duplicate rows. Unknown or incomplete model identities are skipped. The source files stay untouched. Coding reports have a separate importer.

The profile uses `gauge.sqlite3` under the local Gauge data directory. If you override `GAUGE_HOME`, give the CLI and desktop the same absolute host directory. Treat saved data and exported reports as private until you have reviewed them.

## Explore files and compare other machines

Use [direct publisher checks](../docs/research/publishers.md) even when the index has no recent update. Each `--online` permits one public metadata request. Omit it to read the last successful observation. Search terms and results never persist, so repeat a search with `--online`.

```sh
gauge discover --online
gauge discover --recent --online
gauge discover --recent
gauge discover --search "Qwen3.5 9B" --online
gauge discover --files unsloth/Qwen3.5-0.8B-GGUF --online
gauge discover --files unsloth/Qwen3.5-0.8B-GGUF --revision 6ab461498e2023f6e3c1baea90a8f0fe38ab64d0 --online
gauge discover --release opencode --online
gauge discover --release qwen-code --online
```

`gauge discover` defaults to Hugging Face Trending. `--recent --online` asks Hugging Face for up to 48 GGUF repositories, newest first. Gauge keeps public text models with valid dates and full commit IDs. Each list has its own saved copy and `checkedAt` time in Unix milliseconds. In a recent row, `created` and `updated` are the repository’s creation and last change in UTC. The original model may be older.

Match each row of `data.value.files` with its entry in `choices` by position. A row marked `indexed` or `additional` has an ID for `gauge recommend --model ID`. Only an exact reviewed repository and commit can supply `--revision`. Use `gauge discover --files OWNER/REPO` without that flag to read the separately saved latest listing. Checking a release cannot update an executable.

Use `gauge discover --files bartowski/Qwen2.5-1.5B-Instruct-GGUF --online --memory` to check the original settings as well. This can read another 128 KiB from Hugging Face. See the [example calculation](../docs/research/memory.md) using `data.value.dimensions.contextLimit`, `memory.cacheBytesPerToken` and `memory.workspaceBytes`. The estimate has a separate `memory.checkedAt`. It does not make a listed file runnable.

When present, `settingsLink` points to the `config.json` used for the estimate. The original model and the GGUF conversion have separate commits. For [two Qwen3 sizes](../docs/research/memory.md#one-table-two-counts), `memory.tiedEmbeddingParameters` gives the number of parameters counted twice in the original total. Do not add another copy of those weights to the file size.

`unmatchedSplits` counts sets with gaps in the numbered parts. `unmatchedQuants` gives the distinct precisions among those sets. A missing part can have another name. When the ordered paths, hashes and sizes of a reviewed set still match, it can appear in `files` even after the repository changes. [Qwen4 has a real example](../docs/research/listings.md). Never add the two counts or guess the size of a missing part.

`conflictingSplits` counts split sets that collide on names or file hashes. `excluded` can mark an adapter or a separate component. A named custom license may have `licenseName` alongside `license`. It is display information only. If an older reader saved two replies for one query, Gauge checks both before returning a choice. A later check time alone cannot reverse a withdrawal at the same commit.

Some repositories publish several products. For Qwen Code, `cliWindow` is the maximum number of recent releases considered when selecting a stable command-line version. If the page has none, an older successful check keeps its own date.

`gauge explore --level json` compares files for JSON extraction with Auto placement. In each row, `focused` holds a matching three-question result when available. `answer` holds the separate chat result. `taskRunIds` points to individual chat questions whose latest attempt differs from that result. Look up those IDs in `setup.last` or `taskRuns`. `gauge explore --refresh` checks the index on GitHub without submitting a measurement.

`trends.likes` and `trends.stars` compare matching public repositories for `trends.since` and `trends.through`. If one map is empty, the optional `earlierLikes` or `earlierStars` object under `trends` may have a previous week with its own `since`, `through` and `changes`. Each entry has a `from` and `to` count, including zeroes. Keep the two windows separate. `cache.checkedAt` tells you when the check succeeded locally. The [activity dates](../docs/research/freshness.md) describe when the project observed the counts.

In each entry of `rigs.reports`, read `report.level` before matching `report.checks` to `rigs.checkNames` for chat or `rigs.taskNames[level]` for a focused job. Shared reports never count as local tests.

`gauge rig --preview ID --output report.json` writes the public subset of a recorded local chat or focused test to a new file. Review its contents before any [manual submission](../docs/rigs.md). `gauge rig --check report.json` checks it against the catalog and reports built into this CLI. For review, use a fresh build of main. A duplicate or flagged submission returns a review with the reason even if its structure is valid.

## Compare coding clients

```sh
gauge compare --recipe coding/compare.example.json
gauge studies
gauge studies --id ID
```

The first command previews the work and admission checks without loading models. The [three-file recipe](../coding/compare.example.json) plans 60 attempts. It requires installed weights and runtime. Execution requires Linux or Windows with WSL2, [verified clients and a trusted host adapter](../coding/INSTALL.md). Review every preview problem before adding `--execute`, `--node`, `--adapter` and a fresh `--results` directory. Follow the [comparison commands](../coding/README.md#run-the-reviewed-recipe) for your platform.

Use a coding study ID from `gauge studies` for `--id`. A qualifying native comparison can add `coding` to `gauge recommend` and **Coding** to desktop Home. Check `coding.report.study.id`, `coding.advice.pick` and `coding.blocked`. Pick zero means the first row. Null means no recommendation. `gauge studies --import coding.json` can add [unverified evidence](../docs/research/coding-format.md) for inspection. It cannot create a local receipt, recommend a setup or authorize an edit.

To ask the measured pair for one **ungraded** suggestion, follow [the CLI example](../coding/README.md#request-a-suggestion-from-the-cli). `gauge edit --study ID --node NODE --adapter ADAPTER --example` uses a public JavaScript function. Replace the two tool placeholders with trusted host executable and script paths. For the desktop, [opt in on each launch](../coding/INSTALL.md#4-choose-what-to-run). Gauge never applies the suggestion to a project. [Review the failures](../docs/research/coding-use.md) before relying on the pair.

## Benchmark a GGUF with your own llama.cpp build

These lower-level commands use your chosen files and a trusted [llama.cpp](https://github.com/ggml-org/llama.cpp/releases) build. Here `--model` takes a **file path**. For a conventional split model select shard 00001. Replace `RUNTIME` with a directory containing the host’s `llama-bench` and `MODEL.gguf` with the actual file.

```sh
gauge check --input Baseline.json
gauge doctor --runtime-dir RUNTIME --model MODEL.gguf
gauge plan --model MODEL.gguf --depths 0,4096 --gpu-layers 0
```

1. `check` recalculates benchmark rates and variation from the [recorded samples](../Baseline.json) without a model or GPU.
2. `doctor` reports runtime file discovery. Omit `--runtime-dir` to search absolute PATH entries. Only an explicit `--nvidia-smi` path to a trusted utility enables its NVIDIA probe. Its [header check](src/model.rs) reads the first 24 bytes per [GGUF](https://github.com/ggml-org/ggml/blob/master/docs/gguf.md) shard. Complete tensor data and fit still need verification.
3. `plan` previews the requested flags without starting llama.cpp. When ready, run the benchmark under stable load. The profile label here describes conditions you chose.

```sh
gauge run --runtime-dir RUNTIME --model MODEL.gguf --profile desktop --depths 0,4096 --repeats 3 --threads 4 --gpu-layers 0 --output trial.json
```

| Argument | Meaning |
| --- | --- |
| `--gpu-layers 0` | Request zero weight layers on the GPU. A GPU-enabled build can still initialize its backend. |
| `--cpu-experts N` | Keep expert tensors for the first N mixture-of-experts layers on CPU. |
| `--cache f16`, `--cache q8_0` | KV formats independent of weight quantization. Q8_0 requests flash attention. |
| `--depths 0,4096,8192,16384` | Extra prior tokens before the timed phase. Include zero once. Up to 64 distinct depths. |
| `--repeats N` | One to 100 trials per phase. One trial cannot measure dispersion. |
| `--profile quiet`, `desktop`, `busy` | Required label for these measurements. |
| `--timeout 900` | Default limit in seconds for the benchmark child, excluding hashing. |

`run` hashes all model shards with SHA-256 before launching the executable. Hashing may warm the file cache. Keep the files unchanged. Prompt processing and generation speed exclude model load and tool use. The output is a benchmark report. To inspect it in the older browser dashboard, use **Results → Import JSON**, or create a standalone copy with Node 24 using `node server/report.mjs trial.json trial.html`. Review file names and hardware details before sharing.

## Check an external benchmark

```sh
gauge doctor --output before.json
llama-bench -m MODEL.gguf -p 512 -n 128 -d 0,4096 -r 3 -o json > raw.json
gauge check --input raw.json
gauge ingest --input raw.json --snapshot before.json --profile desktop --output result.json
```

Use only the **pre-run** snapshot from the same computer. The CLI cannot prove its provenance. If missing, use `check` alone. `ingest` pairs the snapshot with [raw llama-bench output](https://github.com/ggml-org/llama.cpp/blob/master/tools/llama-bench/README.md) without inferring file hashes or command lines. It writes a report and does not register a local test.

The [benchmark reader](src/report.rs) expects separate 512-token reading and 128-token writing rows, depth zero plus requested depths, at most 128 rows and a 2 MB UTF-8 JSON cap. It rejects duplicate phases, missing pairs, mixed core configurations, bad sample counts, nonpositive timings, mismatched rates and inconsistent sample standard deviations. These results cannot establish coding quality.

## Development

From `native/`, build with stable [Rust](https://www.rust-lang.org/tools/install). See [Microsoft’s Rust build tools](https://learn.microsoft.com/en-us/windows/dev-environment/rust/setup) on Windows. The release executable is `target/release/gauge` or `target\release\gauge.exe`.

```sh
cargo build --release --locked
cargo fmt --all -- --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```

See [command definitions](src/main.rs), [selection](src/plan.rs), [saved records](src/history.rs) and [study validation](src/coding_advice.rs). `node verify.mjs PATH_TO_GAUGE` exercises the older dashboard validator using the baseline and a temporary fixture. [Progress notes](../docs/PROGRESS.md), [packaging checks](../docs/research/ci.md) and the [measured coding study](../docs/research/paired-results.md) describe the builds and platforms checked. The fixed-response adapter check provides no live edit measurement.
