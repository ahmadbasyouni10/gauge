# Inside Gauge

Open [the offline reader](../../Inside-Will-It-Cook.html) directly. Select a part of the map, **Trace a test** or **Trace a reading**. With the detail panel focused, use the left and right arrow keys to step through the code. Open the step count to jump to a particular stage. Escape closes the list.

## Follow a decision

- [Test this model](../../Inside-Will-It-Cook.html#test/0) follows a synthetic Deep chat test from the click to the verdict. The [desktop fixture](../../desktop/spec/checks.spec.mjs) misses two answers and skips three checks. [Retests](../../Inside-Will-It-Cook.html#concepts/retests) uses separate [planner fixtures](../../native/src/plan/tests.rs). Change the levels and timestamp order to see when a failure clears.
- [Deep trials](../../Inside-Will-It-Cook.html#concepts/trials) shows measured answers from the [installed Windows CLI](../research/windows-checks.md) and [Linux under WSL2](../research/chat-results.md). Compare the 9B files in the same study. Skipped questions stay separate from failed answers.
- [One job at a time](../../Inside-Will-It-Cook.html#concepts/jobs) compares [two rounds on five files](../research/tasks.md) for JSON, arithmetic, tool requests and record lookup. Try switching the 4B from record lookup to JSON.
- [Coding study](../../Inside-Will-It-Cook.html#coding/0) follows the Windows comparison through grading, the local receipt and the assisted choice. In [Harnesses](../../Inside-Will-It-Cook.html#concepts/repairs), switch clients on the [Windows 35B](../research/paired-results.md) and compare paging. Then switch to [Linux](../research/linux-repairs.md) and try both 9B files with OpenCode on intervals. [Earlier patches](../../Inside-Will-It-Cook.html#concepts/harnesses) uses the separate [13 December study](../../web/coding-sample.mjs).
- [Snippet](../../Inside-Will-It-Cook.html#edit/0) follows an ungraded edit. Inspect the reservation, temporary workspace and a stop that races the reply. The [recorded drafts](../research/coding-use.md) used the CLI. The reader starts no processes.

- [Explore](../../Inside-Will-It-Cook.html#explore/0) follows a catalog update and file choice. [Rigs](../../Inside-Will-It-Cook.html#rigs/0) traces the separate collection of reviewed reports, the hardware match and the fields in a sharing preview.

## Inspect the machine

The History node links to [Open apps](../../Inside-Will-It-Cook.html#activity/0). Follow the two recordings in the [first measured pair](../research/apps.md). The first comparison is between individual trials. The tables summarize separate sets of eight Linux and eight Windows trials.

The Desktop node links to [Open chat](../../Inside-Will-It-Cook.html#conversation/0). Follow a tested file through a new launch, a follow-up question, an interrupted reply and the two ways the window clears chat text.

In [Kitchen ticket](../../Inside-Will-It-Cook.html#ticket/0), follow a local result from the database to an image. Check how the preview handles unknown names, coding temperatures and an occupied file name.

The links below the map use Qwen3.5 9B Q4_K_M on an RTX 3060.

- [Split layers](../../Inside-Will-It-Cook.html#concepts/offload) plots measured speeds as filled points. An outline means an estimate between two compatible GPU trials. Select a point or use the slider. Follow [the machinery](../../Inside-Will-It-Cook.html#machine/0) from placement through conservation of volume to the renderer.
- [Replay](../../Inside-Will-It-Cook.html#concepts/replay) scrubs a speed-only recording. It uses the client arrival times and sample offsets in [recorded-splits.json](../../desktop/spec/recorded-splits.json). This trial has no answer checks or verdict. The [comparison protocol](../research/overhead-protocol.md) measures the desktop’s effect on writing speed separately.
- [X-ray](../../Inside-Will-It-Cook.html#concepts/xray) compares four outputs from a separate, untimed graph. [The excerpt](xray.json) preserves the original graph’s SHA-256, file timestamp, setup, total and omitted counts, and the paired shapes at four zero-based indices. It contains no tensor values. The full local capture is excluded. Follow [the native worker](../../Inside-Will-It-Cook.html#xray/0) to see how Gauge gathers the graph.

The page contains its own typeface, drawings, source excerpts and worked examples. It needs no server, inference process or network. A file link opens the corresponding file when the page is next to the checkout. External reading links require a connection.

## Update the reader

From the repository root, use Node 24. The generator has no package dependencies.

```sh
node docs/guide/build.mjs
node docs/guide/build.mjs --check
```

- Edit [manual.mjs](manual.mjs), [instrument.mjs](instrument.mjs) or [coding.mjs](coding.mjs) when the paths change. Each excerpt names a file, unique anchor, length or end marker and optional offset. Missing or ambiguous anchors stop the build. Keep the steps in execution order and check links to numbered steps.
- [build.mjs](build.mjs) embeds actual source lines. [examples.mjs](examples.mjs) checks the recording against the file digest, settings, byte estimates and event order. Preserve the original graph digest when replacing the shape excerpt.
- The lessons pin five reviewed study records, including the task study. Check privacy, file identities, recipes and explanations before updating a digest. Run `node --test test/chat-summary.test.mjs test/windows-checks.test.mjs test/paired-summary.test.mjs` to verify the tables. These checks cannot authenticate a private run or regrade a reply.
- [reader.js](reader.js) handles navigation and [drawing.js](drawing.js) projects the map. [lessons.js](lessons.js), [evidence.js](evidence.js) and [figures.js](figures.js) render the experiments. Label toy examples, measurements and estimates separately. None enters local history.
- Inspect the generated diff. The check catches a changed excerpt, moved line, asset or example. It cannot tell whether prose still explains new behavior. Review that before committing.

## Check the interface

Run `node docs/guide/preview.mjs` with desktop Playwright installed. Set `GAUGE_PLAYWRIGHT` to use an existing installation elsewhere. The script opens the local file offline with GPU acceleration disabled. It defaults to Edge on Windows and Playwright Chromium elsewhere. Set `GAUGE_BROWSER` for another installed Chromium channel.

The checks cover keyboard navigation, source links, excerpts, all retest combinations, every Deep trial and both rounds of each repair. Changing studies must replace the choices, measurements and source links together. Screenshots go to the ignored `.review/` folder.

Check the first screen, every changed step, the example shown after opening a patch and the first-edit instructions on a narrow window. Verify the command still works from a fresh checkout. No local benchmark needs to run to browse this document.

For The Burnt Pile, open [Grade the submitted files](../../Inside-Will-It-Cook.html#coding/2) and expand the grading notes. Compare the in-place sort with the copy in the [original repairs](../../Inside-Will-It-Cook.html#concepts/harnesses). The [second study](../research/paired-results.md) used different settings.
