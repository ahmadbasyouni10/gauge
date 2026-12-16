# Keeping Explore current

The [catalog workflow](../../.github/workflows/providers.yml) is scheduled every day at 11:17 UTC. It records public popularity counts on the separate `gauge-activity` branch. Adding a reviewed model or changing a runtime still requires a maintainer. The workflow cannot change the app’s file pins, choose a model or authorize a transfer.

## If nobody else runs Gauge

The [desktop finder](publishers.md) can ask Hugging Face about public models and GitHub about one tool release without waiting for a user submission, a new build or this workflow. Search runs on request. [New listings and Trending](listings.md) each offer a daily check when that list opens. All catalog dates belong to the source observation. A successful check of an unchanged file cannot make an old week current.

[GitHub can delay or drop scheduled runs](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule). It can also disable a schedule after 60 days of **repository inactivity** in a public repository. That clock measures repository activity. Gauge has no usage counter. The maintainer can [enable the workflow again](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows). A missed day stays missing. No automatic request tries to reconstruct it.

## Running a check

- `node --test test/signals.test.mjs` runs offline. An in-memory GitHub service exercises first publication, retries, bad inputs, concurrent changes and issue handling. The coverage test uses every reviewed row.
- `node tools/catalog/refresh.mjs --dry` checks live public metadata and compares it with the existing branch. Omitting the flag does the same thing. Local checks are anonymous and can exhaust GitHub’s shared request allowance. The separate `node server/check-providers.mjs` checks public searches in the older dashboard.
- In Actions, choose **Check catalog sources**, select **main** and check **dry** for the read-only path. Leave **dry** clear to run the same `--publish` step as the schedule. Both paths run the offline tests and the dashboard check first. A source failure makes the run fail after it reports the problem. Successful counts can still be saved.

## What the workflow observes

