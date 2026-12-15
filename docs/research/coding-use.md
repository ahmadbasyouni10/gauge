# Choose a coding tool and review one repair

**For a small, supervised JavaScript repair on the study PC, try Qwen4 35B A3B IQ3_XXS with OpenCode first.** For an explanation or a test idea, use Gauge’s built-in chat. Keep a person in charge of the final change.

## Why the client mattered

The [15 December 2026 comparison](paired-results.md) used one RTX 3060, three model files, two clients and five problems. Each pair tried every problem twice. The same 35B file produced different results with different tools.

| Tool | How it worked | Measured result with the 35B file |
| --- | --- | --- |
| OpenCode 1.19.6 | The Build agent could read, search and edit files in steps. | 3/5 repairs solved twice, 6/10 attempts passed. Median 27.8 s. |
| Aider 0.86.2 | The client asked for whole replacement files within the same output budget. | 2/5 repairs solved twice, 4/10 attempts passed. Median 16.2 s. |
| Built-in chat | You paste text and get a reply. There are no file tools. | Outside the comparison. No repair score. |

Aider finished sooner. One hidden pagination check separated the clients. OpenCode passed it twice and Aider missed it twice. Both solved interval merging and cache expiry in both rounds.

Queue cancellation and streamed CSV defeated both tools in both rounds. Those four misses took OpenCode 131.9 seconds. Each of its CSV attempts passed all three visible checks and only three of six hidden checks.

Every pair earned **Cooked for unattended work**. A single failed attempt is enough. Five repeated problems cannot tell you how often a tool will fix your repository. Keep the [earlier study](audit.md) and the [separate review of saved drafts](../../coding/review.mjs) out of this comparison.

## Find the losses on your computer

1. Open **Home → Coding** in the native desktop app. Gauge looks through the 20 most recent local studies for the newest controlled comparison on matching hardware. A normal launch can review it without Node or either client. If Coding is absent, [check the saved studies or run a comparison](../../coding/README.md).
2. Compare **Solved twice** (or **Every round**) with **Passes**. The first counts distinct problems solved every round. The second counts successful attempts. Median time includes failures, retries and tools. Loading and grading take extra time.
3. Select a model and client, then expand a repair. Compare the outcome and visible and hidden check counts for each completed submission. Find **Time spent on misses** below the repair list. In the recorded study, **Sync a paginated change feed** shows 7/7 hidden checks for OpenCode and 6/7 for Aider on both 35B attempts. **Model file SHA-256** identifies each shard.
4. Open **How it was tested**, or **Review the comparison** if there is no pick. Check the date, workload, runtime and limits. The [selection rule](../../native/src/coding_advice.rs) compares repeated solves first and total solves second. Shorter total time can break a tie only when the same kinds of apps are open. A remaining tie, zero solves across the study or an unverified GPU driver leaves no pick.

A qualifying [native study](../../native/src/compare.rs) needs a local receipt, at least two distinct files, both clients, the five pinned repairs and at least two rounds. The recorded setup and attempts must pass validation. A [JSON import](coding-format.md), the public example, a transfer pilot, a partial run, a review of saved drafts or a chat test can never authorize an edit. Selecting any row shows its evidence. Only the recommended pair can run a repair.

## Try one repair

Use only public or disposable text. Leave the project in your editor. This optional workflow needs Linux or Windows with WSL2 and the [isolated tools and launch commands](../../coding/INSTALL.md). Start `gauge-desktop --with-clients` followed by **exactly two absolute paths**, first to trusted host Node 24 and then to the matching release’s `coding/adapter.mjs`. That permission lasts for this launch only.

1. Choose **Home → Coding → Try one repair**. Check the model and client at the top. If you see **Review the repairs**, check the launch arguments, available files and any message about load or memory. Stop any existing local session first.
2. Keep the built-in example or enter one JavaScript function and an instruction. The limits are 4,096 and 600 UTF-8 bytes respectively. The example asks to remove only `null` and `undefined`. For a mapped setup, read the disk-loading warning before accepting it. Other apps can slow down.
3. Choose **Suggest a change**. Gauge rechecks the pick, file hashes, runtime, device, placement and available resources under the profile lock. The client gets up to eight calls, 2,048 output tokens and 180 seconds after loading. Use **Cancel edit** to stop. An unchanged file, extra file or exhausted budget gives you no suggestion.
4. On **Review the change**, read the removed and added lines. The result is **Ungraded**. For the example, `[0, false, "", null, undefined]` should become `[0, false, ""]`. **Copy suggestion** copies the entire replacement. **Discard** returns to Coding. Review the change and run your own tests before keeping it.

