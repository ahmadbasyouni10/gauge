# Compare coding tools on this computer

Use `gauge compare` to test installed model files with OpenCode and Aider. Open **Home → Coding** to inspect a completed local comparison. For a single explanation or test idea, built-in chat needs no coding tools.

In the [15 December 2026 study](../docs/research/paired-results.md), Qwen4 35B A3B IQ3_XXS with OpenCode solved three of five JavaScript repairs twice. Aider with that file finished sooner and solved two twice. One hidden pagination check separated them. Neither fixed queue cancellation or streamed CSV. [See the losses and try one supervised repair](../docs/research/coding-use.md).

## Look for a local result first

Use the [native CLI](../native/README.md) and desktop from the same trusted release and profile. Commands start in the Gauge checkout root. Replace `gauge` with your executable, for example `& $cli` in PowerShell after [host setup](INSTALL.md#3-prepare-the-host-terminal). Replace `ID` with a full `coding-…` ID from the first command.

```sh
gauge studies
gauge studies --id ID
gauge recommend
```

- `studies` lists up to 100 saved summaries. `local: true` means the profile has a native receipt. `--id` opens the compact study with per-attempt outcomes, ordered model hashes in `study.rows[].identity` and, for a local run, the report digest in `local.sha256`.
- `recommend` returns the chat recommendation in `setup`. When a controlled study matches this computer, its separate `coding` object contains `report.study.id` and `advice.pick`. The pick indexes `report.study.rows` starting at zero. A null pick means no recommendation. Check `coding.blocked` before starting. The CLI’s `coding.clients` is false because desktop authorization is per launch.
- `gauge studies --import coding.json` reads a [supported final report](../docs/research/coding-format.md) as unverified evidence. An import cannot create or replace a local receipt, even with the original `conditions.json` nearby. The [public summary](../docs/research/paired-summary.json) is for inspection only. The native importer rejects partial reports and blind reviews.

## Preview a comparison

```sh
gauge compare --recipe coding/compare.example.json
```

The [example](compare.example.json) schedules 60 attempts across three files, two clients, five repairs and two rounds. At 180 seconds each, the combined client limit is three hours. File verification, server startup, client checks and grading take extra time. Preview reads the setup without running a model, launching clients or downloading anything. Check each `models[].problem` and `mappedExperiment`. Zero download bytes means you must already have the files.

1. Check [catalog IDs and shard names](../native/data/models.json). Use `gauge link FOLDER` for an existing model directory. For a missing file or runtime, run `gauge recommend --model q35-9` with your chosen ID. Review `setup.blocked`, `setup.modelBytes`, `setup.runtimeBytes` and `setup.localCopyBytes`. To accept, run `gauge test --model q35-9 --accept QUOTE` with the returned `quote`. This downloads any missing files and runs a separate chat test. For a CPU-only study, include `--layers 0` in both commands.
2. To change the workload, copy the recipe and preview the copy. Choose 1–12 distinct catalog files, 1–10 rounds, 8,192, 16,384 or 32,768 context tokens and 1–128 threads within the host limit. Use `gpuLayers: 0` for every model in a CPU-only study. Keep GPU studies separate and use the same device and backend throughout. Only expert models with GPU layers can use a positive `cpuExperts` count.
3. To qualify for Home, keep at least two distinct model files, both clients, the exact five primary [tasks](tasks/README.md) and at least two rounds. The [transfer pilot](tasks/transfer/task.json), a single-client run and a one-round trial can exercise the machinery but cannot choose an editor.
4. If the 35B file will not fit, remove the `q4-35` entry in your copy. Keeping `q35-9` and `q25-coder` gives 40 attempts at the same limits. Check that both fit and preview the revised recipe.
5. [Install and verify both isolated clients](INSTALL.md). Stop any running chat, wait for a game or heavy workload to finish and keep the same kinds of apps open throughout. Save other work first. The profile lock covers one Gauge workload at a time.

### Optional Windows memory experiment

The [recorded Windows setup](../docs/research/coding-protocol.md) used `--working-set-mib 11264` to cap each server’s resident set at 11 GiB. This can force disk rereads and leaves GPU allocations and total committed memory outside the cap. The earlier uncapped pilot ran critically low on RAM.

A mapped expert placement above the normal estimate requires a separate `--allow-mapped` decision. It can slow other applications or run out of memory. Prefer a smaller recipe if unsure. To inspect these settings without starting, use

```powershell
& $cli compare --recipe coding/compare.example.json --working-set-mib 11264 --allow-mapped
```

Preview flags are never saved. To repeat that experiment, include both flags again on the Windows execution command. Omit the working set flag on Linux. These controls cannot override missing files, busy readings or other launch checks.

## Run the reviewed recipe

Use the variables from [host setup](INSTALL.md#3-prepare-the-host-terminal) in the same terminal. Replace the recipe name if you changed it. Use a fresh private results directory under an existing parent. The commands below use ordinary memory limits.

Windows PowerShell

```powershell
& $cli compare --recipe coding/compare.example.json --execute --node $node --adapter $adapter --results (Join-Path $HOME 'gauge-study-01')
```

Native Ubuntu Bash

```bash
gauge compare --recipe coding/compare.example.json --execute --node "$node" --adapter "$adapter" --results "$HOME/gauge-study-01"
```

[The native controller](../native/src/compare.rs) verifies the installed model and runtime, checks the isolated clients and grader, then loads one model per block. It checks placement, memory and foreground app categories. Ctrl+C requests cancellation. Keep interrupted directories separate and use a new one on retry.

A completed command returns the study ID, attempt count, report digest and `complete: true`. Gauge automatically saves a compact summary and receipt to the profile. Reopen the desktop and select **Home → Coding**. No import is needed. The results directory holds `coding.json`, `conditions.json`, per-block measurements, submitted code, client logs and grading transcripts. Keep it private.

## Read a failure

Select a model and client and expand a task. A completed, changed submission must pass every visible and held-out check. An untouched starter can already pass some checks. A timeout or exhausted budget earns zero credit. Review **Time spent on misses** alongside the median. The clock includes client startup, tools, formatting, retries and losses. It excludes model loading, file verification and grading.

The [protocol](../docs/research/coding-protocol.md) ranks repairs solved every round first, then total solves. Lower total time can decide a tie only with matching foreground app categories. An unresolved tie, an all-zero study or an unverifiable GPU driver yields no pick. Even the leading pair earns **Cooked for unattended work** after one miss. Perfect runs earn **Cooking** at a median of 60 seconds or less and **Simmering** above it.

Each [isolated attempt](isolate.sh) gets fresh starter files and visible tests. The [client](client.mjs) receives no shell tool or test feedback. The [runner](runner.mjs) gives each tool up to eight calls, 2,048 generated tokens and 180 seconds at temperature zero and seed 42. A separate offline grader runs candidate JavaScript alongside the checks. A passing result still needs human review. Look under the model and round directory, then the task and client directory, for `grade`, `result.json` and the TAP transcripts.

## Request a suggestion from the CLI

Use only public or disposable JavaScript. For the desktop, [enable clients for one launch](INSTALL.md#4-choose-what-to-run) and choose **Try one repair**. For the CLI, use the same host variables and replace `ID` with the qualifying local study ID. Each invocation requires both trusted paths. The built-in example asks the tool to preserve zero, false and empty strings while filtering out null and undefined.

Windows PowerShell

```powershell
& $cli edit --study ID --node $node --adapter $adapter --example
```

Native Ubuntu Bash

```bash
gauge edit --study ID --node "$node" --adapter "$adapter" --example
```

In Bash, omit `--example` to send a JSON object with exactly `source` and `instruction` on standard input.

```bash
printf '%s\n' '{"source":"export const add = (a, b) => a - b","instruction":"Return the sum."}' |
  gauge edit --study ID --node "$node" --adapter "$adapter"
```

Allow up to 4,096 UTF-8 bytes of source and 600 bytes of instruction. A [fresh check](../native/src/compare/edit.rs) decides whether the measured pairing can still run. A mapped placement needs explicit `--allow-mapped` again. The recorded working set limit carries over automatically. No model or client override is accepted.

Read `pair` and `suggestion.status`. Only `complete` returns replacement text in `suggestion.text`. The reply has `graded: false`. No tests run, no project is mounted, and Gauge never applies the suggestion. Check it yourself. Avoid private inputs even in a local terminal because shell history and redirected output can persist.

## Verify the evidence and read older experiments

- `node --test test/paired-summary.test.mjs` recalculates the [public table](../docs/research/paired-results.md) from 60 observations. It cannot regrade the private submissions or authenticate the run. See [the task guide](tasks/README.md) to check the fixtures and references separately.
- With the isolated tools, `node coding/verify.mjs` regrades only the older bundled studies. It skips unsubmitted attempts and counts shared drafts once. `node coding/audit.mjs` runs the [follow-up probes](audit/probe.mjs). One reviewed worker pool passed the original nine checks but missed both later probes. The original scores stand.
- The standalone [Node study](study.mjs), [example configuration](study.example.json), [original settings from one RTX 3060 PC](rtx3060.json) and [blind review](review.mjs) belong to the older browser workflow. The review reuses ten Aider drafts and gives OpenCode only the remaining budget. Its results cannot be pooled with a new comparison. Its reports say “Local device” unless you add a `hardware` label to the configuration. The [old suggestion script](suggest.mjs) retains inputs and logs. Neither creates native receipts.
- For an offline browser copy, use `node server/report.mjs Baseline.json review.html --study coding.json` with the full report’s location. **Saved study** opens the coding data. **Overview** uses the separate baseline snapshot. Review all embedded code and hardware details before sharing.
