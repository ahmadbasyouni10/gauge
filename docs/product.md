# How Gauge chooses what to try

A person has one computer, several possible model downloads and a real job to finish. The first decision is which file is worth downloading. The next decision is whether to keep using it. Gauge should help with both decisions and explain what evidence is still missing.

## Start with a useful default

Opening the local app should answer three questions without a questionnaire.

1. **What is available right now?** Read the operating system, processor, available system memory and supported GPU counters. Leave everyday applications running. An unavailable counter is unknown, even if zero would be convenient.
2. **What could fit?** Estimate room for model weights, working memory and conversation history. Start with a short list. Explain when the model may need system RAM as well as GPU memory. Offer manual settings for other machines and workloads.
3. **How can I check?** Give a way to inspect the file, measure a short run and revisit the recorded result. Make large downloads and GPU work deliberate actions.

The default experience uses the computer in front of the user. Examples are separate so a first launch with no model and no measurements can be honest. A project for comparing coding assistants is one possible workload for Gauge.

## What counts as evidence?

| Source | What it can establish | What still needs checking |
| --- | --- | --- |
| Live counters | Memory available during the sample | Whether another app will allocate more during a run |
| A GGUF header and memory estimate | A plausible place to start | Whether this engine can load the file and handle the selected context |
| A completed speed run | Prompt and generation rates under recorded conditions | Whether the output solves the intended task |
| An edit and its test results | Which cases passed under a specific setup | Correctness beyond those tests, especially in larger projects |
| A bundled example | How to read the results and challenge a conclusion | Local performance on a different machine |

A GPU activity graph can show a rise in power, memory use or utilization while work runs. Those counters cover the device as a whole. Another application can affect them. Showing a particular layer executing would require events from the inference engine or a profiler. Any educational diagram of a forward pass should be labeled as an illustration until those events exist.

**Example decision.** A smaller model can stay on the GPU, while a larger model may need to move some computation to the CPU. Try both on the same task, context and desktop load. If one misses an important correctness check, inspect the failure before comparing speed. A deadline is useful for an interactive workload with a real time limit. It is optional for an overnight job.

## Trace the installed app

Open [Inside Gauge](../Inside-Will-It-Cook.html) from disk and choose **Trace a test**. The first offer uses the [Rust planner](../native/src/plan.rs), local file index and machine readings. The [session](../native/src/session.rs) checks that the same file and cost still apply before starting a worker. The result separates writing speed from a short set of [answer checks](research/checks.md).

