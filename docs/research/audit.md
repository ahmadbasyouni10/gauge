# Gauge before the desktop rebuild

**The first screen skips the decision.** It asks the reader to compare files, then sends them to a model page or a form. The strongest existing evidence sits on separate screens. Put one setup on Home, name its cost, say what was measured on this computer, and carry that exact choice from Test into Use.

[Persona findings](#what-people-run-into) · [Screen map](#screen-and-source-map) · [Module decisions](#remaining-module-decisions) · [Reproduction](#how-to-repeat-the-review)

This is a baseline review of commit `556886d` on 15 December 2026 UTC. It covers all 197 tracked files at that revision, including generated samples, launchers, tests and project files. Later builds may have changed these findings. The decisions below are recommendations. Removing a feature from the product path still requires keeping its old data readable.

## Why the tested 9B said “Untested”

The earlier speed tests were saved under **Bench**. The screenshot predates every matching run now in **Gauge** history. The two checkouts can see the same weights and still disagree about tests.

1. `server/app.mjs` lines 25, 39–42 and 168 resolve history against the running server's own root. `server/history.mjs` accepts up to 60 valid immediate child records named `result.json`, in descending folder-name order. Missing folders and invalid records silently disappear. There is no lookup in the sibling `Bench/runs` directory or nested coding studies.
2. `web/app.mjs` lines 206–236 and 939–947 load history at startup and refresh it after the browser observes a running job finish with results. Rescan refreshes machine state. A run saved by another process can go unnoticed until reload. Offline Home starts with an empty list.
3. `web/fit.mjs` lines 27–64 skip imports, records without an ID and the bundled baseline. They check a normalized filename, CPU and GPU names when present, and a CPU-only placement constraint. If the selected 8K depth is absent, the matcher falls back to empty context. It never checks the installed file hash or the full setup.
4. `web/home.mjs` lines 156 and 183 discard history for manual budgets and print “Untested” for every absent match. That text collapses several distinct situations into an inaccurate claim.

The [tracked screenshot](../dashboard.png) (`docs/dashboard.png`) was committed in `a3a93ba` at 02:08 UTC on 15 December. Its row says Q4_K_M. The three older Bench records predate that commit. All three matching Gauge records postdate it. The screenshot alone cannot identify the active server session. I reproduced the label with empty Gauge history and again by importing a real older run. The import opened a valid 58.0 tokens/s report, yet returning to Home showed “Untested.” Providing the original Bench history as local records displayed 58.0. Using the current Gauge records displayed 52.4 at empty context, or 51.5 when I selected 4K.

### Measurements recovered from local history

These are the saved 128-token generation rows for Qwen3.5-9B **Q4_K_M**, with three repetitions per row. The timestamp is the row's `test_time` in UTC. All six runs record llama.cpp build 13171, eight CPU threads, 99 requested GPU layers, the same processor and RTX 3060, and the same model SHA-256 after normalizing case. No new inference ran during this audit.

| Source | Date and time in 2026 | KV cache | Prior tokens | Measured tokens/s |
| --- | --- | --- | ---: | ---: |
| Bench Quick | Dec 13 04:07:03 | FP16 | 0 | 51.156911 |
| Bench Quick | Dec 13 19:51:24 | Q8_0 | 0 | 55.391394 |
| Bench Quick | Dec 13 23:01:18 | FP16 | 0 | 58.006282 |
| Gauge Quick | Dec 15 02:53:13 | Q8_0 | 0 | 52.477831 |
| Gauge Quick | Dec 15 02:55:48 | Q8_0 | 0 | 53.069679 |
| Gauge Custom | Dec 15 02:57:13 | Q8_0 | 0 | 52.444982 |
| Same Custom run | Dec 15 02:57:24 | Q8_0 | 4,096 | 51.478912 |

The recorded digest is `03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8`. The local file's inventory size is 5,680,522,464 bytes. I inspected its GGUF header without rehashing the current file. The Q8_0 **weights** entry has no matching result. A Q8_0 **cache** is a runtime setting for the Q4 file. The bundled `Baseline.json` also carries that digest and a full context sweep. Keep it isolated as an example on every install.

**Coding is separate evidence.** I compared all 40 attempts in `web/coding-sample.mjs` against the original four blocks in `Bench/runs/coding`. Model, client, task ID, task fingerprint, start time, calls, status and full-solve outcome agreed. On Dec 13, five tasks repeated twice yielded 0/10 full solves for the 9B with OpenCode 1.19.6 and 0/10 with Aider 0.86.2. The 35B scored 6/10 and 5/10 respectively. Failures count. A separate repair task and reused drafts stay outside the sample. I checked records without executing candidate patches.

### Fix and regression cases

- Read recognized legacy roots without moving files. Track source, completion state and row time. Deduplicate repeat imports without conflating genuine repetitions. Explain rejected or unreadable records and retain older ones beyond the current display limit.
- Verify ordered file digests and distinguish the first shard from a combined digest. Keep a historical result visible when settings or file identity remain unverified. Show its date, measured depth and the differences from the selected setup. Keep published examples and foreign imports separate.
- Test a fresh install with only Bench history, a repeated import, a renamed identical file, same-name replacement bytes, Q4 versus Q8 weights, a different device, a newer quick run beside an older measured depth, a cancelled partial queue and a disconnected rescan. Never borrow a speed or a coding verdict across an unverified match.

## What people run into

I loaded the original browser app in a disposable headless Edge 159 session on Windows with GPU acceleration disabled. The app served its real front end. I substituted machine state and progress, blocked external requests, replayed saved JSON and read the local inventory. The observations below use those fixtures unless marked as source review. They cannot establish real device performance, driver support, installer behavior or what a human using assistive technology experienced.

| Person and check | Observed friction | First change to verify |
| --- | --- | --- |
| First launch without a terminal | With no runtime or files, Home started with Gemma, “7.1 GB download,” “8.1 GiB” estimated use, “Untested” and “View file.” Benchmarks asked for Windows, PowerShell and llama-bench or a Rust CLI import. Coding reverted to General after reload. | Ship one entry point. Remember the use, explain why the setup fits and show time and download cost before testing. |
| 8 GiB Apple silicon laptop, 4 GiB free | After the 2 GiB reserve, zero candidates fit. The first three rows still promoted larger files with three “Why?” buttons. The machine suggested setting a GPU budget on unified memory. | Explain the shortfall once. Offer a smaller verified option, an estimate of how much memory to free or a concrete alternative. |
| 128 GiB Apple silicon, 100 GiB free | All six starters fit, labeled Unified. The instrument still said CPU and suggested a manual GPU budget. No evidence established Metal support or the best use of the extra memory. | Count unified memory once and report accelerator and runtime support independently. |
| AMD GPU on Linux | The NVIDIA-only collector yields no AMD counters. In the corresponding Linux fixture, Home classified the two fitting models as CPU. | Distinguish an unreadable adapter from no adapter. Gate hardware claims on a detected backend. |
| Laptop with no dedicated GPU, 9 of 16 GiB free | CPU estimates worked and the graph switched to available RAM. The manual GPU advice remained. With all memory counters missing the list vanished and the heading still said Live. | Offer a CPU path with explicit uncertainty, and an actionable missing-reading state. |
| Two different GPUs | A 4 GiB first adapter and 24 GiB second adapter produced five fits and hybrid placement for the top three. Both adapters appeared in details. Only the imported hardware JSON offered a device picker. | Select an eligible adapter explicitly. Never silently sum memory. Preserve the chosen device through launch and reporting. |
| Game still running | With Steam and Discord listed and a simulated 99% GPU load, the queue offered Start after review. A historical 9B speed stood beside a newly predicted hybrid placement. Busy only labels the run. | Wait for sustained headroom, explain why and allow cancellation. Keep measured placement and current predictions distinct. |
| Offline or behind a proxy | Blocking Discover returned “Search unavailable.” Seeding a previous unfiltered page restored a dated copy. Disconnecting during Rescan left “Live” and Benchmark above “Connection lost.” A 2021 sample also appeared live. No real proxy was configured. | Expire stale readings and actions together. Keep saved choices accessible, name the failed source and offer retry. |
| Already has files | The reader recognized the local 9B and both 35B shards. The latter showed “Manual setup” yet appeared in the queue. With the direct queue enabled and the older runner disabled, the same 9B appeared as both a download and a local file. Source review found no Ollama, LM Studio or Hub cache discovery. | Separate installed, verified and runnable states. Reuse accessible files by verified identity and check before offering a transfer. |
| CLI and JSON user | Importing a Bench result worked in Results. A two-GPU doctor fixture changed the selected budget from 2.92 to 21.48 GiB. The import instructions still mention Bench and an untracked executable location. The native binary was not built in this checkout. | Use one schema and evidence store across CLI and desktop. Return structured errors alongside human-readable recovery advice. |
| Keyboard, screen reader or color-blind user | Reaching Benchmark took 21 Tab presses with a local result and chat enabled. Enter opened a dialog without an accessible name. Escape restored focus. Route changes dropped focus to the document body. Meters had names, A/B lines use distinct strokes, and reduced motion stopped fan animation. | Move focus to the new heading, name dialogs and repeated actions, and make the main action reachable early. Pair color with labels. Verify with real assistive technology. |
| Nearly full disk, spaces or non-English names | In-memory uploads with spaces and Unicode worked for machine JSON, a saved run and a small GGUF header fixture. The planner accepted it for inspection. Source review found a manual GB cap and no general disk reservation. Only the Qwen4 script checks space before its transfer. | Check the target volume and remaining bytes, include temporary storage, preserve resumable data and test an actual full volume and non-ASCII installation path. |

### Layout measurements

- At 1366 × 768 the first Benchmark button for an installed model started at y = 594 and was 37 px high. Review trials started at y = 795. At 800, 390 and 320 px wide with a 680 px viewport height, the Home action began at y = 855, 1,048 and 1,117. The machine occupied the first narrow viewport before any decision.
- In this revision the hardware-to-queue gap was **22 px**, including at narrow widths. `web/trials.css` gives the queue a top margin and `web/workspace.css` does the same for the older runner. In Results, the saved comparisons and history panels touch. I measured a **0 px** gap.
- Dark preference still produced a pale background. The GPU label was 11 px, the thread hint about 10.8 px and the information buttons 17 px tall. The measured-speed link lacks the selected model in its accessible name. The compact type and targets are more pressing than adding further labels.

## Screen and source map

Paths in this table are relative to `web/` unless they start with another directory. The router lives in `app.mjs` lines 700–763. These are the old screens and data states, including secondary views. Rigs, a setup-specific Use screen, integrated correctness, Settings and a community submission preview were absent.

| Screen and source | What fills it, age and fallback | Decision and reason |
| --- | --- | --- |
| Frame, navigation, status, tips and dialogs · `index.html`, `app.mjs` | Five primary links, two utilities and optional chat. Visible tabs poll state every 3.2 s. Failure of the initial history request can block the whole workspace. | **Replace** the crowded frame. Use one reading edge, move focus on navigation and keep recovery visible. |
| Home · `#home`, `home.mjs` | Static six-entry catalog, scan-time budget, current telemetry and local history. The budget stays fixed until refresh, reconnect or chat change. With no connection, retry or enter memory. | **Replace** the ranked table with one explained choice. Keep the alternatives below it and show measurement scope. |
| System details, memory budget and hardware import · `home.mjs`, `machine.mjs` | Current state or a dated doctor snapshot. Invalid JSON gives a local error. Missing RAM requires entry. | **Edit** to keep diagnosis and simulation secondary. Stop silently discarding evidence when a budget changes. |
| Machine deck · `hardware.mjs`, `monitor.mjs` | A minute of samples, device-wide utilization, RAM fallback and segmented memory meters. Fan illustration follows utilization. Missing metrics show dashes. | **Edit** the drawing and graph. Drive fans from actual fan readings, age every signal, and label whether a meter shows used or free memory. |
| Discover · `#discover`, `#discover/models`, `#discover/harnesses`, `#discover/runtimes`, `catalog.mjs` | Opening a category queries the Hub or GitHub via the server. Five-minute cache, up to one day of server fallback, older dated browser copy or a search error. | **Replace** both discovery entry points with Explore. Activity, popularity and update dates cannot establish quality, compatibility or measured seven-day growth. |
| Commands and bookmarks · `#discover/tools`, `#discover/saved`, `library.mjs` | Local command scan on entry or refresh, browser-local saved identifiers, manual revision checks. An empty list offers link entry. A desktop install may have no command on the search path. | **Edit** and keep as filters and saved items. Command discovery alone cannot prove which setup runs. |
| Models, local inspection and comparison · `#models`, `#models/local/…`, `#models/compare`, `app.mjs` lines 450–603, `discovery.mjs` | Entry-time hardware and inventory, local file selection or a fresh direct Hub request. Up to five comparison IDs survive in tab storage. Missing files or selections produce a toast. Unknown architecture goes to review. | **Replace** the second search and budget form. Keep file provenance, variant explanations and plan inspection within Explore. |
| New benchmark dialog · `app.mjs` lines 417–449 and 886–902 | Home and Results launch the older Windows path with a 99-layer default. The occupied-port fixture offered Stop Qwen for an unverified listener. | **Remove** this duplicate path. Use the same safe queue for one or many trials. |
| Benchmarks, queue, plan import and review · `#benchmarks`, `workspace.mjs`, `batch.mjs` | Runtime availability selects the queue or legacy guidance. An empty inventory directs users to LocalAI. Queue review counts work but gives no time estimate. | **Replace** the default settings form with Auto. Keep explicit controls in Advanced. Check memory, disk and workload before committing the selected model. |
| Running, cancel and failure · `workspace.mjs`, `app.mjs` | While visible on Benchmarks, progress polls every 500 ms during a run. The queue can show the last message. Finished trials go to Results. No durable interrupted-job view. | **Edit** to preserve stopped, failed and partial states. Keep timed rendering cheap and distinguish file verification from actual loading. |
| Results and import · `#history`, `app.mjs` lines 382–405 and 782–811 | Local records, saved series and temporary imports. Empty history offers Benchmarks and Import. Timestamps omit year and zone. | **Edit** into Test history with explicit sources and dates. Remove ambiguous A/B defaults and duplicate primary actions. |
| Run detail, samples, settings and playback · `#overview`, `app.mjs` lines 241–381, `plot.mjs`, `playback.mjs` | Selected record, current machine panel and optional telemetry sidecar. One depth produces a point. Unusable telemetry disappears. | **Edit** to separate recorded hardware from live readings. Preserve raw trial math. Plot sampling time on the x-axis instead of equally spacing uneven samples. |
| Compare · `#compare`, `#compare/…`, `comparison-view.mjs` | Two to five selected records, common depths and measured duration. Missing selections reopen the picker. Imports recalculate summaries. | **Edit** and keep the control checks. “Matched controls” beside an offload warning needs a clearer statement of what changed. Retire the separate overview comparison dialog. |
| Example index · `#examples`, `workspace.mjs` | Six static links to archived studies and lessons. No live hardware requirement. | **Remove** as a top-level destination. Keep studies accessible from the related evidence or learning section. |
| Coding trials · `#coding`, `#coding/review`, `#coding/transfer`, `#coding/import`, `#coding/study`, `coding.mjs` | Bundled runs, imported JSON or a study embedded in an offline report. Invalid import leaves the previous report. Includes deadlines, patches, tools and held-out checks. | **Edit** so historical, imported and current results stay distinct. Lead with full solves and a concrete missed case for the selected task. |
| Cache lab · `#lab`, `replay.mjs` | Recorded prompt pairs or imported replay. Invalid or contaminated comparisons receive no credit. | **Remove** from the decision flow. Retain the experiment because cache reuse can explain repeated-prompt speed. |
| Field guide · `#guide`, `guide.mjs`, `learn.mjs` | The read, spread, code, models, agents, patch, setup, evaluate and study chapters use static reference data, a practice exercise and local checkboxes. | **Edit** into contextual lessons and the offline architecture guide. Separate teaching examples from this machine's measurements. |
| Web tools · `#research`, `app.mjs` lines 605–682 | Direct Hub or GitHub search, optional local Qwen synthesis, inline search errors. Omitted in snapshot mode. | **Remove** the third search. It cannot verify a setup and introduces a model-specific dependency. |
| Local chat and stop dialogs · `app.mjs` | Fixed alias, port and model. Running, starting, occupied and unavailable states depend on an endpoint probe. | **Replace** with Use for the exact tested setup and an owned server process. The old button targets the 9B even from a 35B report. |
| Offline report, comparison and planner · `server/report.mjs`, `Report.ps1`, `view.html` | Embedded snapshots, local scripts and licenses. Offline Home ignores embedded history. PowerShell fallback has its own two-run parser. | **Edit** the self-contained export. **Remove** the divergent fallback once legacy reports remain readable. Separate private raw exports from shareable, previewed data. |

## Remaining module decisions

The screen table covers presentation modules. Related files below share a decision and a reason. Each directory heading supplies the path prefix.

### Browser logic and assets in `web/`

| Modules | Decision and reason |
| --- | --- |
| `fit.mjs`, `planner.mjs` | **Replace** the filename join and hardcoded trial order. Extract a validated catalog and a single memory calculator. Fit currently sorts by eligibility, placement, installation and preset order before attaching speed. “Quality” uses a preset order. |
| `gguf-header.mjs`, `plan-import.mjs` | **Keep** bounded header parsing, split checks and rejection of ambiguous copies. Require digest verification before declaring equality. |
| `tournament.mjs` | **Edit** the capped, budget-aware candidate selector to use job evidence. Preserve duplicate detection and comparison diversity. |
| `data.mjs`, `comparison.mjs` | **Edit** to share strict timing validation with ingestion. Preserve paired depths, matching controls, variation warnings and suppression of unreliable rankings. |
| `coding-data.mjs`, `replay-data.mjs`, `checkout.mjs` | **Keep** independent grading, incomplete-attempt handling, cache contamination checks and the small JSON exercise. Keep each result tied to its own task. |
| `coding-sample.mjs`, `review-sample.mjs`, `transfer-sample.mjs`, `sample.mjs`, `checkout-run.mjs`, `reference.mjs` | **Edit** into explicitly dated, separately loaded examples. The startup import graph currently includes unrelated studies. Keep the originals available for compatibility. |
| `style.css`, `workspace.css`, `catalog.css`, `trials.css` | **Replace** scattered colors, sizes and per-panel spacing with shared type, gap, theme and motion rules. |
| `inter.woff2`, `Inter-LICENSE.txt`, `icons.mjs`, `Lucide-LICENSE.txt`, `mark.svg` | **Keep** local type, icon provenance, required notices and the current mark through the naming decision. |

### Local service in `server/`

| Modules | Decision and reason |
| --- | --- |
| `app.mjs` | **Replace** duplicated orchestration with a shared desktop and CLI core. Preserve loopback confinement, explicit session and origin checks, size limits and a read-only preview. |
| `history.mjs` | **Replace** checkout-scoped discovery with versioned storage and bounded legacy readers. Sort by measurement time. PowerShell and the queue name folders in different time zones. |
| `telemetry.mjs`, `trace.mjs` | **Edit** to add vendor-aware probes and honest missing values. Keep Linux memory limits, fallback counter parsing, real progress markers and optional device-wide samples every 1.5 seconds, capped at 1,200. |
| `inventory.mjs`, `installed.mjs` | **Edit** to separate file discovery from runner capability. Keep bounded traversal and header checks. Surface partial scans. The existing reader found both local 35B parts but could not estimate the `qwen4exp` cache. |
| `engine.mjs`, `series.mjs` | **Keep** the direct child process, ordered hashes, before/after file checks, sample recalculation, bounded output, cancellation and atomic per-trial save. Extend the one-server queue to a shared workload lock and durable job history. |
| `runtime.mjs`, `StopChat.ps1` | **Replace** PowerShell and Qwen assumptions. Checking a listener's path and arguments cannot prove this instance started it. Track process ownership explicitly. |
| `feeds.mjs`, `revisions.mjs`, `tools.mjs` | **Edit** feed validation, backoff, one-minute revision caching and passive command lookup into the catalog service. Keep source dates, network consent and tested capability separate. |
| `check-providers.mjs` | **Edit** the optional live checks to report source changes while preserving the last good catalog. |

### Native CLI in `native/`

| Modules | Decision and reason |
| --- | --- |
| `Cargo.toml`, `Cargo.lock`, `.gitignore`, `src/main.rs` | **Edit** into a small CLI over the shared library. Preserve doctor, plan, run, check, ingest, JSON output and refusal to overwrite existing output. |
| `src/machine.rs`, `src/model.rs` | **Edit** the explicit NVIDIA probe and shallow shard-header inspection. Keep optional readings and ordered hashes. Align identity and inventory rules with the desktop. |
| `src/process.rs`, `src/report.rs` | **Keep** bounded output, cancellation, timeout, metadata filtering and independent checks of times and rates. Reconcile schema limits and record whether a digest covers the first shard or all bytes. |
| `tests/cli.rs`, `verify.mjs` | **Keep** command fixtures and cross-reader checks. Add desktop interoperability and imported-history coverage. |
| `README.md` | **Edit** build-first instructions to prioritize the installed command and reflect verified platform support. |

### Experiments and root launchers

| Modules | Decision and reason |
| --- | --- |
| `Gauge.cmd`, `PowerShell7.cmd`, `Run.cmd`, `Run.ps1` | **Replace** the Windows-only bootstrap and second benchmark pipeline. The launcher reuses any successful history endpoint on its fixed port. Installation should find its own service and runtime. |
| `Coding.cmd`, `Suggest.cmd`, `coding/suggest.mjs` | **Remove** from the product entry points. Keep explicit experimental commands for proposing isolated edits. |
| `coding/study.mjs`, `coding/runner.mjs`, `coding/client.mjs`, `coding/isolate.sh`, `coding/bootstrap.py` | **Edit** into explicit harness adapters. Retain isolation, cold starts, budgets, version checks and reversed rounds. Linux namespaces and WSL currently constrain portability. |
| `coding/pack.mjs`, `coding/verify.mjs`, `coding/review.mjs`, `coding/audit.mjs`, `coding/audit/probe.mjs` | **Keep** fingerprinted reports, separate replay checks, paired review accounting and independent follow-up probes. Never retroactively rescore the original study with later probes. |
| `coding/tasks/` including `check.mjs`, `references.mjs`, `README.md` and all files in `csv`, `intervals`, `lru`, `pages`, `pool` and `transfer` | **Keep** every task manifest, broken starter, public test, hidden test and reference solution. Version incompatible changes. Keep the transfer task independent. |
| `coding/study.example.json`, `coding/transfer.json`, `coding/rtx3060.json`, `coding/README.md`, `coding/INSTALL.md` | **Edit** the workstation-specific configuration and instructions into reproducible, dated examples with explicit host requirements. |
| `qwen4/` including `Qwen4.cmd`, `Qwen4.ps1`, `files.json`, `README.md` | **Edit** into an experiment. Reuse pinned revisions, remaining-space checks, resumable partial files and verify-before-rename. A single named game check and optional bypass are inadequate for the general runner. |
| `lab/` including `Replay.cmd`, `replay.mjs`, `checkout.mjs`, `opencode.example.json`, `README.md` | **Remove** from ordinary installation. Preserve reproducible prompt-cache and checkout tests in the experiments area. |
| `cuda/` including `bandwidth.py`, `read_bandwidth.cu`, `requirements.txt`, `rtx3060.json`, `test_bandwidth.py`, `README.md` | **Remove** from the product distribution. Keep optional diagnostics and CPU reference tests. Synthetic bandwidth cannot establish inference speed. |

### Tests, documentation and repository files

| Modules | Decision and reason |
| --- | --- |
| All `test/*.test.mjs` files | **Keep** the existing behavior and failure fixtures. Coverage groups are listed below. Supplement them with installed-app checks and the regression cases above. |
| `Baseline.json`, `docs/BIBLE.md`, `docs/comparison.md` | **Keep** the example, product rules and explanation of matched controls. Identify the example as historical wherever displayed. |
| `README.md`, `docs/dashboard.png`, `docs/product.md`, `docs/engineering.md` | **Replace** the source-first introduction, stale screenshot and roadmap with installed-app instructions, fresh evidence and a current code trace. Preserve the previous screenshot in Git history. |
| `docs/discovery.md`, `docs/inventory.md`, `docs/selection.md` | **Edit** the calculations, source lifetimes and selection rules to track the shared catalog and runner. |
| `docs/upstream.md`, `docs/llama-bench-depth.patch` | **Keep** the reproduction and proposed upstream change as developer material. |
| `LICENSE`, `NOTICES.md`, `.gitattributes`, `.gitignore` | **Keep** licensing, line endings and exclusions for private data, weights and generated files. |
| `CONTRIBUTING.md`, `SECURITY.md`, `.github/ISSUE_TEMPLATE/bug_report.md`, `.github/ISSUE_TEMPLATE/feature_request.md`, `.github/PULL_REQUEST_TEMPLATE.md` | **Edit** to cover installed builds, privacy reviews, diagnostic redaction and the actual supported platform matrix. |
| `.github/workflows/check.yml`, `.github/workflows/providers.yml` | **Edit** to install and launch the packaged app on each platform and review validated catalog refreshes. The old provider schedule is opt-in and only checks live metadata. |

The existing Node tests group by filename stem.

- **Models and discovery** · `fit`, `planner`, `tournament`, `plan-import`, `plan-export`, `gguf-header`, `installed`, `discovery`, `diagnostics`, `library`, `feeds`, `revisions`, `tools`.
- **Measurement and display** · `dashboard`, `workspace`, `runtime`, `engine`, `series`, `data`, `comparison`, `report`, `telemetry`, `trace`, `machine`, `hardware-motion`.
- **Experiments** · `coding`, `review`, `suggest`, `lab`, `replay-view`, `checkout`.

## How to repeat the review

At the reviewed revision, run `node --test`, `node coding/tasks/check.mjs` and `node --test coding/tasks/references.mjs`. All completed locally with Node 24.24.0. The starter tasks failed their intended checks and their reference implementations passed. These checks do not run real model inference.

For the browser reproduction, serve `dashboard({ preview: true })` on an ephemeral loopback port. Intercept the state, history and progress APIs before navigation and reject runtime actions and remote traffic. Set the fixture's capabilities to match each scenario. Replay the same CPU, GPU and local inventory with empty history, then with each legacy folder read separately through `history(folder)`. Use the selected record's `rows` to verify the displayed depth and rate. Import a single record through Results and return to Home to distinguish imported evidence.

I also rendered two archived Bench HTML reports, the legacy `view.html` template and six in-memory outputs from `server/report.mjs` covering Home, a single report, a comparison, the guide, coding and a saved study. Edge displayed their initial views with external requests blocked. The test served HTML over loopback. It did not exercise local-file URL restrictions.

I opened all twelve router destinations and the discovery, planning, coding and guide subviews at desktop width. I checked the twelve top-level routes again at 800, 390 and 320 px. None overflowed the document horizontally in these fixtures. Narrow layouts still hid the main action below the fold. I inspected browser screenshots, keyboard navigation, accessibility snapshots, the recorded measurements and the tracked code. I did not run a model, start a GPU workload, install the app on a clean machine, test a physical Mac or AMD system, run a screen reader or simulate a full filesystem. Those checks remain open.
