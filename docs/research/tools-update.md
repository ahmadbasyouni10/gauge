# Which app runs the model?

Reviewed 16 December 2026 UTC. [Gauge issue #6](https://github.com/ahmadbasyouni10/gauge/issues/6) flagged one release and six page timestamps. A timestamp alone doesn’t tell us what changed. I checked the publishers’ guides without running the clients or testing a model.

## Before repeating a test

- [Cline Desktop](https://docs.cline.bot/usage/cline-desktop-local-models) rates a model by how it fits in memory. **Use with Cline** keeps it loaded. The memory indicator below the message box lets you unload it without deleting the file. The [terminal picker](https://docs.cline.bot/cli/cli-reference) opens with `cline local`.
- [Hermes Agent](https://hermesagent.com/docs/user-guide/local-models) considers predicted speed as well as memory. It unloads managed models after 15 idle minutes. The next reply includes time to reload. **Add model file** links a GGUF in place.
- In [Pi](https://docs.pi.dev/latest/llama-cpp), `/llama` shows what the shared server has loaded. Check the source in `/model`. A preset and its cached file can appear twice with different settings.

## What the release fixed

In [OpenClaw v2026.12.12](https://github.com/openclaw/openclaw/releases/tag/v2026.12.12), local-only or signed-out Ollama setup [stopped listing an uninstalled model](https://github.com/openclaw/openclaw/pull/215171) when an installed one could call tools. Older entries can persist until you run setup again.

The directory now covers [other local servers](https://docs.openclaw.ai/gateway/local-models) too. With [managed llama.cpp](https://docs.openclaw.ai/plugins/llama-cpp), OpenClaw checks the Gateway computer’s resources and asks the model to read a temporary file with a tool. The Gateway may run on a different computer from your browser.

## What the six pages say

- [Codex CLI](https://learn.chatgpt.com/docs/developer-commands) accepts `--oss` with Ollama or LM Studio. [Ollama’s launcher](https://docs.ollama.com/integrations/codex) builds a profile with a model picker. Its web searches use Ollama’s service even with local weights.
- [Ollama imports](https://docs.ollama.com/import) preserve GGUF precision. Split files need their original names. Ollama’s [local API can also use cloud models](https://docs.ollama.com/cloud).
- [Goose’s experimental Tool Shim](https://goose-docs.ai/docs/guides/tool-shim/) needs a second model to interpret tool requests written as text. It defaults to Ollama.
- [OpenHands in Docker](https://docs.openhands.dev/openhands/usage/llms/local-llms) uses Ollama’s OpenAI-compatible `/v1` address on the host. [OpenClaw’s Ollama provider](https://docs.openclaw.ai/providers/ollama) needs the native address without `/v1`. Copying the first setting into the second can break tool calls.

I checked all 21 [directory entries](../../native/data/directory.json) against their sources. All 45 links returned HTTP 200 without redirects at 02:14 UTC. The separate GGUF candidate in issue #6 remains outside this tool review.

## What can leave this computer?

The wording pass kept the review timestamp and links. These limits come from the publishers’ guides. No client ran during this pass.

- [Ollama cloud models](https://docs.ollama.com/cloud) require an account and send prompts to Ollama, including through the local API. [Web search in the Ollama profile](https://docs.ollama.com/integrations/codex) needs sign-in even when Codex uses a local model.
- [NVIDIA’s OpenClaw tutorial](https://docs.nvidia.com/nemoclaw/v1/get-started) runs Docker locally and sends the prompt to NVIDIA Endpoints. That step uses an API key and can incur charges.
- [Berkeley’s evaluator](https://github.com/ShishirPatil/gorilla/blob/main/berkeley-function-call-leaderboard/README.md) can use a local model. Its web search category uses SerpAPI by default and needs a separate key.
