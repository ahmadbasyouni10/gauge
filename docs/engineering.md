# Choosing a local coding setup

Which model and coding client can finish a representative change while your normal apps stay open? Record the edits, tests passed, elapsed time and memory use so you can repeat the comparison after an upgrade.

## Start with the current study

In the [15 December Windows study](research/paired-results.md), Qwen4 35B A3B with OpenCode solved three of five repairs twice. It failed the other two both times. No pair passed the unattended gate. Compare that with the [separate Linux study](research/linux-repairs.md) before transferring a recommendation between systems.

The [desktop study](../coding/README.md) reads matching local receipts. The [walkthrough](../Inside-Will-It-Cook.html#coding/0) shows how the file, tool and driver must line up before a recommendation can appear. The original browser study below used an earlier suite. Its call counts, results and controls refer to that study alone.

## Follow one edit in the 13 December study

1. Read [the timeline bug](../coding/tasks/intervals/task.json) and [its existing code](../coding/tasks/intervals/fixture/ranges.mjs). Predict what happens when a short meeting fits inside a longer one. In the Gauge directory, run `node --test coding/tasks/intervals/fixture/public.mjs`. Two failures are intentional.
2. Read [the clients](../coding/client.mjs). A coding harness chooses what the model sees and how its reply changes files. Aider receives the files up front and requests complete replacements. OpenCode can request reads and edits. Neither gets a test-and-retry loop here. A tool call costs input, output and time, even if it makes no edit.
3. Read [the runner](../coding/runner.mjs). The evaluator gives each client a fresh copy, routes requests to the selected local model, caps resources and grades the resulting files. Follow one result from request counts through file changes to the public and held-out checks. A clean CLI exit alone earns no credit.
4. Open [the grader exercises](../coding/tasks/README.md). The original files already pass 17 of 45 checks. Count complete tasks first. Compare elapsed times on tasks both configurations solved. Report failed attempts and timeouts alongside that number.

## Connect the right client

### Interpreting the earlier measurements

Both clients used one llama.cpp server slot on Windows, CUDA and local WSL2 workspaces. The 9B model fit on the GPU. The larger MoE put 29 layers of experts on the CPU. The Qwen4 runtime logged 30 unused tensors in block 40, including next-token prediction tensors. We measured the loaded configuration and did not validate its logits against a reference implementation. Model family, quantization and placement change together. Treat this as an end-to-end recommendation for these files and this build.

Use the deadline control for a time-sensitive decision. Use **Where did the time go?** for the cost of completing a batch. For example, the main Qwen4 OpenCode comparison made 36 calls with 166,128 total input tokens. The server reused 120,450 and processed 45,678 fresh tokens. Aider sent 12,674 fresh tokens in ten calls. Reuse percentage alone does not measure efficiency. Only a paired cache-off control can estimate time saved.

The report limits client permissions to file operations. It cannot establish which client works better when allowed to run builds or retry using test feedback. Applications and background load can vary across trials. Reverse ordering mitigates drift but does not remove it.

### Client versions

Check `opencode --version` and `aider --version` inside the environment where you installed them. The legacy Windows launchers used `http://127.0.0.1:8080/v1` with ID `local-qwen` and [port 8081](../qwen4/README.md) with ID `local-qwen4`. Verify the running ID with `curl.exe http://127.0.0.1:8080/v1/models`, adjusting the port. The desktop app manages its own server. A WSL shell may have a different loopback interface.

| Client | What to check |
|---|---|
| [OpenCode 1.19.6](https://github.com/anomalyco/opencode/releases/tag/v1.19.6) | Gauge uses the [V1 provider format](https://opencode.ai/v1/docs/providers/) with `provider.local.npm` set to `@ai-sdk/openai-compatible` and the endpoint in `options.baseURL`. Select `local/<model-id>`. |
| [OpenCode 2](https://opencode.ai/docs/providers/) | The native shape uses `providers.local.package`, `@opencode/ai/providers/openai-compatible` and `settings.baseURL`. The [migration guide](https://opencode.ai/docs/migrate-v1/) explains which V1 settings still work. Keep the V1 file and test upgrades separately. The V2 example in `lab/` belongs to this version. |
| [Aider 0.86.2](https://github.com/Aider-AI/aider/releases/tag/v0.86.2) | Use the [OpenAI-compatible endpoint](https://aider.chat/docs/llms/openai-compat.html) and `openai/<model-id>`. The [whole-file format](https://aider.chat/docs/more/edit-formats.html) makes a small fix in a large file expensive. Retest with a diff format before choosing for large repositories. |

Check the selected endpoint before sending code. A local model can still use a client configured with remote services. Use disposable workspaces without personal credentials. Read [the isolation script](../coding/isolate.sh) before adapting it. This lab needs Linux isolation, available through WSL on the test machine.

## What should Gauge do differently?

[llmfit](https://github.com/AlexsJones/llmfit) tackles hardware matching. [llama-parameter-scout](https://github.com/LStoneyy/llama-parameter-scout) searches runtime settings. [ggufbench](https://github.com/jordimarsal/ggufbench) already evaluates agent behavior. [Local-LLM-Benchmark](https://github.com/Maximo101/Local-LLM-Benchmark) covers performance, energy and quality. A dashboard alone offers little differentiation.

**The next product test** is whether a new user can make a defensible choice without guessing which model files to download.

- **Shortlist.** Search [Hub metadata](https://huggingface.co/docs/hub/en/api), group compatible variants by revision, include all required shards and respect the download limit. Show unknown memory figures as unknown. Offer a no-fit result.
- **Verify.** Record hardware, runtime build, model hashes, cache precision and context. Probe two candidates under the same desktop conditions. Measure [reading and writing speed](https://github.com/ggml-org/llama.cpp/blob/b13171/tools/llama-bench/README.md) separately. Then run the same tasks on each harness.
- **Decide.** Reverse the order and repeat finalists on fresh tasks. If one wins only on a single task or under one memory profile, say so. Keep a configuration only if it passes the user's minimum correctness target and stays within the time and memory limits.

## Three design reviews to borrow

- [Anthropic on agent evaluation](https://www.anthropic.com/research/demystifying-evals-for-ai-agents) separates tasks, trials and outcomes. One task with nine assertions is one task. Repeat it to measure reliability.
- [OpenAI on harness engineering](https://openai.com/index/harness-engineering/) describes isolated workspaces and observable runs. Keep the patch, tool trace and independent grade together. [Its benchmark audit](https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/) gives a reason to check whether a failing test rejects a valid alternative solution.
- [Cursor on harness iteration](https://cursor.com/blog/continually-improving-agent-harness) tracks failures in actual tool use. Pick a recurring local failure, reduce it to a small fixture and rerun every candidate. Reserve separate, unseen tasks for final comparison.

## First upstream contribution

Start with [the proposed llama-bench regression check](upstream.md). At [revision 261cd49](https://github.com/ggml-org/llama.cpp/blob/261cd49cda06bcecb74380acc9c6565a22fd0a79/.github/workflows/build-cpu.yml#L120-L133), the CPU job still builds a small model. Searches for [sample arrays](https://github.com/search?q=repo%3Aggml-org%2Fllama.cpp+samples_ns&type=code) and [depth PRs](https://github.com/ggml-org/llama.cpp/pulls?q=is%3Apr+%22llama-bench%22+%22n_depth%22) found no matching automated assertion. [Issue 18722](https://github.com/ggml-org/llama.cpp/issues/18722) discusses comparable performance measurement. [PR 33254](https://github.com/ggml-org/llama.cpp/pull/33254) concerns depth snapshots.

The [local patch](llama-bench-depth.patch) checks four JSON rows and two samples per array. No upstream bug has been demonstrated. Before proposing it, recheck open work, run the current CPU workflow and confirm maintainers want the coverage. Read the [contribution rules](https://github.com/ggml-org/llama.cpp/blob/master/CONTRIBUTING.md) and [AI disclosure requirements](https://github.com/ggml-org/llama.cpp/blob/master/AGENTS.md). The review exercise is to explain how a correct-looking row could still hide an incorrectly measured depth.
