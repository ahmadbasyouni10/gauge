# Reviewing the memory slider

Use [motion.mjs](../../desktop/spec/motion.mjs) with a capture of a real recommendation. It drives the compiled desktop interface in Chromium through the [offline test adapter](../../desktop/spec/browser.mjs). It cannot start a model or poll a live driver. Make a new capture when desktop load changes. Keep the original JSON private. It includes local history.

## Record a drag

Run from `desktop` with Node 24 and pnpm. These PowerShell commands assume the installed CLI is on PATH. Substitute its full path if needed. Use a fresh output name every time.

```powershell
pnpm install --frozen-lockfile
pnpm run build
pnpm exec playwright install ffmpeg
$env:GAUGE_BROWSER = 'msedge'
$null = New-Item -ItemType Directory artifacts -Force
$source = Join-Path (Get-Item artifacts).FullName 'placement.json'
gauge recommend --model q3-coder --output $source
node spec/motion.mjs --data $source --out artifacts/drag --record
node spec/motion.mjs --data $source --out artifacts/timed --frames
```

The default is headless with GPU acceleration disabled. For a hardware review, first check for games and heavy workloads, hold the same exclusive GPU lock used for the other tests, then set `GAUGE_HARDWARE_RENDER=1`. Check the recorded canvas API and renderer before making a hardware claim. `--headed` opens a visible window. `--light` chooses the light theme. Keep the window unobstructed and in focus.

Choose a model that fits at some splits and exceeds a memory budget at others. The 30B example depends on the particular machine. A separate GPU is necessary to exercise the slider. A missing projection, a busy snapshot, a lost graphics context, a hidden tab or a missed endpoint invalidates the sample. The script cannot detect a new background workload after the capture.

## Watch the motion

Open `motion.webm`. The tab alone is recorded at 1440 × 900. The 60 fps encoding target describes the video file. The encoder can repeat frames. Inspect at real speed first, then slow down for the turn and the spill.

1. The pointer moves toward the processor, then pauses. Does the surface continue after the thumb stops?
2. The pointer crosses back toward the GPU, reverses in flight, then moves all the way across in roughly a quarter of a second. Does the crest reflect, or does the whole shape snap to a different level?
3. Hold at maximum for about a second. Excess memory should be called out in text. Droplets should leave only when excess increases. Look for a clipped lip or droplets hanging in midair.
4. Return to Auto and watch for 4.3 seconds. Check the final heights against both memory totals. In a static preview, nothing should drive a wave after the impulse dies away.

To compare tunings, add `--tune 'mass=1.2,tension=0.8'` with a fresh output directory. This opens the actual hidden controls, sets the named ranges, checks their values and closes the panel before recording. It never selects a simulated computer. Keep the capture, viewport, browser, theme and renderer constant. Compare the [solver ranges](../../desktop/src/fluid.ts) and review both videos before changing defaults.

## Read the frame report

`--frames` uses a separate run with recording off. After four seconds of warmup it samples ten seconds of idle time, the same drag sequence, then 4.3 seconds of settling. The drag window includes the pauses. `motion.json` preserves every animation-frame interval in milliseconds. The rate is the number of intervals divided by their elapsed time in seconds. Report the raw value, the 95th and 99th percentiles, the longest interval and the counts above 25 and 50 ms. A value below 60 must remain below 60.

The observer measures browser animation callbacks. A settled vessel can stop drawing while the observer continues to receive callbacks. This does not count unique frames presented by the OS, certify Tauri performance, or measure inference overhead. Use the [paired installed-application experiment](overhead-protocol.md) for that last question.

Both modes record the capture time and SHA-256, browser version, rendering mode, solver values and trusted slider changes relative to the first input. `overBudget` means a visited layer count exceeded a planner memory limit. It does not prove a spill looked right. Review the clip before sharing. The original capture, application list and filesystem paths stay out of the report.