**Explore → Rigs like yours** offers one possible comparison with other machines. Try the [sharing walkthrough](../Inside-Will-It-Cook.html#rigs/0) to inspect what the report leaves out. A public report can suggest a file to check. Only local evidence can change the verdict.

## Review the earlier browser dashboard

Start the [Node.js dashboard](legacy-node.md#start-with-a-hardware-check) and open [Home](http://127.0.0.1:4317/#home). Read one path from display to source. There is no need to understand the CUDA code first.

### 1. Trace one memory reading

1. Locate the navigation and page selection in [web/app.mjs](../web/app.mjs). Find the Home view in [web/home.mjs](../web/home.mjs).
2. Open [the state response](http://127.0.0.1:4317/api/state) while the server is running. Locate `ram.freeGiB` and the GPU fields. Treat this response as local hardware information.
3. Follow `/api/state` through [server/app.mjs](../server/app.mjs) and [server/runtime.mjs](../server/runtime.mjs) to `diagnostics` in [server/telemetry.mjs](../server/telemetry.mjs). Find out which readings come from the OS and which depend on the GPU vendor's tools.
4. Compare that with [web/machine.mjs](../web/machine.mjs), which validates a saved hardware snapshot. A snapshot has a collection time. It cannot keep up with changing applications.

A good review question is how the page behaves when the computer has usable RAM but no readable GPU counter. The fallback must leave a way forward.

### 2. Challenge the recommendation

Open [Models](http://127.0.0.1:4317/#models). Keep the model file fixed and double the requested conversation length. The number of bytes on disk stays the same. The engine may need a larger cache to reuse previous tokens.

- [web/fit.mjs](../web/fit.mjs) contains the rules for the Home shortlist. Start at `shortlist`, then read [its tests](../test/fit.test.mjs). Find where memory is reserved for other apps. Follow `measurements` to see which prior results qualify. A matching filename is a clue. Compare the recorded file hash before relying on an old measurement for a replacement file.
- [web/planner.mjs](../web/planner.mjs) holds the starter model assumptions. [web/discovery.mjs](../web/discovery.mjs) and [web/gguf-header.mjs](../web/gguf-header.mjs) handle further inspection.
- [server/inventory.mjs](../server/inventory.mjs) lists local model files. [server/history.mjs](../server/history.mjs) loads saved runs. Check what happens to a partially downloaded model or an unfinished measurement.
- [The memory calculation](discovery.md) gives a worked example. Check the distinction between disk bytes, the runtime allowance and memory left free for other programs.

Try a CPU-only setup, a device with shared memory and a machine with little free memory. Each should have a defensible answer, including a clear explanation when a candidate cannot be recommended.

### 3. Reconstruct one speed result

Open [Benchmarks](http://127.0.0.1:4317/#benchmarks) with a compatible file installed, or open [Examples](http://127.0.0.1:4317/#examples) to read a completed run.

```text
Browser selection → local server → benchmark runner → llama-bench
                                                            ↓
Comparison chart ← validated measurements ← saved result.json
```

The Windows path goes through `runBench` in [server/runtime.mjs](../server/runtime.mjs) and [Run.ps1](../server/Run.ps1). That script runs llama.cpp, checks the response and saves the model hash, flags, starting memory and trial samples. The [native Rust CLI](../native/README.md) is a separate way to produce compatible results.

For a short run the Windows runner tests an empty history. A full sweep also tests 4,096, 8,192 and 16,384 prior tokens. At each depth it times 512 new input tokens and 128 generated tokens separately, three times each.

- **Prefill** measures how quickly the model processes input. In the bundled example, reading 512 tokens with empty history took 0.261 seconds on average.
- **Decode** measures how quickly it generates new text. The same example took 2.336 seconds on average to generate 128 tokens.
- **Elapsed time** in a real app can include startup, file access, tools and retries. The two speed measurements cover only parts of that work.

Reproduce those two numbers from the repository root without running a model.

```sh
node --input-type=module -e "import fs from 'node:fs'; import {validate, get, durationSeconds} from './web/data.mjs'; const run = validate(JSON.parse(fs.readFileSync('Baseline.json'))); for (const n of [0,128]) console.log(durationSeconds(get(run,0,n)).toFixed(3))"
```

Follow one row from [Baseline.json](../Baseline.json) through `validate` and `durationSeconds` in [web/data.mjs](../web/data.mjs) to [web/plot.mjs](../web/plot.mjs). The second argument of `get` is the amount of history. The third selects input processing (0) or text generation (128). Compare two runs under [Results](http://127.0.0.1:4317/#history). Change one setting at a time and watch whether a difference exceeds ordinary variation between repetitions.

### 4. Inspect one failure

A coding harness is software around a model. It decides which files to send, which tools are available and how the reply becomes an edit. The model, the inference engine and the harness can each change the result.

Read [the interval issue](../coding/tasks/intervals/task.json), then [the original file](../coding/tasks/intervals/fixture/ranges.mjs). Predict what will happen to an array that is frozen. Compare the submitted change with the tests in [the coding examples](http://127.0.0.1:4317/#coding). Read [the study design](engineering.md) before treating a score as a general recommendation.

OpenCode and Aider are optional clients used in that experiment. The benchmark runner supplies test files and a budget. A separate grader checks the resulting edits. A person who only needs a model for chat can skip the entire coding experiment.

## Product plan

The desktop preview packages a Rust core, a Tauri window and a CLI. [Package checks](research/ci.md) exercise the installed build. The earlier dashboard and offline HTML remain available for historical results. A different inference engine will need an adapter and independent correctness checks.

| Next step | Evidence that it works |
| --- | --- |
| Validate fit estimates on more devices | Compare predicted memory with actual peak use. Include systems with shared memory, low RAM, missing sensors and multiple GPUs. Record errors as well as successes. |
| Expand the model catalog | Group public model revisions and file variants. Check licenses, required side files, split downloads and runtime support. Give a reason for exclusions. |
| Reduce manual testing | Offer a bounded comparison of a few candidates. Estimate download size first, permit cancellation and keep failed attempts visible. |
| Measure useful work | Add independent tasks for other languages and use cases. Show outputs and evidence for each score. Keep time, memory and correctness separate. |
| Explain performance | Compare device counters with engine timing events. Mark unavailable readings and gaps explicitly. Validate timing against a trace before showing layer-level activity. |

For a first contribution, add one missing case to a focused test, observe the failure and implement the smallest fix. Run `node --test` before expanding the change. [Contributing](../CONTRIBUTING.md) covers local checks. [The llama.cpp walkthrough](upstream.md) is a separate proposal for readers interested in upstream benchmarking.
