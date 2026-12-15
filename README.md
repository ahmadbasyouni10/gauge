# Gauge

[![Gauge checks](https://github.com/ahmadbasyouni10/gauge/actions/workflows/check.yml/badge.svg)](https://github.com/ahmadbasyouni10/gauge/actions/workflows/check.yml) · [MIT](LICENSE) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

**Which local model is worth downloading?** Gauge checks your available memory, compares GGUF files at your chosen context length and builds a small test plan within one download budget. Measure actual speed and compare coding results separately.

![Gauge showing live memory and utilization on an RTX 3060 alongside estimated model placements](docs/dashboard.png)

Gauge runs locally in your browser. A small Node.js server reads hardware counters. The screenshot shows a test machine with an empty model inventory. The starter list is an offline example. **Discover** queries current public repositories.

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
3. In [Models](http://127.0.0.1:4317/#models), inspect saved models or open your local GGUF files. Include every shard. Set a total download budget and export a [test plan](docs/selection.md) with one, three or five trial slots. Unknown memory layouts stay under review. Check runtime support and licensing before downloading.
4. Use [Benchmarks](http://127.0.0.1:4317/#benchmarks) to measure prompt processing and generation. Begin with a short run, then increase the context depth to simulate a longer conversation.
5. Compare measurements in [Results](http://127.0.0.1:4317/#history). Keep runtime settings, context and desktop load consistent. Use the [coding tasks](coding/README.md) to check whether faster responses solve your problem.

For a tour without model files, open [Examples](http://127.0.0.1:4317/#examples) or [Guide](http://127.0.0.1:4317/#guide). Their recorded results came from a test machine.

## Run a model

The dashboard's benchmark launcher currently targets Windows with PowerShell 7. Place a trusted Windows build of [llama.cpp](https://github.com/ggml-org/llama.cpp/releases), its required libraries and a compatible GGUF file in `LocalAI` **beside** the repository folder.

```text
workspace/
  Gauge/
    server/app.mjs
  LocalAI/
    llama-bench.exe
    …required DLLs
    model.gguf
```

The optional 9B chat preset also requires `llama-server.exe` and `Qwen3.5-9B-Q4_K_M.gguf`. A separate [Qwen4 launcher](qwen4/README.md) handles the split 35B example. Stop chat before benchmarking. Closing a browser tab leaves local processes running. Stop a foreground Gauge server with Ctrl+C in its terminal.

On other systems use the [Rust command-line tool](native/README.md) for hardware snapshots and benchmark imports. Testing covers Windows and Ubuntu under WSL2. Native macOS runs still need verification.

## Read a report offline

`Gauge.html` opens the offline planner. Enter available memory or import a snapshot made by `gauge doctor`. `Report.html` displays a saved benchmark. `Field-guide.html` opens the learning material. These generated files stay outside Git.

To build the three files from the bundled example, run the following from the repository root. For a new report, substitute a local `runs/<run>/result.json` for `Baseline.json` in the second command.

```sh
node server/report.mjs Baseline.json Gauge.html --home
node server/report.mjs Baseline.json Report.html
node server/report.mjs Baseline.json Field-guide.html --guide
```

## Data and review

The server listens on `127.0.0.1:4317`. Opening a discovery category contacts its provider. Queries and selected public identifiers go to the relevant service. Saved links and default feed snapshots stay in browser storage. Benchmark outputs stay in `runs/`. Review model filenames, hardware details and source code before sharing reports.

- [Product decisions and code walkthrough](docs/product.md) follows one recommendation from hardware readings to a measured result.
- [Discovery and freshness](docs/inventory.md) covers provider limits, saved links and when to repeat an experiment.
- [Memory calculations](docs/discovery.md) explain context, model placement and uncertainty.
- [Optional coding experiments](coding/README.md) compare OpenCode and Aider using tests outside the editable files. Those clients are needed only to repeat the experiments or request edits.
- [Contributing](CONTRIBUTING.md) covers tests, new task design and responsible sharing.
- [License and notices](NOTICES.md) cover the bundled font, icons and upstream material.
