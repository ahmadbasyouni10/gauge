# Gauge in a browser

This guide covers the original Node.js dashboard. For the desktop app, see [Install Gauge](../README.md#install-the-desktop-preview).

[![Gauge checks](https://github.com/ahmadbasyouni10/gauge/actions/workflows/check.yml/badge.svg)](https://github.com/ahmadbasyouni10/gauge/actions/workflows/check.yml) · [MIT](../LICENSE) · [Contributing](../CONTRIBUTING.md) · [Security](../SECURITY.md)

**Which local model is worth downloading?** Gauge checks your available memory, compares GGUF files at your chosen context length and builds a small test plan within one download budget. Measure actual speed and compare coding results separately.

![Gauge showing live memory and utilization on an RTX 3060 alongside estimated model placements](dashboard.png)

Gauge runs locally in your browser. A small Node.js server reads hardware counters. The screenshot shows a test machine with an empty model inventory. The starter list is an offline example. **Discover** queries current public repositories.

To bring old measurements into the desktop app, open **Test history → Import earlier Gauge results** and choose the original `runs` folder. Gauge skips incomplete or unknown reports and leaves the originals in place.

## Start with a hardware check

Start with Git and Node.js 24. The dashboard has no npm dependencies and works without an account, model or coding agent.

```sh
git clone https://github.com/ahmadbasyouni10/gauge.git
cd gauge
node server/app.mjs
```

Open [Gauge on this computer](http://127.0.0.1:4317/). On Windows, `Gauge.cmd` starts the server and opens the browser.

For a walkthrough without process controls, run `node server/app.mjs --preview` and visit [the preview](http://127.0.0.1:4318/). Hardware readings and discovery work. The server rejects chat and benchmark actions. Saved links belong to that browser and port. Export the list to transfer it between views.

1. [Home](http://127.0.0.1:4317/#home) shows hardware readings and a shortlist. Keep everyday applications open to measure the memory actually available. Missing readings need a manual estimate or a hardware snapshot.
2. [Discover](http://127.0.0.1:4317/#discover) searches Hugging Face for GGUF models and GitHub for coding agents and inference software. Compare up to five repositories or save links to check for updates. [On this computer](http://127.0.0.1:4317/#discover/tools) checks for common local commands without starting them.
3. In [Models](http://127.0.0.1:4317/#models), inspect saved models or open your local GGUF files. Include every shard. Set a total download budget and export a [test plan](selection.md) with one, three or five trial slots. Unknown memory layouts stay under review. Check runtime support and licensing before downloading.
4. Use [Benchmarks](http://127.0.0.1:4317/#benchmarks) to measure prompt processing and generation. Begin with a short run, then increase the context depth to simulate a longer conversation.
5. Compare measurements in [Results](http://127.0.0.1:4317/#history). Keep runtime settings, context and desktop load consistent. Use the [coding tasks](../coding/README.md) to check whether faster responses solve your problem.

For a tour without model files, open [Examples](http://127.0.0.1:4317/#examples) or [Guide](http://127.0.0.1:4317/#guide). Their recorded results came from a test machine.

## Run a comparison

Place a trusted native build of [llama.cpp](https://github.com/ggml-org/llama.cpp/releases), its required libraries and compatible GGUF files in `LocalAI` **beside** the repository folder. The queue calls `llama-bench.exe` on Windows and an executable `llama-bench` on Linux or macOS. The older single-run Windows launcher still requires PowerShell 7.

```text
workspace/
  Gauge/
    server/app.mjs
  LocalAI/
    llama-bench.exe
    …required DLLs
    model.gguf
```

1. Open **Benchmarks**. Select local models directly or use **Import plan** with the JSON from **Models → Export test plan**. A Hub plan can include expected digests. Missing, ambiguous and mismatched entries stay out of the queue. Review your sources before starting. A match by name and size alone cannot establish file identity.
2. Choose up to five configurations, one shared desktop profile, prior token schedule, repeat count, CPU threads and KV cache format. Start with zero prior tokens. Larger depths require more memory. Set GPU layers to 0 for CPU only. On a mixture-of-experts model, CPU expert layers controls how many initial layers keep their experts on the CPU.
3. Close other inference servers. Select **Review trials**, then **Start**. Gauge hashes all parts of each model before invoking the runtime. When an expected digest is provided, a mismatch stops the queue. Only one configuration runs at a time per server. Keep other Gauge instances idle. Cancelling preserves already completed results.
4. Open **Results → Compare runs**. The [comparison rules](comparison.md) explain checks for mismatched controls and overlapping sample ranges. Export a comparison as JSON to reopen via **Results → Import JSON**. Check filenames, hardware and telemetry before sharing.

The optional 9B chat preset also requires `llama-server.exe` and `Qwen3.5-9B-Q4_K_M.gguf`. A separate [Qwen4 launcher](../qwen4/README.md) handles the split 35B example. Closing a browser tab leaves local processes running. Stop a foreground Gauge server with Ctrl+C in its terminal. Use `node server/app.mjs --port 4319` if the default loopback port is occupied.

The [Rust CLI](../native/README.md) also works independently of the dashboard. Live GPU measurements have been checked on Windows with NVIDIA hardware. CI uses fixtures on Windows, Linux and macOS. GPU compatibility still needs a run on the target hardware.

## Read a report offline

`Gauge.html` opens the offline planner. Enter available memory or import a snapshot made by `gauge doctor`. `Report.html` displays a saved benchmark. `Field-guide.html` opens the learning material. These generated files stay outside Git.

To build the three files from the bundled example, run the following from the repository root. For a new report, substitute a local `runs/<run>/result.json` for `Baseline.json` in the second command.

```sh
node server/report.mjs Baseline.json Gauge.html --home
node server/report.mjs Baseline.json Report.html
node server/report.mjs Baseline.json Field-guide.html --guide
```

Combine saved runs into an offline comparison with `node server/report.mjs first.json Comparison.html --compare second.json`. A report can include up to 60 runs. Choose up to five at once in the chart.

## Data and review

The server listens on `127.0.0.1:4317`. Opening a discovery category contacts its provider. Queries and selected public identifiers go to the relevant service. Saved links and default feed snapshots stay in browser storage. Benchmark outputs stay in `runs/`. Review model filenames, hardware details and source code before sharing reports.

- [Product decisions and code walkthrough](product.md) follows one recommendation from hardware readings to a measured result.
- [Discovery and freshness](inventory.md) covers provider limits, saved links and when to repeat an experiment.
- [Memory calculations](discovery.md) explain context, model placement and uncertainty.
- [Optional coding experiments](../coding/README.md) compare OpenCode and Aider using tests outside the editable files. Those clients are needed only to repeat the experiments or request edits.
- [Contributing](../CONTRIBUTING.md) covers tests, new task design and responsible sharing.
- [License and notices](../NOTICES.md) cover the bundled font, icons and upstream material.
