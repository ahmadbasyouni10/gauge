
# Measure a coding workflow

A language model can read a prompt quickly and still produce a broken patch. This study compares the final files delivered by a particular model, client, edit format and budget. Inspect the failure as well as the score.

## Reproduce a comparison

Start in the repository root. Install the [isolated clients](INSTALL.md), a trusted local llama.cpp build, Node 24 and your chosen models. On this workstation double-click **Coding.cmd**. Select 3 to preview, 1 for a short independent project regression or 2 for the main five-task study. Leave the terminal open. Select Coding → Import JSON and open the resulting `coding.json` file.

For another machine make a private copy of [study.example.json](study.example.json). A config is trusted input because it selects the server executable. Keep it outside Git, for example in `runs`. Resolve the paths relative to the config file, including the path to llama-server. Use a new ID per model and add the files of a split model in order. Remove the sample hashes when switching weights and replace them with the hashes for your files. The runner computes the hashes regardless. Choose a layer count, cache type and context supported by your runtime. Keep the model list short. A dense model typically needs no `cpuExperts` setting.

```sh
node coding/study.mjs --config coding/study.example.json
node coding/study.mjs --config coding/study.example.json --execute
```

The first command checks the plan, without starting a process or transferring weights. The second loads one model at a time on loopback port 18444. Close competing GPU workloads if you want an idle measurement. Other programs remain open unless you close them. Save work before testing configurations near your memory limit. The harness runner uses Linux x86-64 user namespaces, tested in WSL2 on Ubuntu. macOS and native Windows clients need separate adapters.

## One attempt

1. `study.mjs` checks the task manifest and local GGUFs. It alternates model blocks, task order and which harness goes first. `runner.mjs` checks the active model ID before each attempt.
2. `isolate.sh` starts a fresh Linux filesystem and network namespace. The CLI sees a clean task with editable source and visible tests. Host credentials and the held-out grader are absent. OpenCode 1.19.6 can read and edit files. Aider 0.86.2 gets the editable files plus read-only public tests. Its edit format is whole. Neither gets a shell or test-and-repair loop.
3. `client.mjs` accepts chat completions on loopback inside the namespace. A pipe carries them to Node on the host. The host routes only to the expected local server. It controls the seed, temperature and per-attempt budget. No inference port needs to listen on the LAN.
4. Time starts at client launch. It includes startup, formatting, tools, transport and retries. The successful client clock stops at exit. For a terminated attempt the outer timer also includes sandbox startup. Server launch, model verification and grading are excluded. The median includes failed attempts.
5. The host copies permitted edits into a fresh directory and restores the public tests. A separate network-isolated process runs the public and held-out tests with CPU and time limits. The CLI cannot read their results during the attempt. This is intended for controlled fixtures. The test process evaluates candidate JavaScript alongside the grader, so manual review still matters.
6. `pack.mjs` checks task fingerprints and maps TAP names to the original expected cases. No completed submission means no test credit. A syntax error cannot reduce the denominator. An empty edit cannot solve a task. Unchanged portions of the starter can pass some tests. The main starter passes 17/45. Full solves are the primary outcome.

## Check the evidence

With the [isolated client tooling](INSTALL.md) installed and `GAUGE_TOOLS` set, run `node coding/verify.mjs`. This regrades the bundled studies in new directories. It checks fixture fingerprints, every recorded test outcome and whole-suite success without an inference server or GPU. It skips attempts that ran out of budget and counts shared drafts once. The verifier accepts no external reports. This checks the stored edits. It cannot authenticate the model output or timing measurements.

For a portable, interactive copy of a new experiment run `node server/report.mjs Baseline.json review.html --study runs/example/coding.json`. Replace the last path with your own report. The file opens on **Saved study**. The two built-in studies remain available as examples. The Overview tab uses the separate inference snapshot you passed as the first argument. Replace `Baseline.json` if you also measured throughput locally. The coding report can contain source code. Review it before sharing.

Run `node coding/tasks/check.mjs` and `node --test coding/tasks/references.mjs`. Read a candidate under `runs/coding/<study>/<model>-r1/<task>-<client>/grade`. The corresponding client log, TAP transcripts and result.json stay local. A budget abort may have no usable final patch. The browser exports original task source, candidate edits, test names, model fingerprints and timings. Inspect this before distributing results. Raw prompts from third-party tools, user paths, chat histories and system credentials are excluded from the bundled sample.

For an interrupted experiment keep the failed directory. To inspect only the completed attempts, use a fresh destination file.

```sh
node coding/pack.mjs <study-dir> <study-dir>/manifest.json partial.json --partial
```

The main experiment was launched in four blocks through `runner.mjs`. Its hardware and settings are recorded in [rtx3060.json](rtx3060.json). The follow-up [Gauge regression](tasks/transfer/task.json) also exercises the automatic study controller, from hash checks through server shutdown. Do not pool it into the original five-task ranking.

## Reproduce a blind second pass

With `GAUGE_TOOLS` set, run `node coding/review.mjs` to preview and add `--execute` to run. The default replays the ten bundled Qwen4 Aider edits. To point at the same weights elsewhere use `--config path/to/local.json`. Model hashes, placement, task fingerprints, context and sampling policy must match. Use the same engine and hardware to interpret the time totals as a local estimate.

Each reviewer receives the issue, edited files and visible tests. It sees no test results or draft transcript. The runner subtracts the first stage's generated tokens, calls and elapsed time before opening a cold session. The sample contains two stages measured separately and sums their client times. Server loading, handoff and grading stay outside that sum. A failed review receives zero credit even if the saved draft had passed.

This tests one sequential handoff. Comparing against the exact same drafts avoids mixing up review effects with different starting patches. These ten drafts are reused observations. Do not add them to the original sample size.

## Audit a passing edit

Run `node coding/audit.mjs` with `GAUGE_TOOLS` set. The two [follow-up probes](audit/probe.mjs) check cancellation listener cleanup and synchronous admission after awaiting a completed job. We wrote these after inspecting the reviewed worker pool. That candidate passed the nine original tests in round one and missed both additional probes. The reference passes both. These observations belong in the next task version. They do not alter the original scores.

## Ask for a proposed edit

On this PC start `qwen4/Qwen4.cmd` and choose **5**. Wait for port 8081. Open **Suggest.cmd** and enter a filename and a short issue. The command copies only explicitly chosen inputs to an isolated job. Inspect the generated files under `runs/suggestions`. It does not apply the patch, run the submitted code or read the surrounding repository. Close the model with Ctrl+C in its own terminal.

```sh
node coding/suggest.mjs --model 35b --client opencode --file coding/tasks/intervals/fixture/ranges.mjs --issue "Merge adjacent intervals and preserve all input pairs."
```

For 9B use the dashboard's Start 9B chat button and `--model 9b`. To try Aider change `--client` to `aider`. Inputs must be UTF-8 text with distinct simple names, up to six files and 24 KB combined. They are flattened into one working directory. The size limit cannot guarantee a particular token count. Stay well within the context window. The input and transcript remain on disk, so use public examples and keep private work separate.
