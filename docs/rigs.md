# Rigs like yours

Rigs counts reports. One person can contribute several. A report can guide your next test on Home. It never counts as a local measurement or starts a download.

## Share one result

**Your GitHub account, issue activity and report become public**, even if declined. Share only your own measurements that others may redistribute with Gauge. See the [repository license](../LICENSE).

1. Complete a local chat or focused test with a matching recording. Misses are useful. Imports and speed-only tests don’t qualify.
2. Open **Explore → Rigs like yours → Preview my result**. Read the full JSON before choosing **Copy report**. The UTC day, hardware, hashes, runtime, settings, token counts, timings and check outcomes together may identify a machine.
3. **Open GitHub form** opens a [blank form](https://github.com/ahmadbasyouni10/gauge/issues/new?template=rig.yml) in your browser. Gauge never signs you in or uploads a report, including when you preview, close, copy or save it.
4. Paste only the unchanged preview and submit on GitHub. No files, screenshots, logs, chat text, usernames, hostnames, serial numbers, paths or keys.

With the [CLI](../native/README.md), run `gauge rig --preview ID` using a saved `local-` ID. Find recent IDs in `gauge history`. Add `--output NEW-FILE` to the preview command to save without overwriting. Read the JSON before sharing. Keep history and `--check` output private.

**Request removal** from future updates by commenting on your original issue. Avoid repeating the data. Releases, Git history, issues and offline copies may retain it.

## Read the evidence

The five project reports come from the [Windows Deep chat trials](research/windows-checks.md) of 15 December 2026 UTC. Reviewers can check community submissions for consistency but cannot authenticate a run or regrade replies.

A [GPU match](../native/src/rigs/hardware.rs) needs the same recognized model and rounded GiB on one card. Capacity matches allow a difference of up to ⅛ of the smaller total in the same memory pool. CPU matches use capacity alone. Unknown capacity stays unmatched. Drivers and load can change speed.

Divide `decodeMilli` by 1,000 for the writing speed in tokens/s over 128 generated tokens. `firstMs` gives the wait for generated content in milliseconds or `null` if unknown. The [answer checks](research/checks.md) run afterward. Read `level` before interpreting the ordered `checks` array. Each `true` means passed and each `false` means missed. Skipped questions have no entry.

- **Chat** uses `quick`, `standard` or `deep` for 3, 5 or 6 questions. Standard and Deep stop once at least three answers are in and two or more have failed. A Deep report with three entries has three skipped questions.
- **JSON extraction** (`json`), **Tool requests** (`tools`), **Arithmetic** (`math`) and **Record lookup** (`recall`) each have three entries. A Quick report with three passes gives no grade for any of these jobs.

Open a report to see the questions and settings. **Check fit here** uses your current conversation length and task. The report keeps its original settings.

## Review a submission

Save only the JSON inside the issue’s code block as a new regular UTF-8 file, at most 12 KiB. Never execute submissions or follow links in them. Check from the root of current `main` before adding the report. The checker uses the catalog and reports bundled at build time.

```sh
cargo run --locked --manifest-path native/Cargo.toml --bin gauge -- rig --check ../candidate.json
```

1. Reject errors, duplicates and anomalies. Even on success, require `duplicate` false and `flag` null. [Flags](../native/src/rigs.rs) cover speeds outside 0.1–3,000 tokens/s, waits over 300 seconds and speeds below ¼ or above 4× the median of at least five other matching setups with known GPU and capacity.
2. Verify [schema 1](../native/src/rigs/report.rs), ordered SHA-256 hashes, runtime, placement and stopping rule. Require 1–12 threads, `f16` cache, zero `cpuExperts` and a context of 2,048, 4,096, 8,192, 16,384 or 32,768 tokens. Never repair a measurement.
3. Add a row to [rigs.json](../native/data/rigs.json) with just `source` set to `community` and the validated `report`. Include each active `project` row exactly once, unchanged. Keep accounts and links out of the data.
4. Limit the archive to 192 KiB and 256 unique reports. Use UTC `YYYY-MM-DD` with `2026-12-15 ≤ day ≤ asOf ≤ today`. Set `asOf` to the review date, including removals. Never backdate it.
5. Run both checks. Link the issue in the pull request and merge only after review.

```sh
node --test test/rigs-data.test.mjs test/windows-checks.test.mjs
cargo test --locked --manifest-path native/Cargo.toml -p gauge-local --lib rigs::
```

If a refresh fails, Gauge keeps the last valid collection. A corrupt cache falls back to the bundled copy. Retired file identities disappear from view. Retry from the index date in Explore with **Check for updates**.
