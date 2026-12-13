# Gauge

Choose a local coding setup using measured results. Gauge compares patches against tests, times the full editing workflow and shows where an inference engine spends its time.

## Try it without a GPU

From the project root run `node server/report.mjs Baseline.json Gauge.html --coding` with Node 24. Open `Gauge.html` in your browser. The offline report contains both original studies, the second-pass experiment and the field guide. Nothing needs to run in the background.

On one RTX 3060 workstation, Qwen4-35B-A3B with OpenCode solved 6 of 10 attempts. With Aider it solved 5 of 10 and delivered more correct edits within 20 seconds. Both Qwen3.5-9B configurations scored 0 of 10. These were five small JavaScript tasks run twice. A separate Gauge regression had two successful OpenCode repairs with Qwen4. Review the failures and try your own workload before choosing.

The **Second pass** experiment gave OpenCode the ten saved Qwen4 Aider drafts, with only the remaining budget. Full passes rose from five to eight. Both reviewed worker-pool patches then failed two new [audit probes](coding/audit/probe.mjs). The new probes are separate from the original score.

- [Study protocol](coding/README.md) and [client installation](coding/INSTALL.md) cover the CLI runs, constraints and grading.
- [Engineering decisions](docs/engineering.md) explain the experiment design and what to test next.
- [Native CLI](native/README.md) covers machine discovery and benchmarking. [Model discovery](docs/discovery.md) explains the shortlist. [CUDA exercise](cuda/README.md) measures device memory reads separately.

## Live workspace on Windows