The [edit runner](../../coding/runner.mjs) pipes the text into one temporary `snippet.mjs` in an [isolated workspace](../../coding/isolate.sh). It mounts no project or task directory. Gauge does not run the pasted code, apply a patch, save a study log for the edit or add it to a score. A terminal transcript, a redirected reply or the clipboard can retain text you put there.

### What ran on the study PC

On 15 December 2026 the installed Windows [MSVC build](https://github.com/ahmadbasyouni10/gauge/actions/runs/49501660264) at `d7e495b` tried the example with the measured 35B and OpenCode. The CLI recorded 16.226 seconds and three calls. The desktop showed the change in **Review the change** and reported 17.5 seconds and three calls. Those times exclude verification and model loading. The server stopped. An earlier unsigned development build was blocked by Windows policy, which remained in place.

Under [Linux on WSL2](linux-repairs.md), the separate recommendation at `4d2c145` was Gemma 4 E4B with Aider. Its CLI recorded 4.588 seconds and one call after loading. The clients proposed explicit null and undefined checks. These were ungraded demonstrations, each using a temporary file. Nothing was applied to a project. The [fixed-response check](../../coding/check-edit.mjs) separately exercised both clients with scripted replies.

## Ask for an explanation in chat

On Home, check **Setup details → File identifiers** if you want the same weights. Choose **Open chat** for an available setup, or review the test offer and use the chat action on the result. Try “Why does `values.filter(Boolean)` lose zero? Show a test that catches it.” Choose **Stop & free memory** when finished.

[Local chat](../../native/src/session.rs) accepts up to 4,000 characters per message and uses temperature 0.3 with up to 768 output tokens per reply. Neither coding client participates. Its [answer checks](checks.md) measure different tasks.

## How the isolated clients connect

[Gauge’s client wrapper](../../coding/client.mjs) gives each tool an OpenAI-compatible endpoint inside its own [network namespace](https://github.com/containers/bubblewrap#sandboxing). The host adapter authenticates to Gauge’s [loopback server](../../native/runner/src/launch.rs). You supply no provider credentials. Use the pinned tools from a trusted checkout. A normal standalone client can read different settings.

- OpenCode uses the [llama.cpp provider format](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/web/src/content/docs/providers.mdx#llamacpp) with `@ai-sdk/openai-compatible`. Gauge sets the same model for both roles, limits Build to eight steps, disables sharing and updates, and passes [`--pure`](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/web/src/content/docs/cli.mdx#global-flags). For pasted code, the wrapper restricts reads and edits to the snippet and turns off the language server and formatter. See [project configuration precedence](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/web/src/content/docs/config.mdx#precedence-order) and [version 2 migration](https://opencode.ai/docs/migrate-v1/).
- Aider uses [OpenAI-compatible settings](https://aider.chat/docs/llms/openai-compat.html), [whole-file edits](https://aider.chat/docs/more/edit-formats.html) and no repository map, Git, automatic lint or tests. Study attempts get the visible tests read-only. For pasted code the wrapper uses a temporary message file, prefixes the request with “Suggest a repair.” and passes [`--no-detect-urls`](https://aider.chat/docs/config/options.html). See [message handling](https://github.com/Aider-AI/aider/blob/v0.86.2/aider/main.py#L1040-L1054), the [input parser](https://github.com/Aider-AI/aider/blob/v0.86.2/aider/coders/base_coder.py#L809-L860), [command prefixes](https://github.com/Aider-AI/aider/blob/v0.86.2/aider/commands.py#L235-L236) and [standalone settings](https://aider.chat/docs/config/dotenv.html).

See the [study protocol](coding-protocol.md), [CLI commands](../../native/src/main.rs) and [desktop controls](../../desktop/src/views.ts). The [old suggestion experiment](../../coding/suggest.mjs) saves inputs and logs separately. Keep private work out of it.
