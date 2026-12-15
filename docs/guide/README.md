# Inside Gauge

Open [the offline reader](../../Inside-Will-It-Cook.html) directly. The diagram links to nine parts of the desktop loop. Pick **Trace a test** or **Trace a reading** for the code in execution order. The left and right arrow keys step through a walkthrough when its detail panel has focus.

The page contains its own typeface, drawings, source excerpts and worked examples. It needs no server, inference process or network. A file link opens the corresponding file when the page is next to the checkout. External reading links require a connection.

## Update the reader

From the repository root, use Node 24. The generator has no package dependencies.

```sh
node docs/guide/build.mjs
node docs/guide/build.mjs --check
```

- Edit [manual.mjs](manual.mjs) when code paths or design decisions change. Each excerpt names a repository file, a unique anchor, a length or end marker and an optional offset. Prefer a short end marker when a block may grow. Missing or ambiguous anchors stop the build. Put new test stages in the order the native worker executes them.
- [build.mjs](build.mjs) reads measured examples directly from the repository and embeds the actual lines. The speed example is a separate llama-bench run. The coding example counts attempted repairs, including exhausted budgets, from the original two-round study. Neither enters the user's local history.
- [reader.js](reader.js) handles navigation. [drawing.js](drawing.js) projects the diagram. [lessons.js](lessons.js) defines the teaching calculations. Label toy examples, measured observations and estimates separately.
- Inspect the generated diff. The check catches a changed excerpt, moved line, asset or example. It cannot tell whether prose still explains new behavior. Review that before committing.

## Check the interface

With the desktop development dependencies installed, run `node docs/guide/preview.mjs`. The script uses the desktop Playwright installation and Edge on Windows or Playwright Chromium elsewhere. Set `GAUGE_BROWSER` for a different installed Chromium channel. It opens a local file with networking disabled, visits the diagram and walkthroughs, uses the lesson controls and checks the archived outcomes. Screenshots go to the ignored `.review/` folder.

Check the first screen, every changed step, the example shown after opening a patch and the first-edit instructions on a narrow window. Verify the command still works from a fresh checkout. No local benchmark needs to run to browse this document.
