# Inside Gauge

Open [the offline reader](../../Inside-Will-It-Cook.html) directly. The diagram links to nine parts of the desktop loop. Pick **Trace a test** or **Trace a reading** for the code in execution order. The left and right arrow keys step through a walkthrough when its detail panel has focus.

The three links under the diagram use a recorded Qwen3.5 9B Q4_K_M setup on an RTX 3060.

- [Split layers](../../Inside-Will-It-Cook.html#concepts/offload) plots measured speeds as filled points. An outline means an estimate between two compatible GPU trials. Select a point or use the slider. Follow [the machinery](../../Inside-Will-It-Cook.html#machine/0) from placement through conservation of volume to the renderer.
- [Replay](../../Inside-Will-It-Cook.html#concepts/replay) scrubs the saved writing test. It uses the client arrival times and sample offsets in [recorded-splits.json](../../desktop/spec/recorded-splits.json). The [comparison protocol](../research/overhead-protocol.md) defines a separate test of the desktop’s effect on writing speed.
- [X-ray](../../Inside-Will-It-Cook.html#concepts/xray) compares four outputs from a separate, untimed graph. [The excerpt](xray.json) preserves the original graph’s SHA-256, file timestamp, setup, total and omitted counts, and the paired shapes at four zero-based indices. It contains no tensor values. The full local capture is excluded. Follow [the native worker](../../Inside-Will-It-Cook.html#xray/0) to see how Gauge gathers the graph.

The page contains its own typeface, drawings, source excerpts and worked examples. It needs no server, inference process or network. A file link opens the corresponding file when the page is next to the checkout. External reading links require a connection.

## Update the reader

From the repository root, use Node 24. The generator has no package dependencies.

```sh
node docs/guide/build.mjs
node docs/guide/build.mjs --check
```

- Edit [manual.mjs](manual.mjs) and [instrument.mjs](instrument.mjs) when code paths or design decisions change. Each excerpt names a repository file, a unique anchor, a length or end marker and an optional offset. Prefer a short end marker when a block may grow. Missing or ambiguous anchors stop the build. For repeated calls like `api.sample()`, anchor the surrounding Home or Inspector branch. Put new test stages in the order the native worker executes them.
- [build.mjs](build.mjs) embeds actual source lines. [examples.mjs](examples.mjs) checks the public split and replay example against the file digest, settings, byte estimates and event order. Replacing a capture requires reviewing the prose, sample times and examples. Preserve the original graph digest if you regenerate the shape excerpt.
- The prefill calculator uses a separate llama-bench run. The coding lesson counts attempted repairs, including exhausted budgets, from the original two-round study. None of the examples enters the user’s local history.
- [reader.js](reader.js) handles navigation. [drawing.js](drawing.js) projects the diagram. [lessons.js](lessons.js) defines the teaching calculations and [figures.js](figures.js) renders the machine examples. Label toy examples, measurements and estimates separately.
- Inspect the generated diff. The check catches a changed excerpt, moved line, asset or example. It cannot tell whether prose still explains new behavior. Review that before committing.

## Check the interface

With the desktop development dependencies installed, run `node docs/guide/preview.mjs`. The script uses the desktop Playwright installation and Edge on Windows or Playwright Chromium elsewhere. Set `GAUGE_BROWSER` for a different installed Chromium channel. It opens a local file with networking and GPU acceleration disabled, visits the diagram and walkthroughs, uses the lesson controls and checks the archived outcomes. Screenshots go to the ignored `.review/` folder.

Check the first screen, every changed step, the example shown after opening a patch and the first-edit instructions on a narrow window. Verify the command still works from a fresh checkout. No local benchmark needs to run to browse this document.
