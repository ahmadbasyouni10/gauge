# Keeping Explore current

The [catalog workflow](../../.github/workflows/providers.yml) is scheduled every day at 11:17 UTC. It records public popularity counts on the separate `gauge-activity` branch. Adding a reviewed model or changing a runtime still requires a maintainer. The workflow cannot change the app’s file pins, choose a model or authorize a transfer.

## If nobody else runs Gauge

The [desktop finder](publishers.md) can ask Hugging Face about public models and GitHub about one tool release without waiting for a user submission, a new build or this workflow. Search runs on request. [New listings and Trending](listings.md) each offer a daily check when that list opens. On a fresh install, choose **Explore → Sources & updates → Check for updates** to read the latest reviewed list on GitHub. The checkbox there runs the same check on opening Explore. All three switches start off. All catalog dates belong to the source observation. A successful check of an unchanged file cannot make an old week current.

A published review must preserve the [download mapping](../../native/src/catalog.rs). The reader checks that the publisher paths identify the complete, ordered set. A separately named auxiliary part is accepted only when its repository, filenames, sizes, order and hashes match a set shipped with Gauge. Saved bindings keep a renamed loader or a new file ID from repurposing those bytes in another position. Retiring a file does not release its ID for reuse.

[GitHub can delay or drop scheduled runs](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule). It can also disable a schedule after 60 days of **repository inactivity** in a public repository. That clock measures repository activity. Gauge has no usage counter. The maintainer can [enable the workflow again](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows). A missed day stays missing. No automatic request tries to reconstruct it.

## Running a check

- `node --test test/signals.test.mjs test/catalog-coverage.test.mjs test/check-providers.test.mjs` runs offline. An in-memory GitHub service exercises first publication, retries, bad inputs, concurrent changes and issue handling. The coverage test uses every reviewed row.
- `node tools/catalog/refresh.mjs --dry` checks live public metadata and compares it with the existing branch. Omitting the flag does the same thing. Local checks are anonymous and can exhaust GitHub’s shared request allowance. The separate `node server/check-providers.mjs` checks public searches in the older dashboard.
- In Actions, choose **Check catalog sources**, select **main** and check **dry** for the read-only path. Leave **dry** clear to run the same `--publish` step as the schedule. Both paths run the offline tests and the dashboard check first. A source failure makes the run fail after it reports the problem. Successful counts can still be saved.

## What the workflow observes

