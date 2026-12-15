# From a coding study to a project

15 December 2026 · Reviewed Gauge `09ba6fb` and upstream documentation. No client or model launched.

## What you can do today

Gauge cannot open your project with the measured client. The [study server](../../native/src/compare.rs) stops after each block. The [runner](../../coding/runner.mjs) rejects user files on private study connections. The [old suggestion experiment](../../coding/suggest.mjs) uses two fixed ports without authentication and saves inputs, edits and logs.

For a small repair without a terminal, use [local chat](../../desktop/src/views.ts) where the desktop build runs.

1. Compare **Setup details → File identifiers** with the study. If any hash differs, Home is offering another file.
2. For an installed setup, choose **Open chat**, or **Test this model → Use this model**. Review any download offer first.
3. Type one function without credentials or private paths. Try “This drops zero. Show a replacement in a code block and a test that catches the bug.” The message limit is 4,000 characters.
4. Review the change in your editor before saving. Choose **Stop & free memory**.

[Chat](../../native/src/session.rs) has no file tools. It uses temperature 0.3 and up to 768 output tokens per reply. Neither coding client participates. The study score does not transfer.

With the [Gauge CLI](../../native/src/main.rs), `gauge studies` lists saved studies. Replace `ID` in `gauge studies --id ID` with a listed local ID. Compare `study.rows[].identity` in file order. The `local.sha256` digest covers the report.

## What the measured clients need

[Gauge’s client](../../coding/client.mjs) gives each tool an OpenAI-compatible `/v1` address inside its own [network namespace](https://github.com/containers/bubblewrap#sandboxing). The literal `local` is a dummy key. The host adapter authenticates to the [loopback server](../../native/runner/src/launch.rs). Neither tool needs your credentials or project configuration.

- **OpenCode 1.19.6** uses the [llama.cpp provider format](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/web/src/content/docs/providers.mdx#llamacpp) with `@ai-sdk/openai-compatible`, `options.baseURL` and the same `local/<id>` for `model` and `small_model`. Build gets eight steps with read, glob, grep and edit. Sharing and updates are off. [`--pure`](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/web/src/content/docs/cli.mdx#global-flags) disables external plugins. [Project settings](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/web/src/content/docs/config.mdx#precedence-order) can still override `OPENCODE_CONFIG`. [V2 changes the configuration](https://opencode.ai/docs/migrate-v1/).
- **Aider 0.86.2** gets [`OPENAI_API_BASE` and `OPENAI_API_KEY`](https://aider.chat/docs/llms/openai-compat.html) only in its child environment. It uses `--model openai/<id> --edit-format whole --map-tokens 0`, `--message` and `--read public.mjs`. [Whole-file output](https://aider.chat/docs/more/edit-formats.html) must fit the budget. Git, automatic lint and tests, shell suggestions, streaming, analytics and update checks are off. A normal launch can load [home and project credentials](https://aider.chat/docs/config/dotenv.html).

## Proposed handoff

Offer **Suggest a change** for one non-sensitive JavaScript function pasted from the user’s editor. Show the model and client, then a plain-text diff to review or discard. Never mount the project, apply edits, execute code or retain source logs.

- Require a local receipt. Take the inference lock. Recheck file hashes, runtime, client, placement, memory and current load. Keep [imports](coding-format.md) view-only. Build arguments from trusted presets, never from reports.
- Keep the private bridge and [isolated workspace](../../coding/isolate.sh). Use a fixed filename and prefix requests with “Suggest a repair.” Aider [processes `--message`](https://github.com/Aider-AI/aider/blob/v0.86.2/aider/main.py#L1040-L1054) through its [input parser](https://github.com/Aider-AI/aider/blob/v0.86.2/aider/coders/base_coder.py#L809-L860). A leading [`/` or `!` starts a command](https://github.com/Aider-AI/aider/blob/v0.86.2/aider/commands.py#L235-L236). Add [`--no-detect-urls`](https://aider.chat/docs/config/options.html).
- Match the [main study](coding-protocol.md) with 16,384 tokens of context, Q8_0 cache, eight threads, reasoning off, temperature zero and seed 42. Limit each suggestion to eight calls, 2,048 output tokens and 180 seconds. The new prompt has no public or hidden tests. Label it **Ungraded**.

Gauge’s [Ubuntu amd64 tools](../../coding/INSTALL.md) require Linux or Windows with WSL2. With host Node 24 and `GAUGE_TOOLS` set, run `node coding/study.mjs --check` from a trusted Gauge checkout to check installed versions and tokenizers offline. Offer chat separately on macOS or if tools or isolation are unavailable. Never install tools or switch clients silently.
