# Desktop stack decision

**Use Tauri 2 and share the existing Rust engine with the CLI.** Keep a TypeScript interface and local SQLite storage. Ship the UI inside the executable. Install per user, detect hardware locally and show a recommendation before requesting any runtime or model transfer. The first Windows installer should include the Evergreen WebView2 standalone installer for offline use. That choice costs more bytes than an Electron download on this test. It lets Windows maintain the shared web engine and avoids shipping another browser with each Gauge update.

## What actually ran

On 2026-12-15 UTC, three small experiments ran on one Windows x64 development PC, starting at commit `556886d`. These are measurements of different components. None included model inference, a visible product screen or a clean Windows install.

| Experiment | Observed result | Consequence |
| --- | --- | --- |
| [Existing dashboard](../../server/app.mjs) under Node 24.24.0 | Three preview starts returned HTTP 200 for both the home page and history. Import through both local responses took 0.056, 0.059 and 0.063 s. The available Node executable alone was 94,278,448 bytes (0.088 GiB). | Useful for comparison and legacy imports. The script still depends on a Node runtime, loopback HTTP and a separate browser. This check omitted browser startup and rendering. |
| [Electron 45.7.0 x64](https://github.com/electron/electron/releases/tag/v45.7.0) | Verified the upstream ZIP digest. Download was 158,514,720 bytes (0.148 GiB), unpacked runtime 374,947,068 bytes (0.349 GiB). Chromium 156.0.8078.129 and Node 24.23.0 were present. A sandboxed hidden page reached its host in 7.669, 0.201 and 0.166 s. | Existing JS could move into the [main process](https://www.electronjs.org/docs/latest/tutorial/process-model). The team inherits [Chromium and Node patching](https://www.electronjs.org/docs/latest/tutorial/security) and would still need to share engine behavior with the Rust CLI. |
| Tauri 2.13.1, tauri-build 2.8.1, WebView2 158.0.4370.61 | With `custom-protocol`, the EXE and loader took 11,359,856 bytes (0.0106 GiB), ZIP 4,385,761 bytes (0.0041 GiB). The same-profile launches reached Rust in 1.637, 6.666 and 6.705 s. Three separate profiles on the warmed system took 0.324, 0.325 and 0.317 s. | A real local page invoked Rust without the dashboard server. Test rapid relaunch and profile reuse. A small executable alone says little about total installation cost. |

Both desktop probes used a hidden page with GPU acceleration disabled. A controller recorded the time from spawning the host to a marker written by its first successful renderer request. Each process exited with code 0. The final Tauri probe closed its window normally. An earlier immediate exit logged WebView2 teardown error 1412. Closing the window eliminated that log. The samples are too small for a performance ranking. Use installed-app launch to first actual recommendation as the product metric.

The [Microsoft x64 standalone installer](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) downloaded during this test was **295,406,344 bytes (0.275 GiB)**. Its Microsoft Corporation Authenticode signature validated. The ZIP sizes above exclude this installer, the system runtime, all models and llama.cpp. A [bootstrapper](https://v2.tauri.app/distribute/windows-installer/) makes a smaller installer but needs connectivity when the runtime is missing. [Microsoft documents](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) how to detect existing runtime registrations and install per user from an unelevated process. Never depend on Edge browser presence alone.

## Build on the development PC

Windows Application Control blocked the portable Windows GNU `dlltool.exe` with OS error 4551. The supplied WSL Ubuntu host and MinGW cross tools worked with unchanged system policy. The first optimized probe build took 98 seconds with four jobs, an empty target directory and partially cached dependencies. A source edit rebuilt in 13.51 seconds. Enabling the release protocol and changing the close handler rebuilt in 22.03 seconds.

For local development only, the following Bash session assumes the prepared portable tool tree, Rust 1.100.1 and a shell in the repository root under WSL. Set `P` to the portable root if the checkout has moved. Build the frontend assets specified in `tauri.conf.json` first. Run Cargo from the crate so the icon, assets and configuration can be found. Keep the printed scratch path for further builds in that session.

```bash
set -eu
P="$(realpath ../../work/portable)"
W="$(mktemp -d /var/tmp/gauge-cross.XXXXXXXX)"
printf 'Build cache %s\n' "$W"
mkdir "$W/bin" "$W/tmp"
export CARGO_HOME="$W/cargo" CARGO_TARGET_DIR="$W/target" TMPDIR="$W/tmp"
export CARGO_BUILD_JOBS=4
export PATH="$W/bin:$P/host/bin:$P/cross/usr/bin:$PATH"
export CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER="$P/sysroot/usr/bin/x86_64-linux-gnu-gcc-15"
export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER="$P/cross/usr/bin/x86_64-w64-mingw32-gcc-posix"
export CC_x86_64_pc_windows_gnu="$CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER"
export AR_x86_64_pc_windows_gnu="$P/cross/usr/bin/x86_64-w64-mingw32-ar"
export CC_x86_64_unknown_linux_gnu="$CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER"
ln -s "$CC_x86_64_pc_windows_gnu" "$W/bin/x86_64-w64-mingw32-gcc"
ln -s "$CC_x86_64_unknown_linux_gnu" "$W/bin/gcc"
ln -s "$CC_x86_64_unknown_linux_gnu" "$W/bin/cc"
cd desktop/src-tauri
cargo build --locked --release --features custom-protocol --target x86_64-pc-windows-gnu
R="$CARGO_TARGET_DIR/x86_64-pc-windows-gnu/release"
x86_64-w64-mingw32-objdump -p "$R/gauge-desktop.exe" | grep 'DLL Name'
ls -l "$R/gauge-desktop.exe" "$R/WebView2Loader.dll"
```

The commands describe the desktop crate contract. The experiment used a separate miniature Rust crate with `tauri_build::build()`, a valid `icons/icon.ico`, an embedded HTML file and one command. It used the release settings `strip = "symbols"` and `opt-level = "s"`. The GNU resource compiler found the temporary compiler alias. Import inspection showed `WebView2Loader.dll` as a direct dependency. Tauri copied the Microsoft-signed 160,880-byte loader alongside the executable. Keep the pair together. In the tested webview2-com-sys 0.39.1 sources the MSVC target links the loader statically.

## Migration and release checks

1. Extract a Rust library from [the CLI](../../native/README.md). Keep one hardware snapshot schema, download verifier, lock, process owner and result writer. Preserve hashes, ordered shards and harness identities when importing legacy results. Read the old reports without modifying them. Record imported source identities so repeat imports stay idempotent.
2. Keep Tauri commands narrow. Expose operations on validated identifiers, deny arbitrary file or command access from page data, and restrict navigation to packaged content. Tauri [allows registered application commands by default](https://v2.tauri.app/security/capabilities/). Declare the manifest and scope permissions explicitly. Release builds need no dashboard port or test driver.
3. Build Windows releases on native [MSVC runners](https://v2.tauri.app/start/prerequisites/) with the C++ tools and Windows SDK. Use [NSIS current-user mode](https://v2.tauri.app/reference/config/#nsisconfig), preserve the data directory through upgrades and uninstall, and validate installed launch with Git, Node and PowerShell 7 absent. Test a clean offline account both with and without WebView2. Unsigned previews may trigger [Windows trust prompts](https://v2.tauri.app/distribute/sign/windows/). Certificate procurement remains an owner decision.
4. Build and launch per platform in [native CI](https://v2.tauri.app/distribute/pipelines/github/). Linux needs the matching WebKitGTK development packages, then an installed package smoke test under a display. macOS needs Apple build tools and an actual app launch. [Direct tauri-driver](https://v2.tauri.app/develop/tests/webdriver/) supports Windows and Linux. For macOS use a test-only embedded driver or a bounded application self-check. Never count a Rust target check as a launch.

## Installer follow-up

The [Windows packaging driver](../../packaging/windows/README.md) built two unsigned NSIS installers for the same GUI probe without the CLI. The full offline build was 298,368,501 bytes (0.278 GiB). The build requiring existing WebView2 was 2,960,612 bytes (0.0028 GiB). Windows Application Control blocked both and the standalone GUI-subsystem probe. The successful renderer timings above came from a console-subsystem test executable.

An earlier isolated installer for that console-based probe installed, reached a real WebView2-to-Rust handshake from its installed path and exited 0. A locked update, a simulated rollback and preservation of a synthetic result on uninstall were also checked. No host policy changed. This leaves a signed production launch, clean-account installation, missing-runtime provisioning, inference, rendering overhead, macOS and Linux unverified.