Double-click **Gauge.cmd** to open [the live workspace](http://127.0.0.1:4317/). Qwen runs separately at [port 8080](http://127.0.0.1:8080/). Closing the browser leaves both processes running. Use the power button next to **Open chat** to unload Qwen.

- **Overview** shows recorded speeds alongside current hardware readings. Hover, focus or tap an info icon or chart point. The recorded example generated 54.80 tokens/s at depth zero and 50.48 at 16K. Dividing those speeds gives 92.1% retained.
- **Run history** compares measured speeds at shared depths. Open one run and compare another against it. Check the engine build, model, hardware and test settings before drawing conclusions.
- **Model finder** screens GGUF variants with an approximate memory budget. Trial order is a suggestion. Accuracy and fit need testing.
- **Web tools** sends your explicit search to a public GitHub or Hugging Face index. Select public metadata to include in a local Qwen question. The model sees those records only. Check the linked sources before relying on a generated citation.
- **Cache lab** shows how prefix reuse affects reading time and total latency. [Run the experiment](lab/README.md) or load a JSON replay from `runs/replays/`. The bundled example uses Qwen4 and a simulated tool response.
- **Field guide** walks through the numbers, a code review checklist, hardware choices, agent comparisons and the [proposed upstream test](docs/upstream.md). Open `Field-guide.html` for an offline copy.

## Short review path

1. Open [the reading exercise](http://127.0.0.1:4317/#guide/read) and toggle between empty and 16K context. Match the bars to `Baseline.json` and the conversion functions in `web/data.mjs`.
2. Open [Cache lab](http://127.0.0.1:4317/#lab). Change the first word at 4K depth. Look at tokens reused before looking at time saved. Check `trialStatus` in `web/replay-data.mjs` for the contamination checks.
3. Try [the checkout exercise](http://127.0.0.1:4317/#guide/agents). Edit the five fields and run the checks. Compare your result with the local model. Find the boundary cases in `web/checkout.mjs`.
4. Read [the contribution walkthrough](http://127.0.0.1:4317/#guide/patch). Predict the four expected rows before expanding the test.

## Reproduce a test

Use the [dedicated Qwen4 launcher](qwen4/README.md) for the split 35B model. The following controls apply to 9B.

1. Finish your conversation and stop Qwen in the top bar.
2. Choose **New benchmark**, **Desktop** and **Full** with regular development apps open.
3. Save your work, close optional apps yourself and repeat under **Quiet**. Compare in Run history.
4. Reverse the order once. Look for changes larger than ordinary run-to-run variation. Restart chat from the top bar.

Quick tests depth zero. Full tests 0, 4096, 8192 and 16384 prior tokens. Each depth gets separate 512-token prefill and 128-token decode tests with three repetitions. Depth 16384 plus 512 tokens exceeds the chat preset's capacity. The benchmark allocates its own cache. Results record starting RAM and GPU memory, model hash, runtime settings and the individual measurements. Desktop profiles are self-reported. Live app names and peak memory are not stored.

## Developer setup

See [Contributing](CONTRIBUTING.md) for the minimal test matrix, how to propose a new task and what a benchmark result can establish.

Use Node.js 24 and PowerShell 7 on Windows. The launcher also detects the bundled Codex runtime. No package install is required. Put the llama.cpp Windows CUDA binaries, their DLLs and GGUF files in a sibling directory named LocalAI. Chat uses Qwen3.5-9B-Q4_K_M.gguf. Other local GGUF files are selectable for benchmarking. Model weights and new runs stay outside Git. Baseline.json is an example measured on an RTX 3060.

Run the following commands from this folder. Stop the foreground dashboard with Ctrl+C.

```powershell
node --test
node server/report.mjs Baseline.json Report.html
node server/report.mjs Baseline.json Field-guide.html --guide
node server/app.mjs
```

Report.html is a portable offline snapshot. Live controls, machine monitoring and search require the local app. The server binds to IPv4 loopback. It reads NVIDIA counters via nvidia-smi, memory via Node and a small allowlist of application names via tasklist. It never closes desktop applications.

Start reading the [HTTP routes](server/app.mjs), [Windows adapter](server/runtime.mjs), [measurement formulas](web/data.mjs), [model budgets](web/planner.mjs), [chart renderer](web/plot.mjs) or [interface](web/app.mjs). The [Inter font](web/Inter-LICENSE.txt) and [Lucide icons](web/Lucide-LICENSE.txt) are bundled locally.

## Roadmap

Test the native CLI on additional machines, extend the grading suite to multiple languages and add an independently sandboxed test-and-repair loop. Use a separate experiment for tool access, multi-agent delegation or changes in context depth. Compare each against its single-client control.

## How recommendations should work

Ask for workload, expected context, usual open applications, minimum available memory, maximum wait, download budget and whether tool use is required. Show the current hardware snapshot and let the user label it. Keep app names local and optional.

Use the [Hugging Face Hub API](https://huggingface.co/docs/hub/en/api) to index public metadata incrementally. Group variants by base checkpoint and revision. Separate open weights from license permissions. Exclude unsupported architectures, formats and incomplete shards. Account for required side files. Never execute model repository code during discovery.

Estimate memory for weights, KV and recurrent state, compute buffers and desktop headroom. Label estimates separately from measured results. Ask before large downloads. Start with three plausible candidates. Run cheap probes, discard failures and spend the remaining budget on finalists. Test one factor at a time first. Compare the fastest correct configuration with the highest pass rate within the deadline. Show uncertainty and an explicit no-fit outcome.

Use JSON while results fit in a folder. Add SQLite when model revisions, configurations, tasks and repeated trials need joins. Keep raw traces as separate files. Reuse the browser UI across OSes. Add a desktop shell only when tray controls or packaging warrant it.

## Separate engine track

Finish the four-token toy with independent Q/K/V and reference tests. Then support one small decoder checkpoint end to end. Keep weight loading, model-specific operations, KV allocation and scheduling separate. Build a CPU baseline, then a continuous batching scheduler that admits and retires requests at token boundaries. Test cancellation, block reuse and fairness with mixed prompt lengths. Profile before writing CUDA. A new checkpoint may reuse an existing architecture, while a new attention or routing operation can require runtime changes.

## Reading for design reviews

- [Cursor's harness evaluation](https://cursor.com/en-US/blog/continually-improving-agent-harness) pairs repeatable tasks with observations from actual usage.
- [Anthropic's agent evaluations](https://www.anthropic.com/research/demystifying-evals-for-ai-agents) distinguish task, trial, transcript, grader and outcome.
- [OpenAI's harness engineering](https://openai.com/index/harness-engineering/) describes isolated workspaces and observable execution.
- [llama-bench](https://github.com/ggml-org/llama.cpp/blob/master/tools/llama-bench/README.md) documents context depth and output formats.
