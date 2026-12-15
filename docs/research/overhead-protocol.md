# Does the desktop change generation speed?

This is the protocol for the machine-view experiment. Register it before collecting results. The primary comparison is the installed desktop with replay recording against the installed CLI with tracing off. It measures the combined cost of the test view, UI polling, recording and stream metadata. It cannot isolate rendering or establish the frame rate of replay.

## Run on one computer

Use Node 24 and the two executables from the same installed package. Keep the PC on the same power plan, awake, at a fixed display configuration, with the same apps open. Use a separate test profile with the model and runtime already available. Leave the desktop visible when it opens. Stop recording video and wait for any game, heavy workload or other inference to finish. Keep the GPU reserved for the full study. Both executables acquire the same profile lock for each trial. Other profiles have separate locks.

Example in PowerShell, with `$app` set to the install directory and `$library` to an existing verified directory. Pick a new output folder on each attempt. The runner requests no downloads. The local history will contain the trials, including warmups.

```powershell
New-Item -ItemType Directory -Path ./runs -Force | Out-Null
$env:GAUGE_HOME = (New-Item -ItemType Directory -Path ./runs/overhead-profile).FullName
& "$app/gauge.exe" link "$library"
& "$app/gauge.exe" recommend --model q35-9
```

Check the selected weights and runtime. Both transfer sizes should be zero, and the GPU and model should match the experiment. The example targets the Qwen3.5 9B Q4_K_M file on the RTX 3060. Check the resulting backend and layer count before relating the result to full offload.

```powershell
node tools/overhead/run.mjs --profile "$env:GAUGE_HOME" --model q35-9 --cli "$app/gauge.exe" --desktop "$app/gauge-desktop.exe" --out ./runs/overhead-01
node tools/overhead/report.mjs ./runs/overhead-01
```

## Fixed design

- **A** runs `gauge test --speed-only --model <id> --output <fresh file>` with `GAUGE_TRACE=0`. **B** launches `gauge-desktop --measure-installed <id>` with `GAUGE_TRACE=1` and the output file in `GAUGE_REPORT`. Each starts a fresh local server. Both use the writing v1 request in [session.rs](../../native/src/session.rs) with temperature zero, seed 123 and prompt caching off. Both must generate 128 tokens. After the correctness suite was added, both arms explicitly exclude the subsequent answer checks. The earlier builds performed the same writing-only measurement by default.
- Write the schedule, ordered model digests and binary digests before launch. Discard exactly two warmups, A then B. Keep every one of the next 80 launches. Use the [fixed sequence](../../tools/overhead/protocol.mjs) of ten ABBA and ten BAAB blocks. Averaging the two middle positions against the two outside ones cancels linear drift in log speed by launch position. This cancels linear drift in wall time only when the average timestamp matches between arms.
- Run serially. Wait two seconds after each exit. Reject gaps outside 1.9–12 seconds, launch times beyond 180 seconds, missing or stale output, changed file hashes, method, runtime, CPU, GPU, app categories, thread count, cache, context, expert placement, offload count or token counts. Verify the CLI omitted the trace and the desktop returned its samples and stream timings. A failed launch ends the study, even if it wrote a report.
- No speed filters, substitutions or automatic retries. Keep interrupted collections private along with the failure reason. After fixing a concrete interruption, allow one fresh attempt with the same protocol. Report an inconclusive study alongside any failed attempts. A different implementation requires a separately identified study.
- Keep the raw folder local. The [reader](../../tools/overhead/report.mjs) rechecks the launch windows and report hashes before reproducing `summary.json`. The summary contains no paths or device names. Inspect the dates, app categories and digests before sharing anything. The hashes detect changes relative to local receipts. They cannot authenticate a third-party submission.

## Decision rule

Use the server's generated tokens per second. Load, prompt processing and first-token latency lie outside this metric. Each block contributes the mean log rate for B minus the mean log rate for A. Exponentiate the average difference and subtract one to get the relative change in speed. A negative change means the desktop was slower.

For a 95% percentile interval, resample intact blocks with replacement within each order, ten per order, 20,000 times. This keeps [paired observations together](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.bootstrap.html). The implementation fixes the random seed and uses the outer adjacent order statistics. Declare equivalence only if the entire interval is strictly inside −1% to +1%. An interval entirely beyond either boundary is outside the margin. All overlaps and exact touches are inconclusive.

The interval describes one session on this setup. Sustained thermal drift, background activity inside a single app category and correlation between blocks can make it too narrow. Inspect the recorded temperatures, run order and block changes. Do not attribute a time trend to the interface. Repeatability on another computer requires data from that computer.

Run `node --test tools/overhead/overhead.test.mjs` to check the protocol on synthetic records without launching a model.
