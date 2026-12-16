# How a package earns a preview

[Gauge checks](../../.github/workflows/check.yml) builds from a clean checkout on each [hosted runner](https://docs.github.com/en/actions/reference/runners/github-hosted-runners). It reads repository contents, uses no deployment credentials and never publishes a release. A successful build alone produces no downloadable package.

## What actually runs

| Host | Install path under test | What would fail the job |
| --- | --- | --- |
| Windows x64 | [NSIS](../../packaging/windows/README.md) installs the [MSVC release](https://doc.rust-lang.org/reference/linkage.html#static-and-dynamic-c-runtimes) in an isolated folder with spaces and a non-ASCII name, then separately for the current user | Wrong payload bytes, missing WebView2, replacement of locked files, failed launch, changed registration during an isolated install, broken upgrade, failed Start menu shortcut or removal of an unrelated test result |
| Ubuntu x64 | [Debian package](../../packaging/linux/package.sh) installed with apt on the runner. The app launches through D-Bus and Xvfb using software rendering. | [Missing WebKitGTK](https://v2.tauri.app/distribute/debian/), invalid desktop entry, unresolved runtime dependencies, changed executable bytes or a failed launch |
| macOS Apple silicon | [Application bundle](../../packaging/macos/package.sh) zipped with ditto and unpacked into a fresh Applications folder. The executable runs inside the unpacked app. | Invalid property list, failed ad hoc signature verification after extraction, or a failed launch |

The Linux package derives linked library requirements from both release binaries using [dpkg-shlibdeps](https://manpages.debian.org/trixie/dpkg-dev/dpkg-shlibdeps.1.en.html). It also declares OpenMP, C++, TLS and root certificates for the optional llama.cpp download. Build on the oldest Ubuntu version being offered for download and check the exact image version in the workflow log. An artifact built on a newer image may require a newer glibc. The package owns `/usr/bin/gauge` and `/usr/bin/gauge-desktop`. Resolve any existing package conflict before installing.

Windows pull requests use the smaller WebView2-required installer if the hosted runner already has the runtime. Main and manual builds include the pinned [standalone WebView2 installer](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution). If a hosted Windows image lacks WebView2, the disposable CI machine is provisioned separately with that verified installer before the isolated test. Neither path proves the first-time per-user runtime installation on a clean laptop.

### Check the image after a seek

The [Linux replay check](../../packaging/linux/replay.py) opens the production UI modules in WebKitGTK under Xvfb. It uses the [9B recording](energy.md) and reads a vertical strip of the actual window after each jump. This is separate from launching the installed Debian package. It runs with the same software graphics settings and no inference.

On WebKitGTK 2.52.6 in Ubuntu 26.04 on 15 December 2026, the GPU memory reading changed from 9.3% to 52.1%. The shader saw the new level, but the copper pixels still covered only 11.8% of the center line. The non-DMABUF compositor could show the [previous draw](https://bugs.webkit.org/show_bug.cgi?id=324549) forever on a paused timeline. Preserving the drawing buffer on Linux produced 11.8%, 53.8%, 11.8% and 53.8% on successive jumps. The center line includes the bright surface and excludes the cut corners. Its tolerance is four percentage points. [Separate volume tests](fluid.md) integrate the liquid over the actual outline.

## One observable result

The [smoke driver](../../packaging/smoke.mjs) gives the installed GUI an empty `GAUGE_HOME` and starts it **before** the CLI. The GUI must acknowledge the actual Home rendering to Rust under `--smoke`, initialize SQLite and exit successfully within 60 seconds. The CLI must then read an empty history from that database and produce a local recommendation.

The check reads the installed CLI’s original `history` and the new `history --page`. On an empty profile both must be empty. After a trial the same single summary must appear in both. Its saved ID must identify the exact catalog file the test used.

The harness records a wall-clock start immediately before launch. After the fonts load and two animation frames, the renderer must find the actual recommended file title, explanation, test costs and an enabled primary action inside the window. The center of each element must be unobscured. This includes the first Auto offer even when a smaller test will follow. On Windows the app also checks its own PATH. Rust writes one timestamp into the disposable profile. The driver rejects a missing or late first offer and reports the separate launch-to-exit duration. A clock change can invalidate either measurement. A normal launch writes no marker.

Explore gets a **separate** empty profile. Under `--smoke-explore` the installed renderer opens Explore, selects the small Qwen2.5 file, opens its detail sheet and requests an Auto quote on Home. The native side checks the request order, the file and the returned offer. It rejects online actions and jobs. No model or runtime folder should appear in that profile.

On macOS the ad hoc signature checks bundle integrity locally. It conveys no publisher identity or notarization. Native hardware, battery use, GPU drivers and Gatekeeper are separate checks.

## One small CPU trial per system

Pushes and pull requests run the offline launches. For one additional trial on each installation, choose **Actions → Gauge checks → Run workflow** and select only `installed_cpu_test`. Each host downloads the same [Qwen2.5 0.5B Q4_K_M file](../../native/data/models.json), 397,808,192 bytes. Budget **1,193,424,576 bytes of model weights** for the three hosts. The [pinned b13171 archives](../../native/acquire/src/pins.rs) add 23,947,989 bytes on Ubuntu x64 and 17,281,988 on macOS arm64. Windows uses the packaged server.

The [driver](../../packaging/smoke.mjs) checks the catalog size and SHA-256 before launch. The installed GUI runs `--smoke-test` with an empty profile and private WebView through the Windows shortcut, Ubuntu under Xvfb or the extracted Mac app. It reads the first recommendation, opens Explore, chooses the reviewed Qwen2.5 0.5B Q4_K_M and returns to Home. Only the second quote requests a CPU placement for the test. This is a deliberate constraint on the trial. On Apple silicon CPU and Metal share one archive. A [native check](../../native/src/session.rs) verifies the selected file, runtime, memory and disk allowances before the worker can start once. Normal launches use the user's own choices.

The [renderer](../../desktop/src/explore-smoke.ts) checks the visible grade, first token and writing speed, answer duration, each named check and the actual details of every miss. Rust matches the returned test ID with the completed worker. After exit, the driver rehashes the file. The [storage checks](../../packaging/installed-cpu.mjs) compare the saved placement and build, require exactly one SQLite measurement and verify the installed CLI reads the same 128-token count, speeds, timings and answers. The job summary includes the first-offer time, total time and number of checks passed. A wrong answer must yield **Cooked**.

All three transfer options require a new manual dispatch and reject reruns. `windows_default_test` must be selected on its own. Adding `windows_cpu_test` to `installed_cpu_test` still runs Windows only once. A fresh dispatch can download the weights again. Check the remaining budget first.

### A local run without the network

I opened the installed Ubuntu package at `0a9515b` on 16 December 2026, under WSL2, with a software-rendered window. No network interface except loopback, no GPU device, no access to Windows files and a fresh database. In separate empty profiles, the first usable recommendation arrived in 1,093 ms on the Home check and 796 ms on the Explore check. The latter returned to Home with the right selection and exited in 1,026 ms. These two durations are single observations.

I ran the bounded `--smoke-test` once in another empty profile without an engine. It reached the worker and failed on the missing network. There was no weight file or grade. A second launch with the same nonempty profile was refused before opening the window.

For the real test I reused one [Qwen2.5 0.5B Q4_K_M file](https://huggingface.co/bartowski/Qwen2.5-0.5B-Instruct-GGUF) and the verified Linux CPU runtime from earlier trials. The file was 397,808,192 bytes with SHA-256 `6eb923e7d26e9cea28811e1a8e852009b21242fb157b26149d3b188f3a8c8653`. There was no transfer. This was the ordinary app with no startup arguments. I clicked the visible controls under Xvfb.

1. [Home](trial-home.png) recommended the copy on disk. **Test this model** started the [writing sample](trial-speed.png). It used b13171-linux-cpu with 8 threads and a 4,096-token context.
2. [The result](trial-result.png) was **Cooked** at 08:43:03 UTC. The first token took 126 ms. Writing 128 tokens ran at 83.9 tokens/s. All three checks failed in 787 ms. The third answer had the right values inside a Markdown code block, which is invalid for a consumer expecting plain JSON. The test took 2.976 seconds through the checks. Other software checks were running on the host. Do not use this as a speed comparison.
3. I verified that the server had exited, the profile lock was free, and the installed CLI and SQLite returned one matching run. [Check alternatives](trial-other.png) suggested a new file without starting a download. From [the saved test](trial-saved.png), **Choose this file on Home** [restored the failed choice](trial-held.png) with the observed speed and failures intact.

The Ubuntu test shows the local selection and verdict when the files are already installed. A hosted trial separately checks acquisition.

## What the Windows checks establish

The installer, uninstaller, app and CLI receive only `System32` and the Windows directory on PATH. Before setup, removal and shortcut launch, the [PowerShell helper](../../packaging/windows/test-path.ps1) requires [where.exe](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/where) to find `cmd.exe` and miss `git.exe`, `node.exe` and `pwsh.exe`. It restores the original PATH even on failure. PowerShell and Node still drive the checks.

The [current-user check](../../packaging/windows/test-shortcut.ps1) requires an unused install location and no existing Gauge shortcuts or registration. On the hosted runner, a [restricted Windows PowerShell 5.1 child](../../packaging/windows/restricted-step.ps1) performs the first silent `/S` install, then opens the original `Gauge.lnk` under the same restricted role in a separate process. The helper checks the effective role and the intended executable before running a single requested step. The shortcut must have no saved arguments. The driver first rehearses the offline `--smoke` route and checks a normal launch with no arguments. Only then can a requested CPU trial begin. Every launch gets its own profile. The offline mode requires Home to render, initialize SQLite and exit within 60 seconds. The launch clock includes the hidden [PowerShell helper](../../packaging/windows/launch-shortcut.ps1), PATH probes and shortcut startup. After uninstall, separate checks cover occupied names and edited shortcuts. The [upgrade check](../../packaging/windows/ci.ps1) uses today's binaries with the previous install layout.

The [hosted image](https://github.com/actions/runner-images/blob/main/images/windows/Windows2025-Readme.md) has developer tools installed. GitHub runs it [as administrator with UAC disabled](https://docs.github.com/en/actions/reference/runners/github-hosted-runners#administrative-privileges). A clean Windows check still needs a standard user on a fresh x64 system without Git, Node or PowerShell 7. Run the full installer normally, leave **Open Gauge** selected, time the first usable recommendation and complete that test without entering a number. Record any Windows trust prompt. Keep protection enabled. Windows 11 usually includes [WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution). A missing-runtime installation and a manual assistive technology check are separate trials.

### The ordinary shortcut

The [restricted helper](../../packaging/windows/test-first-open.ps1) runs in Windows PowerShell 5.1 with a restricted token on the hosted machine. It rejects an administrator role. It uses the installed Start menu shortcut without arguments, a system-only PATH, a new data folder and an empty WebView2 profile. Only the test process opts into `GAUGE_RECORD_FIRST_OFFER=shortcut`. A user launching the same shortcut normally writes no timing file. The renderer must reach an enabled test action in under 60 seconds, the window must close normally on request and the installed CLI must read an empty history. A forced stop fails the check. This is separate from the automated test mode and the trial that downloads a real file.

On 16 December 2026 [Windows x64](https://github.com/ahmadbasyouni10/gauge/actions/runs/49765287619/job/153310062616) reached the first enabled offer in **1.821 seconds** through that ordinary shortcut. The process closed cleanly with empty history. The separate automated launch reported 3.347 seconds to its offer. The Explore trial reported 1.498 seconds to its first offer. An additional Start menu trial with test arguments took 6.542 seconds. These timings exclude installation and model download.

An earlier hosted trial exposed the Windows short name for the temporary folder. The [driver](../../packaging/smoke.mjs) now resolves that name before the [shortcut check](../../packaging/windows/test-path.ps1) compares the test profile paths. The successful run used an existing WebView2 installation and hosted development image. It leaves the retail first-use question open.

## First real trial on Windows

The Windows x64 installer now carries its own [static CPU engine](../../packaging/windows/build-cpu.ps1) for missing VC++ libraries. The workflow compiles the pinned b13171 source first and embeds the resulting SHA-256 in the app and CLI. Both have to accept the installed server and refuse a changed or incomplete copy. The launch driver explicitly selects that engine for trials. It does not remove any system library.

Leave all download options off for an offline launch. The two Windows-only options below each start in a fresh profile and have a 12-minute limit. The opt-in transfer runs once in the per-user installation. The isolated installer still checks offline Home, Explore, package integrity, upgrade and removal.

| Choice | Workload |
| --- | --- |
| `windows_cpu_test` | `--smoke-test` chooses [Qwen2.5 0.5B Q4_K_M](../../native/data/models.json), 397,808,192 bytes. |
| `windows_default_test` | `--smoke-default` takes the first automatic offer under a 6,000,000,000-byte limit. Select this by itself. |

Both accept the displayed offer through the app. The installed CLI has to find exactly one new result with the ordered file hashes, quantization, compiled engine identity, CPU placement and a 128-token speed sample. The [driver](../../packaging/smoke.mjs) reads all three Quick check outcomes and independently computes the expected verdict. A failed answer must lead to **Cooked** even if generation was fast. Do not publish runner measurements as community results.

On 15 December 2026 UTC, the [hosted Windows default trial](https://github.com/ahmadbasyouni10/gauge/actions/runs/49505884576) took 3.328 seconds from launch through the first recommendation and exit. In a new profile the first CPU offer was Qwen3.5 4B Q4_K_M. Launch, downloading 2,740,937,888 bytes, checking the file, running the test, saving and exiting together took 432.541 seconds. That total cannot tell us the model speed. The [subsequent main build](https://github.com/ahmadbasyouni10/gauge/actions/runs/49513720706) reached the first recommendation and exited in 3.522 seconds. That one ran offline. Both runs preceded the separate Explore check and the installer PATH restriction. They inspected shortcut targets without launching them.

The jobs archive only the installer or package, its SHA-256 sidecar and license notices. The [Actions artifacts](https://docs.github.com/en/actions/tutorials/store-and-share-data) expire after one day. Profiles, SQLite files, model weights and hardware snapshots stay off the artifact list. Check the sidecar after transport. A digest cannot authenticate an unsigned publisher.

## Local checks that ran before CI

On 15 December 2026 UTC, a private Windows shortcut to `where.exe` confirmed that a link can pass launch arguments and inherit the restricted PATH. The helper rejected an inert file for each disallowed tool name and restored PATH after a failed probe and a simulated launch error. The fixture ran outside the Start menu without installing Gauge.

On 15 December 2026 UTC, actionlint 1.7.12, ShellCheck 0.11.0, desktop-file-validate and the PowerShell parser checked these files. A disposable archive fixture exercised the Debian control fields, extraction, hash and file comparison. The dependency check rejected an unrelated binary without WebKitGTK. A separate harness fixture exercised early exits, an unexpected history and process failure. These checks use test doubles. Consult the [actual workflow runs](https://github.com/ahmadbasyouni10/gauge/actions/workflows/check.yml) for native launch evidence.
