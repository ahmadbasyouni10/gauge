# Gauge

Find a language model that fits this computer, then measure how well it runs. Gauge opens in a browser and uses a small local server to read hardware counters and start benchmarks.

A **gauge** is a measuring instrument. A memory estimate helps choose a model to try. A speed test shows how quickly it reads and writes. A task with a known answer checks whether it does useful work.

## Start with a hardware check

From the repository root, run this with Node.js 24. No package installation, account, model download or coding agent is required for this step.

```sh
node server/app.mjs
```

Open [Gauge on this computer](http://127.0.0.1:4317/). On Windows, `Gauge.cmd` starts the server and opens the browser.

1. [Home](http://127.0.0.1:4317/#home) shows hardware readings and a shortlist. Keep everyday applications open to measure the memory actually available. Missing readings need a manual estimate or a hardware snapshot.
2. In [Models](http://127.0.0.1:4317/#models), inspect a local GGUF model file or search public listings. For a model split across several files, inspect all its parts together. A candidate can fit in memory and still lack support in the installed runtime.
3. Use [Benchmarks](http://127.0.0.1:4317/#benchmarks) to measure how quickly a model processes a prompt and generates text. Begin with a short run. A larger context test shows how speed changes as the conversation grows.
4. Compare measurements in [Results](http://127.0.0.1:4317/#history). Check the model version, runtime settings, context and desktop conditions before attributing a difference to the model.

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

The server listens on `127.0.0.1:4317`. Public searches send the chosen query to the relevant service. Local benchmark outputs stay in `runs/`. Review model filenames, hardware details and source code before sharing reports.

- [Product decisions and code walkthrough](docs/product.md) follows one recommendation from hardware readings to a measured result.
- [Memory calculations](docs/discovery.md) explain context, model placement and uncertainty.
- [Optional coding experiments](coding/README.md) compare OpenCode and Aider using tests outside the editable files. Those clients are needed only to repeat the experiments or request edits.
- [Contributing](CONTRIBUTING.md) covers tests, new task design and responsible sharing.
- [Inter](web/Inter-LICENSE.txt) and [Lucide](web/Lucide-LICENSE.txt) are bundled locally.
