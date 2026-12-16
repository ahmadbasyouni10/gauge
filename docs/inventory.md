# Keeping the inventory useful

The goal is to decide what to test next. A new repository can appear in search without a Gauge release. Supporting a new architecture, file format or agent protocol can still require engineering work.

## In the installed desktop app

Open **Explore → Models** and choose a task and conversation length. **All files** includes failed and untested setups. Open a file to see its source, runtime and local results. Send it to Home for a fresh estimate without starting a download.

**For you** lists files that fit and passed at least the selected chat level when you choose **Chat**. For a [specific job](research/checks.md), fitting files that passed the three-question test come first. A file with no matching test can appear with the label **One chat question** if it passed the last time chat asked that question. A skipped question gives no answer. A later chat answer cannot replace a focused result.

**Top** ranks qualifying results by writing speed with matching settings and app categories. For a focused job, it uses one chat question only if no file has a matching three-question result. Once any file has one, only full passes qualify, even if the list is empty. [Code repairs](../coding/README.md) compare solved repairs by model and tool.

**Recheck speed** keeps the passing answers visible when a previous slow sample no longer applies, for example after a driver update. It cannot supply a rank. A slow sample under the current conditions still rules out the setup. A missed answer still needs a test that covers it.

**New** uses the original release date within the last 90 UTC dates, up to the review time. **Hot** needs two counts for the same source exactly seven UTC days apart. A missing week of likes can leave an earlier dated comparison in place while stars have a more recent one. A flat or falling count is still a comparison.

Open **Sources & updates** beside the index date to check GitHub for updates. You can also opt into a check when you open Explore, at most once in 24 hours. Gauge keeps the current list still until you change views or open the index details. The [daily source review](research/freshness.md) runs separately.

**Find on Hugging Face** [asks the publisher directly](research/publishers.md). Start with a model name, an exact repository or the public lists. **New listings** and **Trending models** each have a daily check you can turn on. Each check runs when you open its list. Saved results stay in place while Gauge checks the source. If the rows change, **Show updated list** opens the new list without another request. It never searches for your local terms by itself. A file needs a known layout before Gauge can estimate memory on Home.

When a GitHub check adds a file, open the date in Explore to see the exact model and precision. Open one for its fit estimate. **Back to index** returns to that row. An addition means Gauge reviewed the file. See **Released** for the date the original came out, **GGUF repository updated** for the conversion project and **File index** for the review. Changes to a README can move the repository date.

On some unreviewed text models, [Estimate memory](research/memory.md) gives a processor-only comparison using the current context and a second check of the original settings. The result keeps the file size, expected RAM and date together. A model that exceeds a computer’s total reported memory on Home can lead to another, smaller reviewed option. It gets a fresh cost check before any transfer.

