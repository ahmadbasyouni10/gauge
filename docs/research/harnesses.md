# Which tools can use a local model?

Reviewed on 15 December 2026 UTC. The [directory](../../native/data/directory.json) records the review time in `asOf`. These are published capabilities. A local window can still send prompts to a remote service. Check the selected model, tools and any web searches separately.

The directory supplies descriptions and links. Gauge can mark a tool runnable when it can start it here. A measurement requires a matching local result. See the separate [coding protocol](coding-protocol.md) and [study](paired-results.md).

## Harnesses

A harness decides what to ask a model and what to do with its answer. It might read a file, suggest a change or call a tool. The provider controls where the model runs.

| Client and source | Local option and limit |
| --- | --- |
| [OpenCode](https://github.com/anomalyco/opencode) | [Provider discovery](https://opencode.ai/docs/providers/) includes Ollama, LM Studio and vLLM. Tools start disabled for models discovered through vLLM. |
| [Aider](https://github.com/Aider-AI/aider) | [Ollama](https://aider.chat/docs/llms/ollama.html) or a [compatible server](https://aider.chat/docs/llms/openai-compat.html) can supply edits. The prompt, files and reply share a context limit. |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | [Provider settings](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/model-providers.md) give Ollama, vLLM and LM Studio examples. vLLM needs parsers suited to the model for tool requests and reasoning. |
| [Codex CLI](https://github.com/openai/codex) | [CLI options](https://learn.chatgpt.com/docs/developer-commands) pair `--oss` with `--local-provider ollama` or `--local-provider lmstudio`. The [Ollama guide](https://docs.ollama.com/integrations/codex) also shows cloud models and web search. |
| [Pi](https://github.com/earendil-works/pi) | The [coding agent](https://docs.pi.dev/latest/models) can use the llama.cpp router directly. Configure other compatible servers in `models.json`. |
| [Goose](https://github.com/aaif-goose/goose) | [Desktop](https://goose-docs.ai/blog/2026/04/24/use-goose-with-built-in-local-inference/) can load GGUF through llama.cpp or use Ollama. Its optional [tool interpreter](https://goose-docs.ai/docs/guides/tool-shim/) needs a model too. |
| [Cline](https://github.com/cline/cline) | [Local Models](https://docs.cline.bot/running-models-locally/overview) supports Ollama and LM Studio. [Switching providers](https://docs.cline.bot/usage/cline-desktop-local-models) leaves existing downloads in place. |
| [OpenHands](https://github.com/OpenHands/OpenHands) | [Local model guide](https://docs.openhands.dev/openhands/usage/llms/local-llms) covers LM Studio, Ollama, vLLM and SGLang. A Docker workspace must be able to reach the host server. |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | [Local Models](https://hermesagent.com/docs/user-guide/local-models) fetches llama.cpp separately. Hermes can reuse a running llama-server or connect to a compatible endpoint. |
| [OpenClaw](https://github.com/openclaw/openclaw) | The local [Ollama provider](https://docs.openclaw.ai/providers/ollama) uses native chat. [Adding /v1](https://docs.openclaw.ai/providers/ollama/configuration) can break tool calls. |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | DeepSeek publishes `dsh` as a preview. Its [Custom model API](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md) accepts a self-hosted server and matching protocol. Using DeepSeek weights in a different client says nothing about this harness. |

## Runtimes and the NVIDIA bundle

| Project | What loads the model |
| --- | --- |
| [llama.cpp](https://github.com/ggml-org/llama.cpp) | The [server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) loads GGUF and can divide work between CPU and GPU. Context and placement affect memory. |
| [Ollama](https://github.com/ollama/ollama) | Its service can [import GGUF](https://docs.ollama.com/import), including split files. The same local service can forward work to [cloud models](https://docs.ollama.com/cloud). |
| [LM Studio](https://lmstudio.ai/docs/app) | A desktop front end for llama.cpp and, on Apple silicon, MLX. Check [system requirements](https://lmstudio.ai/docs/app/system-requirements). Its developer libraries have separate repositories. We left the desktop app's repo field empty. |
| [vLLM](https://github.com/vllm-project/vllm) | The [server](https://docs.vllm.ai/en/stable/getting_started/quickstart/) can take requests from multiple apps. The [GPU guide](https://docs.vllm.ai/en/stable/getting_started/installation/gpu/) gives hardware-specific requirements and a WSL route on Windows. |
| [MLX LM](https://github.com/ml-explore/mlx-lm) | This [language model server](https://github.com/ml-explore/mlx-lm/blob/main/mlx_lm/SERVER.md) is one application of Apple's broader [MLX framework](https://github.com/ml-explore/mlx). The entry describes the Apple silicon path. |
| [NVIDIA NemoClaw](https://github.com/NVIDIA/NemoClaw) | A [bundle](https://docs.nvidia.com/nemoclaw/v1/home) combines an agent such as OpenClaw or Hermes with the [OpenShell runtime](https://github.com/ai-openshell/openshell) for isolation. A separate [model service](https://docs.nvidia.com/nemoclaw/v1/inference) can serve open weights locally or use a hosted endpoint. [Prerequisites](https://docs.nvidia.com/nemoclaw/v1/prerequisites) depend on the deployment. |

## External benchmarks

These links help interpret other people's tests. No score here can establish accuracy for a particular quantization, computer or harness.

| Source | Scope and reuse decision |
| --- | --- |
| [SWE-bench Verified](https://www.swebench.com/verified) | Fixes to real projects. Compare the same agent and release. The [evaluator](https://github.com/SWE-bench/SWE-bench) uses Docker and carries MIT terms. No separate reuse grant for the [submitted results](https://github.com/SWE-bench/experiments) was identified. |
| [Terminal-Bench](https://www.tbench.ai/) | [Harbor](https://github.com/harbor-framework/harbor) can run command-line tasks in Docker. [Release 4.1](https://github.com/harbor-framework/terminal-bench/releases) adds a CPU-only task set. The [project](https://github.com/harbor-framework/terminal-bench) uses Apache-2.0. No separate leaderboard grant was identified. |
| [LiveBench](https://livebench.ai/) | Version 2.0's scored tasks are private. The [project terms](https://github.com/LiveBench/LiveBench) expressly allow reuse of published results under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Credit LiveBench, link the board and license, mark any changes and preserve the release and task scope. The public demo uses different tasks. |
| [Berkeley Function Calling Leaderboard](https://gorilla.cs.berkeley.edu/leaderboard.html) | Separate native tool calls from text prompts. The [evaluator](https://github.com/ShishirPatil/gorilla/blob/main/berkeley-function-call-leaderboard/README.md) supports local servers. The [project](https://github.com/ShishirPatil/gorilla) uses Apache-2.0. No separate leaderboard grant was identified. |

## Source boundaries

The root software licenses for OpenCode, Pi, OpenHands, OpenClaw, DeepSeek Harness, llama.cpp, Ollama and MLX LM are MIT. [Hermes](https://github.com/NousResearch/hermes-agent/blob/main/LICENSE) adds a notice about third-party credentials to MIT. Aider, Qwen Code, Codex CLI, Goose, Cline, vLLM, NemoClaw and OpenShell use Apache-2.0. The [LM Studio app terms](https://lmstudio.ai/app-terms) cover its desktop software. Check model weights, hosted services, individual tasks and third-party results separately.

Run `node --test test/directory.test.mjs` for offline checks. On refresh, check the source destinations and reread the relevant sections before advancing the review time. A successful HTTP response only establishes reachability.
