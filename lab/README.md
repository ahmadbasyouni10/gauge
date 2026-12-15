# What does a repeated prompt cost?

For measured OpenCode and Aider results, see [the separate coding study](../coding/README.md). The replay here isolates prefix reuse.

**Question.** After a coding tool returns a test log, how much time can the server save by reusing the preceding request?

## First run

Finish gaming first. Start **one** local llama.cpp server with one slot and at least 8K context. Finish any active chat before measuring. This replay replaces cached tokens in slot zero and leaves the model loaded. It uses a hardcoded arithmetic test, no private code, and executes no model output.

Double-click **Replay.cmd**. Select the active port and Quick. Or from the repository root with Node.js 24 run

```powershell
node lab/replay.mjs --dry-run
node lab/replay.mjs --port 8080 --save
node lab/replay.mjs --port 8081 --matrix --repeats 3 --save
```

The last command is an optional larger experiment for a separate server on 8081. The dry run performs no network requests. With `--save`, the summary prints to the console and raw records go to `runs/replays/`. Without it, stdout is JSON. Open replay files in Cache lab and throughput files in Run history.

## Read the experiment

To reproduce the bundled Qwen4 experiment on Windows, start PowerShell 7 in the repository root. Run `.\qwen4\Qwen4.ps1 -Action Replay -CpuExperts 29`. This uses the pinned weights with llama.cpp b13171, Q8_0 KV cache, one slot, 8,192 context tokens and reasoning disabled. Wait for port 8081. In a second terminal run `node lab/replay.mjs --port 8081 --matrix --repeats 3 --save`. Use **Cache lab → Import replay** to load the file. Press Ctrl+C in the server terminal when finished. Running other workloads during the experiment may change the results.

```text
Cold seed → replay with reuse off → grade answer and record times
Cold seed → replay with reuse on  → grade answer and record times
                                    ↓
                    compare identical replay inputs
```

Each seed requests one token with prefix reuse disabled. Each replay inserts a fixed assistant turn, then a simulated tool result as a user message. The model must answer exactly `45` for `price(6) = 6 × 7 + 3`. This isolates prompt processing from tool execution. The suite does not measure a real agent's coding ability. Turning off prefix reuse still allows KV caching within an individual generation.

Quick sends four chat requests. Matrix sends 32 per repeat across all four factors. Every second repeat reverses the off/on order.

| Factor | Controlled difference |
|---|---|
| Prefix reuse | `cache_prompt` false or true on the measured request |
| System instruction | Keep the first word or change Alpha to Beta between seed and replay |
| Log | Return the failing test alone or prepend roughly 1,024 tokens of unrelated passing tests |
| Prior depth | Add zero or roughly 4,096 tokens of synthetic code comments to both turns |

The depth and log settings are padding targets. Chat formatting and token boundaries change actual lengths. Use `cacheTokens + promptTokens` for the measured input count. [llama.cpp documents the counters and cache controls](https://github.com/ggml-org/llama.cpp/blob/b13171/tools/server/README.md).

**Read a pair in this order.**

1. Check `comparable` and `passBoth`. Missing timing fields, unexpected warm seeds, cache hits while disabled or different input sizes invalidate the comparison. Never count an incorrect output as a win.
2. Check `hit`. Zero reuse on an enabled request is possible. Without a positive control hit on a stable long prefix, investigate server support, cache eviction and competing requests before drawing conclusions.
3. Read `prefillSavedMs` and `wallSavedMs`. Both subtract the enabled time from the disabled time. A positive number means time saved. Wall time covers one complete HTTP replay including generation, excluding the seed, and can move in either direction.
4. Inspect per-request `rows` for cached, newly evaluated and generated token counts. Repeat at least three times and compare medians. Keep build, model hash, quantization, GPU placement and other desktop load consistent.

### A failure worth reproducing

A prior sweep reported 5,232 cached tokens on a 5,236-token input after a 4,150-token seed. That seed cannot account for all those hits. Disabling reuse on the seed did not isolate the next request from older prompts. The Replay preset now uses `--cache-ram 0` to disable llama.cpp’s separate RAM cache while keeping same-slot prefix reuse available. The runner records seed length and rejects hits beyond it. For this Alpha/Beta fixture it also excludes more than 32 shared header tokens when the first word changes. This conservative bound can exclude legitimate hits on templates with lengthy fixed headers. Reports without seed lengths are unverified.

## A checkout task with an independent grader

`node lab/checkout.mjs --port 8081` runs solo → reviewed → reviewed → solo. Both workflows use the same model and a two-minute deadline per attempt. Solo gets one 192-token output budget. Reviewed gets 96 tokens for the draft and another 96 in a fresh conversation to return the final edit. The reviewer receives the draft and the original issue. Both calls count toward latency. Input tokens differ by design.

The request is a small shipping policy change, graded with eight order examples and a threshold check. The runner parses only JSON. It never executes generated code. See `web/checkout.mjs` for the same grader used in the guide. The four attempts share one deterministic task, so the success rate cannot predict general coding quality.

## Compare third-party harnesses

From the repository root run `node lab/checkout.mjs --prepare`. It creates two identical fresh folders under `runs/checkout/<id>/`. Give each program access only to its own folder. These folders separate inputs but provide no OS sandbox. Run the programs in disposable workspaces without credentials or access to the parent repository. Use the same instruction in both.

> Read ISSUE.md and edit policy.json to fix the shipping bug. Only modify policy.json.

Use `node lab/checkout.mjs --grade <folder>` on each completed folder from the repository root. This grades the saved file. Inspect other changes separately. The recipes below have not been run against installed third-party clients.

For 35B use port 8081 and model ID `local-qwen4`. See [opencode.example.json](opencode.example.json) for the documented `providers` schema. On a matching release place a copy named `opencode.jsonc` in the disposable OpenCode folder. Its endpoint is local. Confirm the selected model in the server logs. For Aider use `openai/local-qwen4` and include `--no-git --read ISSUE.md` with `policy.json` as the editable file. The 9B setup below uses a different port and model ID.

For an agent comparison, fix the model and change the software that decides which files to read and tools to invoke. Start with [OpenCode](https://opencode.ai/docs/) and [Aider](https://aider.chat/docs/install.html). Install each from its official guide and record its version. Use disposable copies of the same small public fixture, isolated from credentials. Keep a hidden grader outside both copies.

- **OpenCode.** Use its [custom provider recipe](https://opencode.ai/docs/providers/#custom) with provider ID `local`, base URL `http://127.0.0.1:8080/v1` and model ID `local-qwen`. Select `local/local-qwen`. Check `opencode run --help` for the installed version's model flag and use [noninteractive run mode](https://opencode.ai/docs/cli/).
- **Aider.** In a fresh shell, set session-only `$env:OPENAI_API_BASE='http://127.0.0.1:8080/v1'` and `$env:OPENAI_API_KEY='local'`. Use [OpenAI-compatible routing](https://aider.chat/docs/llms/openai-compat.html) with [scripted mode](https://aider.chat/docs/scripting.html), for example `aider --model openai/local-qwen --message "Fix the cart total bug" cart.js`. Provide both harnesses the same initial file list. Confirm the local endpoint and model from server logs.

Run one task per fresh copy. Alternate which harness goes first. Fix wall deadline, tool access, total generation budget and starting cache conditions. Score the final repository with the same hidden tests and record failed runs, timeouts, tool calls, total tokens, cache hits and total wall time. Compare solo versus planner plus implementer separately with the same combined budget. A one-slot server serializes simultaneous model requests. This is a coordination experiment, not a concurrency benchmark.
