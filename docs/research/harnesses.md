# Which tools can use a local model?

Reviewed on 15 December 2026 UTC. The [directory](../../native/data/directory.json) records the review time in `asOf`. These are published capabilities. A local window can still send prompts to a remote service. Check the selected model, tools and any web searches separately.

**Listed** means the publisher documents a local option. **Runnable** means Gauge can start the tool on this computer. **Measured** requires a matching local result. A completed study counts even when every repair missed. The directory alone establishes only the first status.

Gauge’s [coding study](coding-protocol.md) used llama.cpp with OpenCode 1.19.6 in Build mode and Aider 0.86.2 in whole-file mode. OpenCode could make several file edits. Aider had to fit the full replacement in the reply. That difference matters when both get the same output budget. The [Windows](paired-results.md) and [Linux](linux-repairs.md) results apply only to their recorded setups. [Built-in chat](coding-use.md) has no file tools.

## Harnesses

A harness decides what to ask a model and what to do with its answer. It might read a file, suggest a change or call a tool. The provider controls where the model runs.

| Client and source | Local option and limit |
| --- | --- |
| [OpenCode](https://github.com/anomalyco/opencode) | [Build](https://opencode.ai/docs/agents/) can edit files. [Discovery](https://opencode.ai/docs/providers/) finds Ollama, LM Studio and vLLM. Discovered vLLM models start with tools off. Other compatible servers need an explicit model list. |
| [Aider](https://github.com/Aider-AI/aider) | [Ollama](https://aider.chat/docs/llms/ollama.html) or a [compatible server](https://aider.chat/docs/llms/openai-compat.html) can supply edits. The [whole format](https://aider.chat/docs/more/edit-formats.html) returns the full text even for a one-line fix. |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | [Provider settings](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/model-providers.md) give Ollama, vLLM and LM Studio examples. For Qwen3.x served by vLLM or SGLang under a name that does not start with `qwen`, specify both the context limit and thinking controls. |
| [Codex CLI](https://github.com/openai/codex) | [CLI options](https://learn.chatgpt.com/docs/developer-commands) pair `--oss` with `--local-provider ollama` or `--local-provider lmstudio`. The [Ollama guide](https://docs.ollama.com/integrations/codex) also shows cloud models and web search. |
| [Pi](https://github.com/earendil-works/pi) | The [llama.cpp router](https://docs.pi.dev/latest/llama-cpp) reads the Hugging Face cache or a chosen folder. Check the source in `/model` before downloading a second copy. Configure [other servers](https://docs.pi.dev/latest/models) in `models.json`. |
| [Goose](https://github.com/aaif-goose/goose) | [Desktop](https://goose-docs.ai/blog/2026/04/24/use-goose-with-built-in-local-inference/) can load GGUF through llama.cpp or use Ollama. Its optional [tool interpreter](https://goose-docs.ai/docs/guides/tool-shim/) needs a model too. |
| [Cline](https://github.com/cline/cline) | Set up Ollama or LM Studio through [Local Models](https://docs.cline.bot/running-models-locally/overview) in VS Code or Desktop, or `cline local` in the terminal. [Switching desktop providers](https://docs.cline.bot/usage/cline-desktop-local-models) leaves existing downloads in place. |
| [OpenHands](https://github.com/OpenHands/OpenHands) | [Local model guide](https://docs.openhands.dev/openhands/usage/llms/local-llms) covers LM Studio, Ollama, vLLM and SGLang. A Docker workspace must be able to reach the host server. |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | [Local Models](https://hermesagent.com/docs/user-guide/local-models) can link a GGUF in place and reuse a running llama-server. The desktop installer leaves out llama.cpp. A managed setup fetches the engine separately. |
| [OpenClaw](https://github.com/openclaw/openclaw) | The local [Ollama provider](https://docs.openclaw.ai/providers/ollama) uses native chat. [Adding /v1](https://docs.openclaw.ai/providers/ollama/configuration) can break tool calls. |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | DeepSeek publishes `dsh` as a developer preview. Its [Custom model API](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md) supports Chat Completions, Responses, Anthropic Messages and Gemini. Each provider uses one protocol. A DeepSeek model in another client tells us nothing about this harness. |

## Runtimes and the NVIDIA bundle

| Project | What loads the model |
| --- | --- |
| [llama.cpp](https://github.com/ggml-org/llama.cpp) | The [server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) loads GGUF and can divide work between CPU and GPU. Context and placement affect memory. |
| [Ollama](https://github.com/ollama/ollama) | Its service can [import GGUF](https://docs.ollama.com/import), including split files. The same local service can forward work to [cloud models](https://docs.ollama.com/cloud). |
| [LM Studio](https://lmstudio.ai/docs/app) | Runs llama.cpp or, on [Apple silicon](https://lmstudio.ai/docs/app/system-requirements), MLX. [`lms import`](https://lmstudio.ai/docs/cli/local-models/import) moves a file by default. Its hard-link and symbolic-link options preserve the original path without another full copy. The desktop app has no repository listed here. |
| [vLLM](https://github.com/vllm-project/vllm) | Its [server](https://docs.vllm.ai/en/stable/getting_started/quickstart/) can serve several apps. [GGUF](https://docs.vllm.ai/en/stable/features/quantization/gguf/) requires `vllm-gguf-plugin` and remains experimental. The [GPU guide](https://docs.vllm.ai/en/stable/getting_started/installation/gpu/) covers hardware requirements and WSL on Windows. |
| [MLX LM](https://github.com/ml-explore/mlx-lm) | This [language model server](https://github.com/ml-explore/mlx-lm/blob/main/mlx_lm/SERVER.md) is one application of Apple's broader [MLX framework](https://github.com/ml-explore/mlx). The entry describes the Apple silicon path. |
| [NVIDIA NemoClaw](https://github.com/NVIDIA/NemoClaw) | A [bundle](https://docs.nvidia.com/nemoclaw/v1/home) combines an agent such as OpenClaw or Hermes with [OpenShell](https://github.com/ai-openshell/openshell) for isolation. A separate [model service](https://docs.nvidia.com/nemoclaw/v1/inference) runs locally or remotely. |

NVIDIA’s [OpenClaw walkthrough](https://docs.nvidia.com/nemoclaw/v1/get-started) uses local Docker and a hosted model. A request may incur charges. The [managed llama.cpp option](https://docs.nvidia.com/nemoclaw/v1/models) expects one pinned public GGUF on a CUDA GPU. That example leaves the two-file Qwen4 setup unverified. NVIDIA’s [Windows instructions](https://docs.nvidia.com/nemoclaw/v1/prerequisites) use a Linux bundle under WSL2.

## External benchmarks

These links help interpret other people's tests. No score here can establish accuracy for a particular quantization, computer or harness.

| Source | Scope and reuse decision |
| --- | --- |
| [SWE-bench Verified](https://www.swebench.com/verified) | Fixes to real projects. Compare the same agent and release. The [evaluator](https://github.com/SWE-bench/SWE-bench) uses Docker and carries MIT terms. No separate reuse grant for the [submitted results](https://github.com/SWE-bench/experiments) was identified. |
| [Terminal-Bench](https://www.tbench.ai/) | [Harbor](https://github.com/harbor-framework/harbor) can run command-line tasks in Docker. [Release 4.1](https://github.com/harbor-framework/terminal-bench/releases) adds a CPU-only task set. The [project](https://github.com/harbor-framework/terminal-bench) uses Apache-2.0. No separate leaderboard grant was identified. |
| [LiveBench](https://livebench.ai/) | Version 2.0’s scored tasks are private. The [project terms](https://github.com/LiveBench/LiveBench) allow reuse of published results under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Credit LiveBench, link the board and license, mark any changes and preserve the release and task scope. The public demo uses different tasks and x86-64 Docker images. |
| [Berkeley Function Calling Leaderboard](https://gorilla.cs.berkeley.edu/leaderboard.html) | Separate native tool calls from text prompts. The [evaluator](https://github.com/ShishirPatil/gorilla/blob/main/berkeley-function-call-leaderboard/README.md) supports local servers. The [project](https://github.com/ShishirPatil/gorilla) uses Apache-2.0. No separate leaderboard grant was identified. |

## Source boundaries

The root software licenses for OpenCode, Pi, OpenHands, OpenClaw, DeepSeek Harness, llama.cpp, Ollama and MLX LM are MIT. [Hermes](https://github.com/NousResearch/hermes-agent/blob/main/LICENSE) adds a notice about third-party credentials to MIT. Aider, Qwen Code, Codex CLI, Goose, Cline, vLLM, NemoClaw and OpenShell use Apache-2.0. The [LM Studio app terms](https://lmstudio.ai/app-terms) cover its desktop software. Check model weights, hosted services, individual tasks and third-party results separately.

All 45 directory links returned HTTP 200 without redirects at 10:21 UTC. Run `node --test test/directory.test.mjs test/signals.test.mjs` for offline checks. On refresh, reread the relevant sections before advancing the review time. A successful HTTP response only establishes reachability.

After repeated HTTP 429s from the rendered guides, the directory links to the vLLM [v0.35.0 release](https://github.com/vllm-project/vllm/releases/tag/v0.35.0). Read the [server quickstart](https://github.com/vllm-project/vllm/blob/v0.35.0/docs/getting_started/quickstart.md), [system requirements and WSL note](https://github.com/vllm-project/vllm/blob/v0.35.0/docs/getting_started/installation/gpu.md) and [GGUF restrictions](https://github.com/vllm-project/vllm/blob/v0.35.0/docs/features/quantization/gguf.md) on 15 December 2026. The raw requirements page points to separate vendor includes. Use the rendered GPU guide above for installation steps. Check release changes before advancing the pin.