| Input | Check | What can change |
| --- | --- | --- |
| [models.json](../../native/data/models.json) | Read [Hub file metadata](https://huggingface.co/docs/huggingface_hub/package_reference/hf_api#huggingface_hub.HfApi.model_info) at each exact revision. Compare each remote `source` path, both byte counts and the LFS SHA-256. | A broken pin needs attention immediately. A changed repository head prompts review even when the pinned files still match. The check reads metadata only. Verification of downloaded bytes still happens locally. |
| [families.json](../../native/data/families.json) | Check each original public model identity, revision and like count. | A new family revision can change a claim. Likes describe the original model across its file variants. |
| [directory.json](../../native/data/directory.json) | Check public GitHub repository identity, availability, star count and [latest stable release](https://docs.github.com/en/rest/releases/releases#get-the-latest-release). For [Qwen Code](listings.md#which-release) check the newest stable CLI among up to 12 releases. | A new release ID or edited tag prompts review. A repository with no stable release can still have stars. An entry without a repository has no star observation. |
| Official links and pinned file listings | Send HTTPS HEAD requests to each distinct page, including the Hub revision pages Explore generates. Drop fragment identifiers. Check the Last-Modified date when available. | A failed page or changed date needs review. A successful HEAD cannot verify a particular anchor or the truth of the page. A site rebuild can change the date. |
| Public GGUF discovery | Consider the first 50 trending Hub results. Require a publisher already represented in the index, public ungated text-capable GGUF metadata, at least 20 likes and 100 downloads. Inspect up to five unseen revisions for a complete file or split set with matching LFS sizes and distinct fingerprints. | Up to three unindexed repositories go into the review sample. Sidecars, incomplete uploads and invalid replies can’t mark a project as seen. These editorial filters limit review volume. They do not measure fit, safety or answer quality. |

The review scan also checks adapter tags on both the search and revision responses. An upload of only a tokenizer, vocabulary, auxiliary table or adapter is still eligible for inspection when the actual model arrives. A replay of all 19 bundled manifests on 16 December showed why this matters. Qwen4’s unusually named ngram table used to qualify by itself. Its two reviewed parts still pass the separate ordered pin check. These rules [protect future reviews](../../test/signals.test.mjs). They don’t reopen old acknowledgements automatically.

## Reading the feed

The public file is [activity.json](https://raw.githubusercontent.com/ahmadbasyouni10/gauge/gauge-activity/activity.json). It exists after the first publication with a valid count. Schema 1 has an ISO UTC `asOf` timestamp and up to 35 observed UTC `days`, oldest first. Each row has a `day` in YYYY-MM-DD form, a `likes` map keyed by the original Hub source and a `stars` map keyed by the GitHub repository.

Only observed integer totals between 0 and 4,294,967,295 enter the maps. A larger total is flagged and skipped. A reported zero counts. A missing value stays absent. Retries may replace or fill counts on that same UTC day. A failed day stays missing, a run crossing UTC midnight skips the sample and an all-failed check retains the previous timestamp. Older measurements are never backfilled. Hot needs the same key on two dates exactly seven UTC days apart. One successful day cannot establish growth.

The workflow warns above 80% of the 768 KiB feed limit and refuses to replace the feed with an oversized file. Earlier commits can retain older public observations. The separate `state.json` stores comparison values and a bounded list of GGUF candidates. The app never needs it.

The desktop and CLI keep the last good week separately for stars and likes. When the newest two dates have no matching keys for one metric, the reader searches older observations for a complete week. A flat or falling count is still a match. Gauge never selects an earlier rise in its place. An [earlier comparison](../../Inside-Will-It-Cook.html#explore/5) carries both of its own dates. A reader that has only seen one day shows no weekly result.

## Handling a review

The first observation establishes a baseline. Broken sources, limited requests and pin failures are reported immediately. Later upstream changes and new candidates share one [bot-owned issue](https://docs.github.com/en/rest/issues/issues#list-repository-issues) titled **Review catalog sources**. Ordinary changes in like and star counts do not open an issue.

Each new GGUF candidate links to the exact repository revision whose files passed the collector’s metadata checks. If the publisher moves the main branch tomorrow, the saved link still asks for the observed revision. The publisher can remove that revision. In that case keep the failed lookup visible. Never quietly substitute a newer branch tip. The previous queue stored names only. Those entries show **Revision not recorded**. See the [review example](reviewing.md#start-with-a-pinned-public-file) to inspect one specific precision.

Use comments for notes. The workflow owns the issue body and skips identical updates. Close the issue to acknowledge the current changes. A new change or persistent failure reopens the same issue. A temporary outage that clears with no pending changes closes automatically. Recovery keeps the last good comparison for each failed source. If the issue is ambiguous or a publication fails, inspect the run log before retrying.

On an established branch, a confirmed issue-service outage or permission refusal can still leave the activity data usable. After rechecking the branch head, the workflow can save that day’s counts beside the exact previous `state.json` blob. It still reports the failure. The next check compares against the unacknowledged state. There is no fallback on first publication, ambiguous identity, a rate limit, a request to wait or a competing edit. These failure cases use the [offline GitHub fixtures](../../test/signals.test.mjs).

A retry of an older run still has its original commit. Immediately before publishing a normal review or saving counts alone, [check both branch heads](../../tools/catalog/publish.mjs). If the source commit differs from main or the activity parent has changed, leave the issue and history alone. Start a new run on current main. A change between that check and a write is still possible. This guard applies to runs whose checkout includes it. In the offline regression an older retry had removed a new watch and closed its warning. With the guard it made no writes. The warning survived another 35 simulated days.

## Boundaries

The source scan permits at most 450 requests in five minutes, with a ten-second request timeout, at most four requests in flight and a 2 MiB JSON response limit. The [transport](../../tools/catalog/network.mjs) permits only the reviewed public sites. A documentation redirect stays on the same HTTPS origin for at most two hops. API redirects are rejected. The Actions token goes only to GitHub’s API. Fetched descriptions, release notes, commands, attachments and model files never run.

Each run reserves enough requests for metadata, every pinned model revision page, discovery and retries. Each documentation page can redirect twice. If the worst case exceeds the budget, the collector rotates the remaining pages by UTC day. Once the reserved work has finished, it uses leftover requests on those pages one by one. It starts a page only if it can finish even with redirects and the remaining retries. A skipped page is a reported failure and keeps its previous observation. If the essential work alone cannot fit, the scan stops before contacting the sources. A full queue holds 100 candidates. Further repositories stay eligible and the issue names the overflow.

In the [147-page exercise](../../test/signals.test.mjs), the direct path finished all 147 in 152 requests. Five candidate checks, two redirects per page and a retry took 447 requests for 146 pages. The last three requests could not cover a redirect chain plus a timeout retry. At 07:52 UTC on 16 December 2026 a live dry run of the expanded review verified all 22 file pins in 15 repositories and reached all 118 distinct pages. The upper bound was 446 requests. A dry run does not publish observations.

[A hosted check](https://github.com/ahmadbasyouni10/gauge/actions/runs/49527804946) verified the 20 model files and hit rate limits on GitHub search and vLLM documentation. The separate dashboard check uses a read-only Actions token and can wait for one short GitHub search reset. The desktop and dashboard never receive this token.

GitHub API requests ask for [version 2026-03-10](https://docs.github.com/en/rest/about-the-rest-api/api-versions). A partial JSON response can be a valid list of older releases, so the collector refuses partial responses before comparing versions. The authenticated scan reserves GitHub requests for publication when the [remaining allowance](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit) falls below 25. A rate limit, an exhausted quota or a request to wait stops publication too.

The source scan stops new requests to a rate-limited host. If a source links to the live vLLM documentation, those checks take turns. One HTTP 429 on that site can spend one additional anonymous HEAD request within the original budget. Honor a valid Retry-After of at most a minute or wait one minute if absent. A malformed or longer wait, exhausted quota, second refusal or expired budget stops the check for that host.

One ordinary documentation request that times out before the headers may retry once per scan, sharing that allowance across workers. Documentation requests use anonymous HEAD. Cancel any unexpected body. All other origin, redirect, method and time limits remain in force.

Only the publication job in the original repository’s main workflow has contents and issues write access. Runs serialize. The [publisher](../../tools/catalog/publish.mjs) creates a [root commit](https://docs.github.com/en/rest/git/commits#create-a-commit) containing only the two JSON files, then uses [fast-forward-only updates](https://docs.github.com/en/rest/git/refs#update-a-reference) on that branch. A missing history file, unexpected tree, corrupt blob or competing update stops publication before a new baseline can replace known observations. The reviewed branch remains untouched.

## Evidence

On 15 December 2026 UTC the anonymous collector checked the initial 15-variant draft. All 16 remote file entries matched across nine pinned revisions, including the second Qwen4 shard whose remote and local names differ. It retrieved nine family like totals and 20 GitHub star totals, checked the release endpoint for each repository and reached 72 distinct official pages. The revised Terminal-Bench repository and links were checked separately. This local pass wrote no history. Only a merged workflow on main can publish.

At 10:45:22 UTC on 15 December 2026 the anonymous dry run checked the expanded catalog. The 19 choices include a two-part model. All 20 file entries matched the Hub metadata across 13 revisions. The collector reached 108 links, read 13 like totals and 20 star totals, and surfaced three candidate repositories. This run saved no public snapshot. The [collector](../../tools/catalog/refresh.mjs) can repeat the check while public metadata is available.

The [first hosted publication](https://github.com/ahmadbasyouni10/gauge/actions/runs/49534853183) saved [one UTC day](https://github.com/ahmadbasyouni10/gauge/commit/a01c5b39d0ec69d0668661d939f70fbc31b426ae) with all 13 like and 20 star totals. It also opened [a review](https://github.com/ahmadbasyouni10/gauge/issues/6) for three unreachable vLLM guides. At 12:06 UTC the Linux CLI loaded the current activity file alongside main revision `6d62591`. One day cannot establish a seven-day change. No earlier days were filled in.

After switching those links to the [reviewed release](harnesses.md) and checking the Azure page separately, the anonymous dry run at 12:12 UTC reached all 108 links. GitHub rate-limited the unauthenticated repository checks after four star counts. This dry run published nothing.

The [hosted dry run](https://github.com/ahmadbasyouni10/gauge/actions/runs/49544430875) at 12:52 UTC reached the vLLM sources. Azure timed out even on a one-byte GET. Replaced the blog with [Microsoft’s dated release entry](model-sources.md) and removed the special request. The [Codex options page](https://learn.chatgpt.com/docs/developer-commands) also reported a new modification time. A second review still found the local provider options for Ollama and LM Studio. A date alone cannot establish what changed.

On 16 December at 06:44:23 UTC the anonymous dry run at `e7b16ed` verified all 20 pinned files, all 13 family like totals and 20 star totals. It reached all 108 official links without skipping any. The discovery pass found [a new GGUF repository](https://huggingface.co/unsloth/Qwen3.8-Flash-Next-GGUF). The release checks identified [Codex CLI rust-v0.178.0](https://github.com/openai/codex/releases/tag/rust-v0.178.0) and [OpenClaw v2026.12.12](https://github.com/openclaw/openclaw/releases/tag/v2026.12.12). The Qwen4 repository head changed while the two pinned parts still matched. This check read metadata only and did not publish a new day.

The Linux CLI read 19 choices on first launch. At 06:20 UTC `gauge explore --refresh` read [main at f3af8db](https://github.com/ahmadbasyouni10/gauge/commit/f3af8db6663f44ca2c9f1e2fd2255fd66a7dd166) and the 15 December public counts. Disabling the network and repeating `gauge explore` returned the same revision and check time. `gauge discover --release codex-cli --online` and a disconnected repeat without `--online` returned the same release data byte for byte.

### An installed check and a disconnected restart

The Debian package from `46fef17` ran on Ubuntu under WSL with a private profile, a virtual display and no GPU. The first recommendation with no network took 995 ms from launch in this trial. Here is the follow-up with the network available.

1. [Turn on the daily check](daily-first.png). A separate local read still returned 19 rows and no check date. Saving a preference made no request for a file.
2. Go Home and open Explore again. [The app checked GitHub](daily-github.png) at 07:05:00 UTC on 16 December 2026. The index and rig reports matched [main at 123146b](https://github.com/ahmadbasyouni10/gauge/commit/123146b74e7094ed8faaea9bbca508b402f2ed50). The latest public counts were still for 15 December.
3. Open [Hot](daily-week.png). The earliest possible week ends on 22 December. Check [Trending on Hugging Face](daily-hub.png) directly. It returned 41 public results at 07:05 UTC. The listing for [Qwen4](daily-pair.png) had moved to `6a7eea27` but both IQ3_XXS fingerprints still matched.
4. Restart with a copy of the same private app data and webview preferences, with networking disabled. The saved preference, file count, revision and last successful check all returned. [A manual retry failed](daily-offline.png). The check time stayed at 1797404700589 milliseconds since the Unix epoch both before and after the failed retry.
5. Reopen Trending. All 41 rows were still there. Opening [the same Qwen4 file](daily-saved.png) identified the failed connection and showed the last successful check. **Check fit on Home** [compared 37.3 GiB with the 15.2 GiB available to Linux](daily-quote.png). This processor-only profile had no access to the Windows GPU or its model files.

Neither run downloaded model weights or opened a model worker. The shared GitHub job, a live desktop request and a saved reading are three different things. These screenshots show actual installed data. Tests with deliberate interruptions and different weeks use controlled responses.