Find [`unsloth/Qwen3-0.6B-GGUF`](research/memory.md#one-table-two-counts) to see how a shared table explains two different parameter counts. Then find `Qwen/Qwen3-0.6B-GGUF`. The [review](research/reviewing.md) covers Qwen’s Q8_0 file. **Check fit on Home** gets its own estimate. **How this was estimated** includes the original settings at the commit used for the calculation. If a listing has [conflicting parts](research/memory.md#when-a-file-isnt-a-model), open the explanation above the files. A public repository may contain only an add-on, or the weight files might arrive later.

For a tool with a listed GitHub repository, open its details and choose **GitHub releases → Check GitHub**. A public project might have no stable releases. A previously observed release keeps the date of its last successful check. The check leaves installed tools and runtimes unchanged.

**Listed only** means Gauge can read the publisher’s file details but cannot plan a test of that copy. Open a size to check for a disk shortage or a separate reviewed copy. Two files with the same name, precision and rounded size can have different fingerprints. **Back to files** restores your place.

[Rigs like yours](rigs.md) compares the kind of memory, rounded capacity and recognized GPU family on this computer with the reports stored alongside the index. Each row shows the test date and whether it came from the project or a submission. Unknown devices and unusual readings stay separate. Checking a reported file opens its estimate for this computer. The reported grade can never replace a local test.

## Comparing in the earlier browser dashboard

1. Open **Home** with your everyday apps running. Choose Coding or Agents and a realistic context. Leave enough room for an editor, browser and tests.
2. In **Discover**, check two model rows and choose **Compare models**, or save them for later. For links from a post, copy the public GitHub or Hugging Face repository URL into **Save a link**. Gauge drops the path after the repository name, rejects embedded credentials and discards query parameters. A saved identifier alone is unverified.
3. Open **Saved**, select the models and choose **Compare models**. The planner inspects current public metadata. Open **Memory settings** to adjust the total download cap. Files already on disk cost zero if you include them through the local file picker.
4. **Export test plan** saves a shortlist with filenames, sources, revisions, hashes where available, settings and reasons. Inspect the model card and runtime compatibility before downloading. Gauge does not download, install or benchmark the file for you from this view.
5. Compare speed at a fixed context, then run tasks with known answers. Keep one baseline. Change one variable at a time. Repeat close results in reverse order. A short trial can eliminate a poor candidate. It rarely proves a universal winner.

## Where results come from

| List | Source | What the row means |
| --- | --- | --- |
| Home starters | Versioned examples in the [planner](../web/planner.mjs) | A starting point that works without the network |
| Models | [Hugging Face Hub API](https://huggingface.co/docs/hub/en/api) | Public ungated GGUF repositories with a text-capable task tag, including multimodal models. Fit estimates cover text inference only. |
| Coding agents and runtimes | [GitHub repository search](https://docs.github.com/en/rest/search/search#search-repositories) | Keyword matches from public repositories. A plugin or tutorial can match too |
| Saved | Local browser storage | Up to 100 links that can be exported or imported as JSON |
| Installed files | [Directory scan](../server/inventory.mjs) or your file selection | A file can be present without being compatible or executable |
| On this computer | [Local command check](../server/tools.mjs) | Looks for five known tools in LocalAI and the server's PATH without launching them or returning paths. Separate WSL distributions, virtual environments and slow or inaccessible mounts may be missed. |

Each discovery request considers up to 30 results before filtering. Search terms narrow the provider query. **Active** uses the Hub trending score or ranks GitHub repositories pushed in the last week by stars. Neither stars nor download counts enter the memory estimate. Other hubs, private projects, package registries and social bookmarks are outside this index.

A **runtime** loads a model and computes tokens. A **harness** gives a model tools, prompts, context management and a stopping rule. Changing either can change results. A GitHub match has no execution privileges. An integrated harness needs a reviewed adapter and a way to score its work. See the [coding protocol](../coding/README.md) before running an agent.

## When to measure again

| Observation | Next action |
| --- | --- |
| Model repository revision changed | Compare the selected artifacts' hashes and configuration. A model card edit alone need not trigger a full sweep. |
| GitHub push date advanced | Inspect the release notes. Retest when your installed version, settings or tool definitions change. A push can be to another branch. |
| Context, quantization or available memory changed | Recalculate fit. Recheck placement and speed if the change affects the workload. |
| Agent prompts or tool output changed | Repeat representative tasks. Track verified solves, time and tokens, then test prefix reuse separately. |
| Unknown cache layout or inaccessible config | Review metadata or inspect a local GGUF. Keep unverified candidates out of the automatic plan. |

**Check updates** requests metadata for at most five saved identifiers and stores the latest successful observation. It refreshes revision and time, leaving discovery descriptions and popularity as originally saved. Export the list first to preserve an older snapshot. GitHub reports push time. The Hub returns a commit SHA. Neither replaces the identity of a specific file or installed binary. This check does not start a benchmark.

## Freshness and failure

The [feed service](../server/feeds.mjs) shares identical concurrent searches, caches up to 32 pages for five minutes and can serve a labeled older page for up to a day after an error. Default page snapshots persist in browser storage until cleared. A last saved browser page can be older. Date labels distinguish it from live results. A custom query stays in the temporary server cache. [Revision checks](../server/revisions.mjs) cache successes for one minute. Rate limits, incomplete responses and timeouts can reduce coverage. The local dashboard and saved reports remain usable when providers fail.

Run `node server/check-providers.mjs` to check the three feeds and a public metadata request from each. The [daily workflow](../.github/workflows/providers.yml) checks these feeds and the sources used by Explore. A rate limit or service outage can also cause a check to fail.

## Code map

Follow a row through [normalization](../web/library.mjs), [discovery UI](../web/catalog.mjs), [memory estimates](discovery.md) and [trial selection](selection.md). For a new source, start with malformed, empty, rate-limited and realistic sample responses. Keep provider hosts fixed and make the data boundary explicit. A new provider should never grant a new way to execute a repository.
