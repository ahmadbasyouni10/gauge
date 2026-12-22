# Desktop log

## 15 December 2026 · starting point

Main at 9bff0b6 had a green [three-system build](https://github.com/ahmadbasyouni10/gauge/actions/runs/49451723197). Its old web views require Git and Node, a separate runtime, and a local folder next to the checkout. A new checkout and an earlier installation on the same PC had distinct run folders. The historical 9B row was invisible to the fresh checkout. The bundled example must not be promoted to a personal measurement.

The operator's full brief is in docs/BRIEF.md in the development checkout. It includes private device paths and is deliberately excluded from distribution. Product release order is one-click decision, instrument, task evidence, discovery, community, extras. The release gate for each is the running app. No tab for planned work.

Initial removals from the desktop scope include a homepage of model tiles, the setup form, manual GPU values on launch and separate top-level routes for model discovery and past results. Existing data and the compatibility tools remain available. The competitive review and packaging spike precede a real first-run test.

## First decision · Windows, 15 December 2026 UTC

The user can open a native Home, see one model, inspect its assumptions, test it, open a local chat and release memory. Ordinary use needs no terminal. The application starts offline and only requests the transfers shown on Home. The CLI and desktop share local discovery, a profile lock, artifact verification, the inference process and SQLite. Older JSON folders import without changes. The compatibility dashboard remains available.

Evidence from a Windows 11 development PC with an RTX 3060 and Qwen3.5 9B Q4_K_M, pinned llama.cpp b13171 CUDA.

- The new native CLI imported eight measurements from the current checkout and three from another results folder. It skipped one incomplete split-model identity. A repeat import in Ubuntu under WSL created no duplicates. The 9B measurement at the end of the earlier series was 52.444982 tokens/s, with a Q8_0 cache and unrecorded context limit.
- The Windows writing trial used F16 cache, a 4,096-token context, 45 prompt tokens and 128 generated tokens. The CLI measured 52.2677 tokens/s, 105 ms until the first token and 4.052 s to launch the server. Total command time was 13.069 s including file validation. The GPU reported 1,143 MiB before the run and 1,140 MiB afterward. [Render fixture](../desktop/spec/rtx3060.json) retains that reading and two older rows for regression tests. Test fixtures are never packaged into the application.
- In a real Tauri window, clicking **Test this model** produced 48.8 tokens/s. Opening the result for chat, submitting a question about prefill and decode, and selecting **Stop & free memory** returned to Home with 48.8 tokens/s in history and no remaining llama-server. The difference between these two trials is not an estimate of interface overhead. They were sequential trials at uncontrolled load.
- A standalone GNU Windows build reached its rendered Home and shut down in 3.57 s. An isolated install with only Windows system folders on the launch path and a fresh database did the same in 2.25 s. WebView2 was already present. Signed installation, a clean laptop without WebView2 and graphics tests on other vendors remain separate checks.
- The design review rejected the first revision over result scope, confusing transfer copy and narrow theme contrast. The revised nine captures were approved. The offline [reader](../Inside-Will-It-Cook.html) includes source-driven examples and clickable paths for a sensor and a real test. It can be checked with `node docs/guide/build.mjs --check`.

**Removal pass.** Dropped the launch questionnaire, standalone benchmark and result destinations, settings in the recommendation, weight filenames as primary actions, the generic time interval, a redundant live announcement, the desktop scrollbar at 1220 × 820 and plaintext Markdown punctuation in ordinary chat replies. The light theme and contrast use the same token system. Returned the old speed reading to its correct scope. The next gate is installed test acquisition, followed by machine placement and replay.

### Acquisition and stop checks

The second isolated Windows installation launched, rendered and exited in 2,136 ms. In a separate empty profile the installed GUI selected a pinned Qwen2.5 0.5B CPU trial, accepted the displayed offer through the test button, fetched the model and b13171 CPU runtime, verified the bytes and committed a 128-token result. The CLI read it back. The 15.663 s wall time includes downloads, launch and shutdown on this connection. This is an installation check with an explicit CPU choice, not the default recommendation for this machine.

Some repeats stopped before loading. A diagnostic build distinguished a busy reading during cold window startup from a model failure. A detected game still stops the launch immediately. High GPU use alone now triggers up to three additional samples, 500 ms apart, and never admits work without a quiet reading. Reproduced the transient, sustained and game cases in the sensor tests. The compatibility CLI benchmark now uses the same profile lock. Windows Code Integrity event 3077 stopped the subsequent unsigned desktop build on this host before the app executed. The previous installed runs do not certify that binary. The installation path is exercised again in native CI.

## Inspect, replay, explain · 15 December 2026 UTC

**Inspect memory** quotes the displayed file again. It keeps the baseline still while the user moves layers. **Live** refreshes sensor readings. Shared-memory machines have a single vessel. Only the driver can animate the fan. A changed memory budget on Home can withdraw an offer. It cannot silently choose a new download. The desktop pauses heavy drawing during measurement. Open **Replay test** on a recorded result or use **Setup details → Run X-ray** on an installed file.

- An isolated Windows installation rendered Home and shut down in 2.942 s with only system folders on PATH. This was the revised build at af95730. WebView2 was present. Earlier unsigned probes were blocked by Windows policy. No policy was changed.
- The [offload sweep](research/local-splits.md) covered the CPU, partial GPU placement and all 33 layers requested. [Recording](research/observer.md) cost 0.47% of generation speed in the paired study of c01b231. A separate [installed display test](research/cadence.md) measured 164.950 callbacks/s in the revised focused desktop window. These numbers have different denominators and builds.
- [Real X-ray runs](research/xray-view.md) included a 9B CUDA graph and a 0.5B CPU graph. In the installed Windows window, the first 9B lookup dimensions changed from 4,096 × 6 × 1 × 1 to 4,096 × 1 × 1 × 1 between passes. Decode position 1,302 was a view with a zero dimension. The viewer preserves that empty output. It cannot identify the executing device from the result buffer.
- The [solver](research/fluid.md) was tuned with the hidden controls and recorded after rapid reversals. The design review rejected a clipped spill, excessive heat ripples and jumping readouts. The revised recording passed review. Eight simulated machines exercised alternate layouts. The 92 °C profile is a simulation. A second review found stale setup actions, old bubbles after a rewind and a line across a lost sensor reading. Replayed each with [delayed bridge responses and canvas checks](../desktop/spec/transitions.spec.mjs).

**Removal pass.** Removed the periodic wave, speculative speed outside the measured range, duplicated buffer labels and off-screen progress messages during file changes. Dropped false estimates from short generations and contradicted placements. A pending offer cannot start X-ray. The next gate is correctness on the exact setup and a controlled task comparison. Speed alone still earns no top verdict.

## Prove the answer · 15 December 2026 UTC

One Home action now fetches the file if needed and runs a writing sample plus [Quick, Standard or Deep checks](research/checks.md). A failure wins over speed. An older Deep failure survives a shorter pass. The history sheet returns the exact reviewed file to Home for a new quote. A changed hash withdraws the action. The [verdict rules](research/verdict.md) document the thresholds.

- The [Windows install](https://github.com/ahmadbasyouni10/gauge/actions/runs/49501660264) reached its first recommendation and exited in 2.122 s on the development PC. Its [five Deep trials](research/windows-checks.md) all stopped on misses. The installed GUI then offered Qwen3.5 2B Q4_K_M and downloaded 1,280,835,840 bytes after acceptance. It wrote 164.5 tokens/s, missed the word-position question and earned Cooked. [Linux trials](research/chat-results.md) are separate. A temporary diagnostic replayed public prompts to distinguish a wrong count from a valid answer wrapped in a code fence. The replay changed the explanations only.
- The [Windows study](research/paired-results.md) ran 60 attempts. Qwen4 35B A3B IQ3_XXS with OpenCode solved three of five repairs twice. [Linux](research/linux-repairs.md) tried 80 attempts with other files. Gemma 4 E4B with Aider led that set with two repairs solved twice. No pairing earned unattended use. Each local comparison picked its own best measured pair. The installed Windows client returned a [reviewable suggestion](research/coding-use.md) in a separate trial. That suggestion is ungraded.
- A reviewer rejected an ambiguous saved file and a moving priority control. The revised views keep the precision on screen from selection through test or edit and the controls on one baseline. The three edit stages now identify the active client. A disconnect, an explicitly cancelled edit and a confirmed shutdown have different outcomes.
- The [Windows package check](https://github.com/ahmadbasyouni10/gauge/actions/runs/49505298796) exercised a bundled CPU runtime, a real Start menu shortcut, a move from the previous installer layout and downgrade refusal. This hosted VM has developer tools installed. See [what CI can establish](research/ci.md).
- In the [automatic CPU trial](https://github.com/ahmadbasyouni10/gauge/actions/runs/49505884576), Home chose Qwen3.5 4B and the installed app completed a download and test with no numeric input. The separate offline first launch took 3.328 seconds including shutdown.

**Removal pass.** Removed an inaccurate retry cost, uninterruptible Cancel, open-ended edit message, deep failures hidden by newer Quick runs and a recommendation after every available choice missed. History only offers a file when its recorded identity matches a current choice. The next question is which alternatives have usable evidence for this computer.

## Compare before downloading · 15 December 2026 UTC

[Explore](inventory.md) runs a local fit check before showing the list. **All files** puts local choices first, including failures. **For you** explains why a task passed even when the file missed other questions. **Top** compares like writing trials or the best measured coding tool for each file with a pass. **New** dates the original release. **Hot** needs two actual observations seven UTC days apart. The [live source check](research/freshness.md) verified the metadata of all 20 file entries in the 19 choices.

- Installed the package from `3b43f11` in an isolated Ubuntu user space under WSL2 with a fresh profile, no external network and software rendering. The installed app opened Explore, selected Qwen2.5 0.5B and returned to the test action with a fresh Auto quote. Launch through exit took 778 ms. The separate captured window showed 17 estimated fits and no measurements. This was a local installation check, separate from hosted CI.
- With the GPU visible, the [2B run](research/chat-results.md) passed JSON extraction but failed the full trial. The three [4B variants](research/precision.md) had matching attempted answers by grade. [Layer sizes](research/layout.md) place the 9B device buffers within the rounding of the loader’s report. Cache and workspace remain estimates.
- Replayed Rust results through the desktop renderer at 320 to 1,220 px and opened the installed WebKit view at 1,220 px. The design pass caught a missing budget, repeated verdicts and a shortfall that compared free memory with installed capacity. Added free and total together, a task-specific explanation and the number missed.
- A second review found that interrupted copies could consume the space needed for recovery. The [split guard](../native/src/library/staging.rs) checks parts together and again before launch. [Recovery](../native/src/library/workspace.rs) runs under the job lease before quoting space. Unidentified files survive. Unix checks detect an observed change but cannot prevent future writes.
- In two separate CLI processes, a sparse two-part cache fixture quoted zero temporary bytes for same-volume links and 37,298,401,760 bytes for a forced copy. Neither setting could pass the memory check on the guest. No fixture bytes were loaded. Separate calls refused an old quote and a missing download approval.

**Removal pass.** Cut the blanket download switch, repeated grade in the list, duplicate repair link when no pair qualifies, estimates that ignored copying and any implicit claim that a fresh project is ready to run. Next, compare only reviewed public records with enough evidence to describe a similar machine.

## Compare other computers · 15 December 2026 UTC

[Explore merged](https://github.com/ahmadbasyouni10/gauge/pull/4) after the installed checks on [Windows, macOS and Ubuntu](https://github.com/ahmadbasyouni10/gauge/actions/runs/49525137593) passed. The [first hosted catalog check](https://github.com/ahmadbasyouni10/gauge/actions/runs/49527804946) hit GitHub search and documentation rate limits. The next run uses an isolated read-only provider session and a bounded wait. No missing observation becomes a zero.

[Rigs like yours](rigs.md) compares the five existing [Windows measurements](research/windows-checks.md) without counting them as community submissions. A 9B report shows three of five attempts passed, two missed and one skipped. Opening the exact file checks the current computer’s settings. With no local match, the installed CPU view kept the five GPU trials separate.

- Review caught source relabeling, a retired file hiding unrelated results, the 500-record boundary and inconsistent timing. The preview now uses one checked history lookup and compares the recorded arrival and first token. A stale or cancelled preview cannot supply a different test’s payload.
- The design review rejected the clipped identity on the first preview. The second showed the selected model, precision, date, level and speed at 320 and 1,220 px. The local action follows the misses. Added distinct text for a change of conversation length.
- An installed Ubuntu run exposed a missing Tauri capability that the browser adapter could not detect. The [permission check](../desktop/spec/capabilities.spec.mjs) now compares compiled calls, the command manifest, native registration and main-window permissions. Reinstalled the Debian package from `98aa03a` in an isolated Ubuntu user space under WSL2. First offers in two fresh profiles took 890 ms and 677 ms. A separate offline Explore round trip took 750 ms including shutdown.
- In an isolated Xvfb session with a copy of one recorded Linux 2B result, selected **Preview my result → Copy report**. The GTK clipboard matched all 527 bytes from the installed CLI. No submission or test of posting on GitHub. The [offline Rigs walkthrough](../Inside-Will-It-Cook.html#rigs/0) explains the data flow.
- Extended the [package checks](research/ci.md) to record the first enabled offer and exercise the installed Windows shortcut with the developer tools off PATH. [Retail Windows](NEEDS-AHMAD.md) still needs a separate machine.

**Removal pass.** Dropped repeated limits in identical rows. Kept the submission outside the app. No new top-level destination or imported local grade. Next, test what changes with normal apps open while holding the file and settings steady.

## Test with other apps open · 15 December 2026 UTC

[Rigs merged](https://github.com/ahmadbasyouni10/gauge/pull/5) after the [three installed builds](https://github.com/ahmadbasyouni10/gauge/actions/runs/49530798890) passed. Its [main build](https://github.com/ahmadbasyouni10/gauge/actions/runs/49534390338) also passed. The [first catalog observation](research/freshness.md) saved 13 like totals and 20 star totals and opened [issue 6](https://github.com/ahmadbasyouni10/gauge/issues/6). The Linux CLI loaded the new history. A single day cannot supply the Hot view.

The app now compares saved writing tests with different groups of programs open. **Compare open apps** on Home explains the first run. The same link in a result finds a compatible test or offers a repeat. Review the current memory and transfer cost before pressing the test button again. The [interactive guide](../Inside-Will-It-Cook.html#activity/0) follows the readings, SQLite selection and consent.

- On the [same 9B file](research/apps.md) in Ubuntu under WSL2, median writing speeds with and without a one-thread encode were 54.80 and 54.87 tokens/s. Both project to 9.1 seconds for 500 tokens after loading. All eight trials missed the instruction. The Windows browser was outside the Linux process scan.
- Reviewed timing and setup differences, approvals, missing drivers, mixed app readings, seven-day boundaries and changing memory. An independent review found that the closest test could displace the selected baseline. The saved ID now survives closing and reopening. A missing baseline gives no replacement. The app rechecks capacity before offering a repeat and before a transfer.
- The design review rejected an ambiguous test level and a missing-reading state that claimed detection. The expired comparison now separates the action from the explanation. An inspection of the rendered spacing led to a permanent check.
- The Windows packaging check now routes the optional CPU trial through the original per-user shortcut. [Its test protocol](research/ci.md) distinguishes the first offer, saved result, separate offline launch and installer checks.

**Removal pass.** Removed an old timing tie-break that favored a file when the app readings could not be compared. Removed repeat instructions for stale tests and an action that could only produce the same refusal. No speed ranking on an unknown CUDA driver. No process list, app management, new tab or synthetic illustration of slowdown.

### The wait before a reply

On this PC the entire 9B Quick test under WSL2 took a median 61.710 seconds reading from Windows and 11.710 seconds from Linux storage. Median writing was 53.13 and 53.26 tokens/s, respectively. The [separate storage comparison](research/storage.md) used a single temporary verified copy and four fresh server launches per location. Released the temporary copy and verified the Windows original was still there. No VM memory changes, automatic duplication or performance claim for native Windows. Open the [writing-time explanation](../Inside-Will-It-Cook.html#activity/4) for the two timers.

### Installed comparison

The [comparison build](https://github.com/ahmadbasyouni10/gauge/pull/7) at `d32d0a3` took 925 and 713 ms to the first offer with two empty Ubuntu profiles in a separate desktop under WSL2. Offline Explore returned to Home and exited in 778 ms. From a copy of the two Linux GPU trials in that CPU-only installation, the saved comparison showed the RTX 3060, the Quick level and 9.1 seconds in both columns. Selecting the repeat correctly failed on the unavailable GPU. Earlier builds clipped the recovery action. Retested **Use Auto on Home** in the installed window. It returned a CPU offer and did not start a download.

## Save one result · 15 December 2026 UTC

From a saved test or a pair in Coding, open **Kitchen ticket** under **Measured setup**. Inspect the [real PNG](research/kitchen-ticket.png) from the [second Linux trial](research/apps.md). The [offline walkthrough](../Inside-Will-It-Cook.html#ticket/0) connects the selected database row to the pixels and the final write.

The [comparison changes](https://github.com/ahmadbasyouni10/gauge/pull/7) merged after the three hosted installations passed. Local Windows Application Control refused that unsigned installer. The [separate Windows measurement](research/apps.md#windows-with-a-browser-open) used the earlier installed build. A browser was present for all eight runs. Sorted medians were 53.68 tokens/s without the added encoder and 53.56 with it. Check the groups directly in [the verification code](../test/app-conditions.test.mjs).

- Installed the Ubuntu package from `50aa387` under WSL2 in an isolated software-rendered display. Opened a copy of an actual RTX 3060 trial with no access to that GPU. The native dialog produced a 1,080 × 1,572 RGB image. Its SHA-256 is `d55f93155f1325fb0f1608b9df98288c2ebbb9610654f25ee0d36a7aa9caaf99`. The header, image data and end marker all passed CRC checks. Cancel wrote no ticket. Accepting Replace on a disposable file kept its original bytes and asked for another name.
- The first coding design failed independent review. It showed total attempts without saying how many different repairs passed every round. Added both counts and the rule for unattended work. Replaced the jagged preview, tested keyboard scrolling at 320 px, fixed a moving Back button and repeated the comparison against the reference screens. The final preview kept approval. The coding and narrow layout checks used fixtures.
- Rejected joined or conflicting shard fields before import. Tests keep the Node, PowerShell and Rust file formats distinct. Existing SQLite rows lack the original split fields. Only the original source report can establish them.
- A separate navigation check found a ticket worked in Coding but did nothing from the same pair in Explore. Open the record from the study in view. Reproduced with no matching study on Home, then checked that Back returns to the same pair even after a preview error.
- The hosted catalog check found a [release link timeout](research/freshness.md). Switched to Microsoft’s own release entry. The daily scan still flags changes for review.

**Removed** the one-byte Azure request, generic handling of save conflicts, fixed-position scroll instruction and blanket Windows filename restrictions on Unix. Kept exporting inside the record. No new top-level page, extra permission to choose a path programmatically, posting service or tracking.

Next, explain an actual failed setup alongside its supporting evidence.

## Understand a failed setup · 15 December 2026 UTC

Open Explore → Benchmarks → The Burnt Pile. See why one faster writer failed a calendar repair and compare the later result with its changed settings. In the [offline guide](../Inside-Will-It-Cook.html#coding/2), expand the grader and follow it into the actual edits. The [decision](DECISIONS.md#one-failed-setup-is-enough-for-a-page) gives the denominator and what the example can prove.

- Verified the original writing time and token count from each of 102 calls. With OpenCode, Qwen3.5 9B wrote 51.8 tokens/s and solved 0 of 10 attempts. Qwen4 35B A3B wrote 35.4 tokens/s and solved 6 of 10. With Aider, the same files wrote 53.5 and 35.6 tokens/s and solved 0 and 5 of 10 respectively. A later study had a different outcome and no per-call writing times in its public summary.
- Installed the Ubuntu package from `cb65853` in a clean offline profile under WSL2 with software rendering and no GPU access. Opened the study, inspected the calendar and the later counts, then confirmed Test history still showed “Nothing on the stove.” These are the project’s Windows observations. The app read no submissions from the network.
- Independent design review rejected a split client name, numbers too close together and the misleading suggestion that one hidden test explained every loss. Grouped by client on narrow screens, kept space between readings at every checked size from 320 to 960 px, named the two models and repeated the review. Confirmed the original two sort fragments and per-check outcomes. Keyboard navigation returns to the same search.

**Removed** the second section selector on the narrow study page, a truncated search prompt and the implied explanation for every loss. Kept the article inside Benchmarks. No separate destination, combined score or local leaderboard entry.

Next, address interruptions after a worker starts, remaining disk space on retry, recovery from a bad copy and which result to use when a person asks about one answer.

## Recovery without replacing user files · 15 December 2026 UTC

- [Installed Ubuntu trial and screenshot](research/recovery.md). Interrupted a real CPU writing test in an isolated desktop with a synthetic game process. No grade or lock survived. The uninterrupted repeat wrote 35.5 tokens/s. Interrupting chat kept the real partial reply and the unsent draft. The server exited in 0.49 s in that run. The signal came from inside the test namespace.
- A damaged engine led to a separate 23 MiB maximum offer for the engine alone. A cached archive completed the offline repair. Qwen3.5 2B wrote 34.6 tokens/s and missed one check. The original 63 files were unchanged. The next recommendation found the repair with zero download bytes. Reopened the offer with `8bb051a` and confirmed its earlier failure was visible before spending anything.
- A separate review caught a focus hazard and a crowded repair notice. Removed the restart action on a game signal and the false Send affordance during shutdown. Gave a preserved draft its own focus and kept Enter from discarding it. Checked wrapping at 320 px, cost rounding, arrow and Enter navigation, nested lists and a cut-off code block with inert markup. An older speed reading no longer implies changed settings when the engine is unknown.
- Dropped redundant engine lookup methods. The [offline guide](../Inside-Will-It-Cook.html#test/1) follows the costs and the interrupted worker. An independent replay found an incorrect hard-coded count when all three opening answers failed. Both the local and shared views now count the actual misses.

Next, let a person reach a specific question even when the chat test stops early. Keep that evidence separate from the overall chat recommendation.

## Choosing a test by the job · 15 December 2026 UTC

- Ran [two rounds in opposite order](research/tasks.md) with five files on the RTX 3060 under WSL2. Same Q4_K_M precision, engine, context and GPU placement. All 20 sets of pass flags repeated. Qwen3.5 2B passed all JSON and tool-request examples but missed the ordered pair of codes. The 4B passed every lookup and missed two extractions. Only the 9B cleared all three jobs. Every file missed all arithmetic questions. The [offline guide](../Inside-Will-It-Cook.html#concepts/jobs) lets readers change the file and the question.
- The [installed Ubuntu app](research/tasks.png) ran without network or GPU access in a separate profile. The JSON result and earlier chat failure stayed separate. Started a [fresh JSON conversation](research/tasks-chat.png), stopped it, checked the process and lock, then confirmed the tool result could lead straight to the offline directory.
- Reviewed the first offer, narrow result, conflicting history, alternative files and shared report. Replaced an action that led from a tool test into a text-only chat. Removed the duplicate test-depth picker for focused jobs, redundant pass labels and numbering without the name and date of a test. Checked the shared preview, saved choice, placement and launches delayed past Cancel.

Next, use the speed differences when two installed files pass the same checks. Balanced still preferred the 9B for JSON in this study, even though the 2B matched its answers and wrote more than three times as fast.

## Why this file · 15 December 2026 UTC

- Replayed the [job study](research/tasks.md) through the CLI and an installed Ubuntu build at `8b02496`. It detected the RTX 3060 under WSL2, offline, using an isolated copy of the 40 trials. Changing jobs on [Home](desktop.png) picked the 2B for JSON and tool requests and the 4B for record lookup. All five tested files had missed arithmetic, so it offered a different file to test. No job ran or downloaded while switching.
- Opened [the deciding measurements](research/choice.png). JSON examples passed on both files. The 2B wrote 171.1 tokens/s against 53.6 on the 9B. Opened the separate 9B answer record at 15:10 UTC, which retains its original 53.2 tokens/s. The newer speed came from the same 128-token writing exercise in the 15:11 lookup test. First offer on a separate fresh profile without a GPU took 987 ms.
- Rechecked the release and the narrow view after the design review. Removed a repeated grade, fixed a clipped disclosure and separated changed settings from a check of a different job. Exercised changed drivers, old failures, the extra-app reserve and the first-download reversal on simulated low-memory machines. [Planning rules](research/placement.md) and the [offline guide](../Inside-Will-It-Cook.html) include the new ordering.

Next, check how the machine shows heat, placement and measured memory during a real run. Keep the live monitor cheap.

## What the GPU did · 15 December 2026 UTC

- [Installed Ubuntu replay](research/energy.png) at `91e7919`. The 9B writing exercise took 2.55 s of a 30.02 s recording. The [driver counter](research/energy.md) rose by 403,159 mJ. The final reading was 58 °C and 169.8 W. The energy rate includes the prompt and other GPU work. The two 2B observations differed by 16.8%, so no energy ranking.
- Repeated the [paired study](research/observer.md) with the energy recorder, game check and UI polling under WSL. The desktop wrote 53.197 tokens/s and the CLI 53.201. Both 95% bounds stayed within 1%. This window used software rendering. Keep the earlier installed Windows result separate.
- Tested the installed Ubuntu package offline with fresh profiles and a copy of two historical recordings. First offers took 991 and 749 ms, or 745 ms on the Explore route. Seeking from start to finish twice changed the card in the displayed window each time. [WebKit now checks the visible pixels](../packaging/linux/replay.py). [The latest Windows Edge slider sweep](research/cadence.md) stayed under 6.3 ms between callbacks during 121 changes. The recorded video and timing trials ran separately.
- Reviewed the narrow preview and replay. Put both reserve shortages in the same units, separated loading from writing, and identified the exact precision. Removed two causes of the hitch, stale peak readings, a redundant zero, and frame-by-frame clock announcements. The [guide](../Inside-Will-It-Cook.html#conversation/0) follows a successful test into local chat.

Next, fix the handoff when a test fails and when a person pastes a long note. Show exactly what the current file can still do before offering another download.

## Keep the installed file in reach · 15 December 2026 UTC

- In the [installed Ubuntu app](research/handoff.md), the 2B missed one instruction check. Reviewed that copy instead of spending another 5.3 GiB, asked a real question and received 5 for the difference between 9 am and 2 pm. A 4,602-character draft stayed intact. Observed both an explicit stop and a real ten-minute shutdown. The server exited, the lock was free and only the test was saved.
- Reproduced the missing 9B on two paths. Newer measurements pushed a speed-only import off the visible page. Importing inside Explore also left the current search unchanged. Fixed both, retained the file and date, and kept the imported sample out of answer rankings.
- The design review separated the file that failed from the new offer, restored a clear date at 320 px and removed an unusable suggestion to send an oversized draft. Reviewed the recovery screens after fixing their stop action. The [screen gallery](review/README.md) identifies simulated computer profiles and shared views. Keyboard checks used Edge’s accessibility tree and visible focus. No live screen reader was involved.
- A new reader followed [the offline guide](../Inside-Will-It-Cook.html#review/4) to the precise memory-error branch, made an isolated one-line change and opened the resulting screen in Edge. The reader had to infer the verification commands. Added the commands and a narrow browser check, and exposed the click handler and grade cutoffs in the walkthrough.

Next, check engine compatibility before a model transfer, especially when a graphics driver or library is missing.

## Check the engine first · 16 December 2026 UTC

- In the [installed Ubuntu app](research/driver.md) the RTX 3060 reported 42 °C while the engine could not find it. Stopped before requesting the 5.3 GiB download. A second click priced the same Qwen3.5 9B on the processor. No weights moved. No test entered history.
- With the driver library missing altogether, Auto found the installed 2B and CPU engine. The app wrote 35.06 and 31.97 tokens/s in two separate runs. It missed the same instruction both times. A working engine alone earns no passing grade.
- The [walkthrough](../Inside-Will-It-Cook.html#test/0) follows the device check and the fresh cost check. Review also exposed an unconfirmed layer count reported as a mismatch and simulated fan readings attributed to the driver. Corrected both. Removed duplicated grades, an extra Windows engine download and a retry label that led home.
- The installed Ubuntu package from `b24270f` opened offline with a fresh profile and reached its first offer in 742 ms on this WSL host. This was an isolated launch with software rendering. The [Windows checks](research/ci.md) now exercise the actual Start menu link separately. A retail PC without developer tools remains a [separate check](NEEDS-AHMAD.md#3-try-it-on-a-clean-windows-pc).

Next, let someone find files and tool updates directly from publishers even if the project stops receiving updates. Keep the last successful observation available offline and keep a new listing separate from a local test.

## Ask the source directly · 16 December 2026 UTC

- With no submissions or account, the [installed Ubuntu app](research/publishers.md) found a Qwen3.5 0.8B precision outside the reviewed index. Downloaded 508,104,960 bytes once, checked the hash and header and ran it on the CPU. Quick chat missed two answers at 72.25 tokens/s and missed the same two at 75.06 offline. Both servers exited. No other file from this study was downloaded.
- [Explore counted zero](research/publishers.md) on the first offline review. The faulty count included only reviewed files. On reopening the original profile without a network, [the corrected list](research/publisher-compare.png) counted one additional file, one measured and two missed checks. **Check alternatives** led the next offer. The offline listing kept its original check time.
- The CLI checked 13 exact Hugging Face revisions. Nineteen choices were already reviewed. Another 100 qualified for a memory estimate, 124 were listed only. Rechecked the 119 offers offline against their prices, precision and hashes. A [live alternative at a different publisher](research/publisher-alternative.png) stayed distinct from the reviewed file at the same precision. The installed app also [read a GitHub release](research/publisher-release.png) without installing it.
- The design review separated the search actions, put missed checks on the closed row and aligned the Linux controls. Removed duplicate search routes and the narrower Setup count. Fixed separate issues with an overlapping click after navigation, an offline search, mixed date zones, renamed shards, old driver speeds and a task pass hiding failed chat checks. The [offline guide](../Inside-Will-It-Cook.html#explore/6) follows a public result to a private test. Automatic selection still requires reviewed metadata.

Next, compare the cache charged to each memory pool with the loader’s own readings during partial offload. A file that fits with every layer on the graphics card can have a different limit when the processor owns some attention blocks.

## Follow the conversation across devices · 16 December 2026 UTC

- Compared the estimate with [16 actual loads](research/cache-sources.md) on the RTX 3060 under Ubuntu in WSL. The [offload lesson](../Inside-Will-It-Cook.html#concepts/offload) uses the same planner as Home. Move from 1 to 2 to 16 layers on the 9B. Only attention blocks move their part of the KV cache.
- A [separate offline trial](research/cache-trial.json) at 16 layers reached 13.55 tokens/s and missed the fourth-word instruction. Reopened the profile in the installed Ubuntu app without a network or GPU. At 30.71 seconds the [saved replay](research/cache-replay.png) showed 64 MiB of KV on each side and the original recurrent state readings. No new server or test appeared.
- On a fresh profile, the installed build from `66a68b7` opened offline, offered a file in 769 ms and priced the file chosen in Explore. Design review caught a Windows case where loading was the limit. Fixed the explanation before the action at 320 px. Removed a duplicate warning and the second version of Auto’s calculation.

Next, make older tests reachable as history grows. Explain when the same file already missed a question under other settings, without applying that result to a different computer.

## Reach the first test again · 16 December 2026 UTC

- The [installed Ubuntu app](research/history.md) opened the original [16-layer recording](research/history-replay.png) from page 14 with no network or GPU. A disposable copy of the database held one real test and 520 labeled rows for navigation. The CLI returned every ID once in order. Returning from the recording [restored keyboard focus](research/history-focus.png) on the real test.
- The [processor offer](research/history-home.png) named the earlier GPU and its missed question. An unchanged file can keep the link even when the old speed cannot predict the next test. The [guide](../Inside-Will-It-Cook.html#system/7) follows the paths through storage.
- Removed the 500-row browsing limit, duplicate instructions and a broken link after an unavailable replay. The design review caught a missing job label, inconsistent times and two GPU placements with the same caption. A fresh offline profile opened its first offer in 780 ms on this Linux build.

Next, make a changed publisher revision understandable. A person finding a new upload should be able to tell which files changed and which earlier ones still have reviews.

## Follow the publisher · 16 December 2026 UTC

- The installed Ubuntu app showed [new repositories](research/hub-created.png) within minutes of creation. The [live check and disconnected repeat](research/listings.md) restored both public lists and kept the provider dates. The two Qwen4 files matched at a changed commit. A fresh offline Linux profile on build 604c359 reached its first offer in 1,074 ms.
- The Linux CLI matched 130 processor estimates to publisher metadata across 13 reviews with the network and GPU removed. This included 11 newly recognized choices. A separate live check put the smallest complete DeepSeek set at 232,979,612,925 bytes. The desktop and daily collector both picked the Qwen Code command-line version published on 15 December.
- Removed an unintended submission path, mixed cache dates, an eviction conflict, draft add-ons and two ambiguous file labels. Design review asked for the creation time, a specific split confirmation and a clear fit action. The [guide](../Inside-Will-It-Cook.html#explore/6) follows the code and its failure paths.

Next, improve the [memory refusal](research/hub-too-large.png). A repeated check cannot make a 37.3 GiB budget possible on a computer with 15.2 GiB installed.

## Estimate memory for a new file · 16 December 2026 UTC

- The [live and disconnected checks](research/memory.md) covered 60 complete sets across three public repositories. Two more listings lacked matching evidence. No weights were fetched. The [installed Ubuntu app](research/memory-hub.png) checked all 24 files in one repository and showed [the calculation](research/memory-calculation.png). A failed request [kept the original dates](research/memory-restored.png). A fresh offline profile reached its first recommendation in 1,090 ms.
- With 15.2 GiB visible to Linux, [a processor setup needing 37.3 GiB](research/memory-capacity.png) led to a [smaller choice and its cost](research/memory-next.png). A second click at the same location 163 ms later did not start a download. The [guide](../Inside-Will-It-Cook.html#explore/6) explains how the two settings checks work.
- Removed the impossible retry, an overstatement of physical capacity, an icon crossing the header and the trip to the bottom of a 24-file list to find the math.

Next, keep discovery useful through a missed daily check. Separate an earlier week of observations from a current week and explain which upstream sources are still reachable.

## Stay current without submissions · 16 December 2026 UTC

- The [installed app](research/freshness.md#an-installed-check-and-a-disconnected-restart) checked GitHub at 07:05 UTC and retrieved [41 public results](research/daily-hub.png) directly from Hugging Face. After disconnecting both sources and restarting, the last good check and all 41 results were still available. Both [Qwen4 files](research/daily-saved.png) matched the reviewed pair. Home [priced that pair](research/daily-quote.png) again without transferring anything. A separate offline first run on Ubuntu took 995 ms to show a recommendation.
- The collector checked 20 pinned files and reached 108 official links. The first observation can support a weekly comparison on 22 December at the earliest. A missed day can leave a previous full week. The [guide](../Inside-Will-It-Cook.html#explore/3) follows a public update to the screen.
- Removed an accidental daily opt-in, rows moving during a check, incomplete uploads marked as seen, obsolete API requests and an ambiguous split mapping. Design review caught two dates moving after a failed retry and an unclear interruption label. The revised [successful](research/daily-github.png) and [offline](research/daily-offline.png) readings share a baseline.

Next, investigate the two parameter counts for Qwen3 0.6B. A publisher can report an extra copy of the table used to read and write tokens. Check whether the original settings can account for every parameter before offering a memory estimate.

## Explain a new file before anyone runs it · 16 December 2026 UTC

- At 07:37 UTC, [six live Hub checks](research/memory.md#one-table-two-counts) produced byte-identical replies on disconnected reads. The new Qwen3 calculation covered 49 sets across three conversions. One had a 155,582,464-parameter difference, exactly the size of the shared vocabulary table. The settings are linked at the original commit. These are processor estimates. No inference ran.
- The installed Ubuntu build `51ccc48` on WSL gave a fresh offline recommendation in 941 ms. I checked [one file](research/tied-fit.png), opened [the calculation](research/tied-table.png) and [restarted offline](research/tied-offline.png). The 07:40 listing and 07:41 settings kept their own dates. The same build separated [three conflicting split sets](research/flash-conflicts.png) from ten complete ones and explained an [adapter tag](research/adapter-warning.png).
- Removed stale offers after switching app versions, including an already verified file. A replay of the 19 bundled setups caught an auxiliary table that used to count as a new complete model. The reviewed pair still verifies. Design review also caught a misleading one-byte disk shortage hidden by rounding. The [guide](../Inside-Will-It-Cook.html#explore/7) follows the checks.

Next, reduce the distance between a public listing and a reviewed option. Verify that a person with the previous installation can receive the reviewed data through GitHub without changing the app. Keep the hardware tests and the results of other computers separate.

## From a public listing to Home · 16 December 2026 UTC

- The [07:52 UTC check](research/freshness.md) verified 22 file pins and reached 118 pages. The index covers 15 original models and 21 choices. The two new Q8_0 choices have directory evidence and memory estimates. They have no measurements.
- [Offline package upgrade](research/reviewing.md#restart-with-a-newer-bundled-index) on Ubuntu under WSL. Both saved file listings became selectable, the personal file stayed installed and the earlier failed test remained readable. I kept two prior packages for a live index-only comparison.
- Design review rejected the success message. About this index now names the exact additions and opens the same detail view. I checked the 320 px retry, keyboard focus, a longer update, and a lookup begun on either side of a daily check. Removed duplicate work, an outdated listing, an assumption about the number of reviewed files and unnecessary skips when a source responds directly. [Walk through the handoff](../Inside-Will-It-Cook.html#explore/3).

Next, verify the published revision with the older installation. Keep the discovery bot’s candidate tied to the precise version it observed, even if the publisher changes the default branch before someone reviews it.

## Keep a candidate review reproducible · 16 December 2026 UTC

- The maintainer can use an immutable link from the existing review issue. [Four live checks](research/reviewing.md#start-with-a-pinned-public-file) at 08:17 UTC reconstructed two reviewed and two unreviewed conversions from GGUF listings and original settings, without requesting tensors. One 0.6B conversion differed from another by just 1,056 bytes.
- A [withdrawal exercise](../native/src/index/publisher/tests/precision.rs) with local replies took one file from a personal choice to a full review, removed the review and reopened the database. Fresh and saved listings left the unrelated precision available. Restoring the exact review restored the original choice. The installed Ubuntu build at `b92dc88` opened offline in WSL, returned the two new processor quotes and retained the prior failed test.
- Cut a second metadata path for estimates, stale personal offers, moving links for new candidates and confusing equal totals with inconsistent parameter breakdowns. No new desktop destination or runtime dependency. The [guide](../Inside-Will-It-Cook.html#explore/0) shows where the maintainer and discovery checks meet.

Next, constrain a live installation check to the exact small CPU model, runtime and test. Check the rendered verdict as well as the stored run. Keep the live index upgrade independent of the package test.

## Prove the installation and the update separately · 16 December 2026 UTC

- [The same app](research/reviewing.md#same-app-new-choices) loaded 21 reviews from GitHub after starting with 19. I checked the older interface, the clickable additions and **Check fit on Home** from a new Hugging Face listing. After restarting with no network it kept the last successful time for each source, the model on disk and the earlier failed test. No new weights.
- [First use](research/ci.md#a-local-run-without-the-network) in Ubuntu under WSL. The disconnected package with no runtime failed cleanly before writing a grade. With a verified engine and model already on disk, the ordinary app reached a real **Cooked** result. Its 83.9 tokens/s writing sample didn’t rescue three missed checks. **Check alternatives** suggested a different file and the old one remained available.
- Removed the forced first choice and the Chat button shortcut in the installation test. A missed answer, stale session, hidden speed or swapped file can’t pass unnoticed. The [learning page](../Inside-Will-It-Cook.html#test/2) follows the request. The new hosted Windows path checks a restricted role at setup as well as launch. A clean consumer PC remains a separate check.

Next, follow two upstream requests that finish out of order. Keep the order of the visible list stable while letting a newly opened publisher page use the current decision.

## Show which answer and which update mattered · 16 December 2026 UTC

- An explicit lookup can interrupt a daily check. If GitHub already saved a new review, the next Hugging Face listing sees it. Two automatic checks take turns. An offline regression caught a retry of an old collector closing a current warning. The fix preserved it through [35 simulated days](research/freshness.md#handling-a-review).
- In a browser test with 512 MiB of free disk, even the smallest public file needed another 62 MiB. That warning used to disappear when two files fit the RAM budget. It now appears with the hardware date, before and after the estimate. A one-byte shortage stayed visible six simulated months later.
- The [09:00 UTC test](research/checks.md#one-fast-answer-and-three-mistakes) failed all three questions. I checked the explanations, followed the next file and opened [the same trial on a later build](research/checks.md#open-the-same-record-on-a-later-build). The review removed repeated automatic requests, an unlabeled date control, generic hints for two identifiable errors and the speed-first reading on a failed trial.

Next, record a short demo that a person can repeat and check the learning page with a first-time reader.

## Follow a real test and its limits · 16 December 2026 UTC

- A 45-second demo, since replaced by [the film](launch/README.md). The installed Linux app under WSL2 moved the estimated split for two files on the RTX 3060 and ran the 9B only. The 9B wrote 52.7 tokens/s during recording, then returned the wrong word. The [three launch drafts](launch/posts.md) stay drafts.
- A [first reader](../Inside-Will-It-Cook.html) working from the HTML added a check for an extra shard to a separate Rust checkout. I ran the focused archive import test there. The guide now distinguishes a shorter pass from a timestamp conflict and follows a failed reply without treating a waiting message as model text.
- [The same saved result](research/checks.md#copy-an-answer-and-free-memory) survived an offline chat with the new Linux package. Keyboard selection copied the reply only. The test row was unchanged after Stop. [Windows PowerShell 5.1](research/ci.md#the-ordinary-shortcut) launched the installed shortcut under a restricted token in hosted CI. Its first enabled action took 1.821 seconds. This leaves a clean retail machine to verify.
- [Hugging Face changed a Qwen4 listing](research/listings.md#a-change-during-the-test) six minutes before a live check. Gauge matched the same two reviewed parts. An unrelated documentation page timed out. We tested slower page requests separately from the API and exercised a full [catalog review queue](research/freshness.md#handling-a-review) across a simulated year. No new model download.
- Removed repeated download instructions, the stale forward-pass action after a game opens and a delay that hid a successful import behind a failed recommendation request. The changed files, test names and dated results stay visible in their own views.

Next, run the complete installer and review the updated screens with fresh operators. Keep the first-time Windows hardware and signing limits in [NEEDS-AHMAD](NEEDS-AHMAD.md).

## Find a specific file and check its sources · 16 December 2026 UTC

- The [11:05 UTC read](research/freshness.md#with-no-community-submissions) checked the metadata for 22 model parts and 118 links. A Qwen4 publisher changed its listing while the two reviewed parts still matched. The independent 40-day exercise uses simulated upstream changes and no real community reports.
- Explore can find a file on disk by its exact name or a part’s digest. I checked local matches, missed searches and new Hugging Face results at 320 px. A new answer no longer lands below a short window. A keyboard user can stay on the same section while a folder is checked.
- The [first GPU step](research/layout.md#one-slider-step-on-vulkan) on a reviewed 9B file costs 795.72 MiB before the allowances. I checked the one-byte boundary on a simulated Vulkan device, then inspected the requested placement, shared memory and no-sensor views. No physical AMD or Apple claim.
- Removed overly broad precision matches, duplicate screenshots, the implied measurement when no sensor responded and a stale test action during an open-app comparison.

Next, reproduce what happens when a folder import, a preference change and a live reading finish in different orders. Check every recovery path using just the keyboard.

## Keep an open review current · 16 December 2026 UTC

- [Start disconnected](research/freshness.md#a-first-launch-without-a-connection). In the installed Ubuntu package, the dates for GitHub and Trending survived a restart without a saved update. The same profile opened 21 model choices with no GPU, network, history or local model. The preview picker and CLI agreed on all ordered part hashes and sizes.
- After a new review, **Sources & updates** links to the new tools as well as files. Typing another character searches the new list. A withdrawn file and a changed second part both stopped before a job. The [interactive guide](../Inside-Will-It-Cook.html#explore/0) follows the lookup.
- The memory preview distinguishes a temporary shortfall from a machine too small for the model. Controlled tests covered the 8 GiB shared profile, a missing GPU counter, one byte on either side of the limit and an explicit processor selection. One test had returned a graphics quote after requesting the processor. The test bridge now responds to that request and checks both journeys through Live.
- Removed duplicate file instructions and gallery views. Reserved the space for a status change during a daily check. At 390 px wide the second repository moved 44 px before this fix and held its position in nine replays after it. Cancel stayed under the pointer during a separate trial.

Next, check the cost after a model folder scan outlasts a preference change. Review a different engine after a repair, and inspect the smallest window at double zoom.

## A fresh quote on this device · 16 December 2026 UTC

- The installed Ubuntu build reached an enabled Home action in 1.118 seconds in an empty profile. The offline Explore selection test reached its first offer in 981 ms. Both are single observations in WSL2 with software graphics.
- [Two days of public counts](research/freshness.md#from-a-new-repository-to-an-offline-decision) appeared on a fresh install. The app found a public repository less than eight minutes after its creation. The file was listed without a memory claim or test. After a restart without a connection, [the reviewed Qwen4 pair](research/parts-offline.png) still led to the smaller 9B quote.
- A folder scan can outlast a change of preference or view. The test action now waits for the updated price. A new file or a working processor engine no longer inherits a separate graphics repair. On a controlled Linux setup, the processor choice required 64 MiB instead of 146 MiB.
- The design review rejected the slider position at double zoom. The [new layout](research/compact-amd.png) keeps each memory pool with its own level while moving the slider. Keyboard and pointer checks covered both directions. This is a simulated card, not AMD performance evidence.
- Removed the extra repair cost, an apparent third part in the file details, an unclear fallback and two intermediate gallery sizes.

Next, verify how imported speed samples are labeled throughout Explore and how a changing memory warning affects a keyboard user. Check the handoff between the public catalog history and the review issue when either write fails.

## Keep the report when a live reading arrives · 16 December 2026 UTC

- A report for Qwen3.5 9B Q4_K_M kept its 52.4 tokens/s reading across a delayed import, a sensor poll and a second visit to the saved record. The screen now says **On disk · Imported speed test** before the action and gives the source device, date and lack of answer checks underneath. A local result wins. A speed from another device no longer predicts a 500-token answer on this one.
- In the installed Ubuntu build under WSL2, an empty profile reached its first offer in 854 ms. The [OpenCode and Qwen Code checks](research/freshness.md#what-a-new-install-can-see) reached GitHub and kept their original times offline. These runs used software graphics. No model or harness was installed.
- A [warning appeared and cleared](research/warning-position.png) without moving the Home action in the [recorded size sweep](research/warning-position.json). The smaller layouts use simulated memory readings. A separate check withdrew a test at 240 × 270 and showed why above the focused retry.
- Test history and the private report picker distinguish otherwise identical repeats down to the recorded precision. A private test ID can open that exact recording from the CLI. High contrast restores the recorded token marks and the loader. The keyboard review also caught clipped folder feedback and a proxy message below the window.
- [An interrupted catalog check](research/freshness.md#when-a-review-arrives-before-its-history) can resume from the public review issue before checking another day of new files. The collector still needs a human to approve new downloads for Auto.
- Removed a misplaced recovery hint, the duplicate file instruction, a prediction for another device and an unnecessary redraw after importing a result. The design review rejected a full-page capture that showed an empty card offscreen. Checking the first visible frame in both motion modes confirmed the copper level.

Next, test an interrupted desktop installation, locked files and a previous installation before preparing the downloadable preview.

## A new installation with an older list · 16 December 2026 UTC

- [Ninety simulated days](research/freshness.md#ninety-days-without-a-new-review) exposed a full review queue. The desktop now links straight from Home to new listings when the reviewed choices are more than 30 days old. The GitHub check and the list retain separate dates. The search notice precedes the action and is linked to all three controls.
- A late import stays on its page while someone reads a test. Files tested with coding tools count once each. Ties, mismatched drivers, storage limits and failed repairs give different reasons.
- A keyboard review found the Setup details heading hiding why X-ray stopped. At 240 × 270 the first line and the focused action now stay together. Deliberately scrolling away leaves the reader in place.
- The first full run caught the proxy error scrolling below the window when the focus ring returned. Keeping the switch still after a refusal also keeps the full reason visible at 320 × 380. A second review shortened the GitHub notice so the destination, limit, privacy statement and full Check GitHub button fit together at 240 × 270.
- Windows changes cover an interruption, a locked shortcut, a stale uninstaller, a replaced registration and recovery from a backup. The four setup configurations compiled locally. The [installer checks](../packaging/windows/test-shortcut.ps1) require a disposable Windows runner.
- Removed a repeated search hint, the generic repair message, one unneeded refresh and a focus jump. The [decision log](DECISIONS.md#an-old-recommendation-on-a-new-computer) explains the tradeoffs.

Next, test clock corrections and recovery when a publisher refuses a request. Verify installed packages and the public refresh before publishing the preview.

## The results come back · 21 December 2026

- [PR 33](https://github.com/ahmadbasyouni10/gauge/pull/33) merged after [Windows, Ubuntu and macOS checks](https://github.com/ahmadbasyouni10/gauge/actions/runs/50947537854) passed.
- The app ran on the RTX 3060 through WSL2, since Smart App Control refuses the unsigned Windows build. A real Quick test of Qwen3 1.7B wrote 141.2 tokens/s with a first token after 32 ms. It missed all three answers. Verdict, Cooked.
- Results ranks 13 setups from 44 saved tests on that PC, compares any two and draws their recordings on one clock. The running-test screen gained the same GPU graph and memory bars.
- The 80-attempt coding study had disappeared from its own PC after a 4 KiB change in reported RAM. It is back.
- Looking at the real window found a missing list that 728 browser checks had passed. Two sensor reads overlapped. They now run in order.

Next, check the machine view by hand, then every screen on simulated computers.

## A window worth keeping open · 21 and 22 December 2026

- [PR 36](https://github.com/ahmadbasyouni10/gauge/pull/36) added tests for the failures people hit: missing drivers, unreadable sensors, a full disk, an interrupted download, damaged and split files, running out of memory, busy ports, sleep, a crashed engine, a rate-limited source and a forced quit.
- [PR 37](https://github.com/ahmadbasyouni10/gauge/pull/37) replaced the frame, the colors and every page. Results gained the picks, the speed and memory chart, the token race and the answer grid. Machine draws the card and the memory in 2D, so it no longer uses the GPU it measures.
- A number audit put a date and a source on every figure. [The gallery](review/) checks that each screen has a picture of every state it can reach.
- Ten reviewers who had never seen Gauge used it as different people or judged its look and wording. [What they got wrong](DECISIONS.md#what-fresh-readers-got-wrong--21-december) lists the changes.
- [PR 38](https://github.com/ahmadbasyouni10/gauge/pull/38) shows the question behind each wrong answer and lets Machine recheck memory in place.
- The new window costs a running model [0.06% of its speed](research/observer.md#the-redesigned-window-22-december), measured over 80 launches. Machine [holds 165 updates a second](research/cadence.md#the-redesigned-window-22-december) in Edge and 60 in the Ubuntu app.
- [0.4.0](https://github.com/ahmadbasyouni10/gauge/releases/tag/v0.4.0) went out with installers for Windows, Mac and Ubuntu. 0.4.1 fixes five small things the last two readers found, including a dead end between Coding and Home.
- The [film](launch/README.md) is rendered from the real interface and saved results.