| Input | Check | What can change |
| --- | --- | --- |
| [models.json](../../native/data/models.json) | Read [Hub file metadata](https://huggingface.co/docs/huggingface_hub/package_reference/hf_api#huggingface_hub.HfApi.model_info) at each exact revision. Compare each remote `source` path, both byte counts and the LFS SHA-256. | A broken pin needs attention immediately. A changed repository head prompts review even when the pinned files still match. The check reads metadata only. Verification of downloaded bytes still happens locally. |
| [families.json](../../native/data/families.json) | Check each original public model identity, revision and like count. | A new family revision can change a claim. Likes describe the original model across its file variants. |
| [directory.json](../../native/data/directory.json) | Check public GitHub repository identity, availability, star count and [latest stable release](https://docs.github.com/en/rest/releases/releases#get-the-latest-release). For [Qwen Code](listings.md#which-release) check the newest stable CLI among up to 12 releases. | A new release ID or edited tag prompts review. A repository with no stable release can still have stars. An entry without a repository has no star observation. |
| Official links and pinned file listings | Send HTTPS HEAD requests to each distinct page, including the Hub revision pages Explore generates. Drop fragment identifiers. Check the Last-Modified date when available. | A failed page or changed date needs review. A successful HEAD cannot verify a particular anchor or the truth of the page. A site rebuild can change the date. |
| Public GGUF discovery | Consider the first 50 trending Hub results. Require a publisher already represented in the index, public ungated text-capable GGUF metadata, at least 20 likes and 100 downloads. Inspect at most five candidate revisions for a real GGUF file entry with LFS metadata. | Up to three unindexed repositories go into the review sample. These editorial filters limit review volume. They do not measure fit, safety or answer quality. |

## Reading the feed

The public file is [activity.json](https://raw.githubusercontent.com/ahmadbasyouni10/gauge/gauge-activity/activity.json). It exists after the first publication with a valid count. Schema 1 has an ISO UTC `asOf` timestamp and up to 35 observed UTC `days`, oldest first. Each row has a `day` in YYYY-MM-DD form, a `likes` map keyed by the original Hub source and a `stars` map keyed by the GitHub repository.

Only observed integer totals between 0 and 4,294,967,295 enter the maps. A larger total is flagged and skipped. A reported zero counts. A missing value stays absent. Retries may replace or fill counts on that same UTC day. A failed day stays missing, a run crossing UTC midnight skips the sample and an all-failed check retains the previous timestamp. Older measurements are never backfilled. Hot needs the same key on two dates exactly seven UTC days apart. One successful day cannot establish growth.

The workflow warns above 80% of the 768 KiB feed limit and refuses to replace the feed with an oversized file. Earlier commits can retain older public observations. The separate `state.json` stores comparison values and a bounded list of GGUF candidates. The app never needs it.

## Handling a review

The first observation establishes a baseline. Broken sources, limited requests and pin failures are reported immediately. Later upstream changes and new candidates share one [bot-owned issue](https://docs.github.com/en/rest/issues/issues#list-repository-issues) titled **Review catalog sources**. Ordinary changes in like and star counts do not open an issue.

Use comments for notes. The workflow owns the issue body and skips identical updates. Close the issue to acknowledge the current changes. A new change or persistent failure reopens the same issue. A temporary outage that clears with no pending changes closes automatically. Recovery keeps the last good comparison for each failed source. If the issue is ambiguous or a publication fails, inspect the run log before retrying.

On an established branch, a confirmed issue-service outage or permission refusal can still leave the activity data usable. After rechecking the branch head, the workflow can save that day’s counts beside the exact previous `state.json` blob. It still reports the failure. The next check compares against the unacknowledged state. There is no fallback on first publication, ambiguous identity, a rate limit, a request to wait or a competing edit. These failure cases use the [offline GitHub fixtures](../../test/signals.test.mjs).

## Boundaries

The source scan permits at most 450 requests in five minutes, with a ten-second request timeout, at most four requests in flight and a 2 MiB JSON response limit. The [transport](../../tools/catalog/network.mjs) permits only the reviewed public sites. A documentation redirect stays on the same HTTPS origin for at most two hops. API redirects are rejected. The Actions token goes only to GitHub’s API. Fetched descriptions, release notes, commands, attachments and model files never run.

[A hosted check](https://github.com/ahmadbasyouni10/gauge/actions/runs/49527804946) verified the 20 model files and hit rate limits on GitHub search and vLLM documentation. The separate dashboard check uses a read-only Actions token and can wait for one short GitHub search reset. The desktop and dashboard never receive this token.

The source scan stops new requests to a rate-limited host. If a source links to the live vLLM documentation, those checks take turns. One HTTP 429 on that site can spend one additional anonymous HEAD request within the original budget. Honor a valid Retry-After of at most a minute or wait one minute if absent. A malformed or longer wait, exhausted quota, second refusal or expired budget stops the check for that host.

One ordinary documentation request that times out before the headers may retry once per scan, sharing that allowance across workers. Documentation requests use anonymous HEAD. Cancel any unexpected body. All other origin, redirect, method and time limits remain in force.

Only the publication job in the original repository’s main workflow has contents and issues write access. Runs serialize. The [publisher](../../tools/catalog/publish.mjs) creates a [root commit](https://docs.github.com/en/rest/git/commits#create-a-commit) containing only the two JSON files, then uses [fast-forward-only updates](https://docs.github.com/en/rest/git/refs#update-a-reference) on that branch. A missing history file, unexpected tree, corrupt blob or competing update stops publication before a new baseline can replace known observations. The reviewed branch remains untouched.

## Evidence

On 15 December 2026 UTC the anonymous collector checked the initial 15-variant draft. All 16 remote file entries matched across nine pinned revisions, including the second Qwen4 shard whose remote and local names differ. It retrieved nine family like totals and 20 GitHub star totals, checked the release endpoint for each repository and reached 72 distinct official pages. The revised Terminal-Bench repository and links were checked separately. This local pass wrote no history. Only a merged workflow on main can publish.

At 10:45:22 UTC on 15 December 2026 the anonymous dry run checked the expanded catalog. The 19 choices include a two-part model. All 20 file entries matched the Hub metadata across 13 revisions. The collector reached 108 links, read 13 like totals and 20 star totals, and surfaced three candidate repositories. This run saved no public snapshot. The [collector](../../tools/catalog/refresh.mjs) can repeat the check while public metadata is available.

The [first hosted publication](https://github.com/ahmadbasyouni10/gauge/actions/runs/49534853183) saved [one UTC day](https://github.com/ahmadbasyouni10/gauge/commit/a01c5b39d0ec69d0668661d939f70fbc31b426ae) with all 13 like and 20 star totals. It also opened [a review](https://github.com/ahmadbasyouni10/gauge/issues/6) for three unreachable vLLM guides. At 12:06 UTC the Linux CLI loaded the current activity file alongside main revision `6d62591`. One day cannot establish a seven-day change. No earlier days were filled in.

After switching those links to the [reviewed release](harnesses.md) and checking the Azure page separately, the anonymous dry run at 12:12 UTC reached all 108 links. GitHub rate-limited the unauthenticated repository checks after four star counts. This dry run published nothing.

The [hosted dry run](https://github.com/ahmadbasyouni10/gauge/actions/runs/49544430875) at 12:52 UTC reached the vLLM sources. Azure timed out even on a one-byte GET. Replaced the blog with [Microsoft’s dated release entry](model-sources.md) and removed the special request. The [Codex options page](https://learn.chatgpt.com/docs/developer-commands) also reported a new modification time. A second review still found the local provider options for Ollama and LM Studio. A date alone cannot establish what changed.
