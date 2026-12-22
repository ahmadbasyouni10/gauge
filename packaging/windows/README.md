# Windows x64 installer

Use the `offline-setup.exe` build for a first install. Double-click it as a standard Windows user, then leave **Open Gauge** selected. Its current-user Start menu shortcut opens the app again. Setup needs no Git, Node, PowerShell, development tools or model weights. Release builds from 0.3 include a CPU engine. A fresh CPU choice uses the packaged engine without an extra runtime download. The first test still needs a compatible model. Check the size on Home before accepting.

## What changes

- The program lives in `%LOCALAPPDATA%\Programs\Gauge`. Setup writes an uninstall entry under the current user's `com.gauge.local` key. It leaves PATH, startup tasks and the desktop alone. On first installation Gauge [stages the eight Windows values](registration.nsh) in a [registry transaction](https://learn.microsoft.com/en-us/windows/win32/api/winreg/nf-winreg-regcreatekeytransactedw). Closing setup before commit discards the unfinished entry. Once setup assigns the Start menu shortcut, it records its number (1–99) beside the uninstall command. Versions without this ninth value remain readable. Removal requires matching command lines, version, and no unrelated values or subkeys.
- The full installer carries the [Evergreen WebView2 standalone installer](https://developer.microsoft.com/en-us/microsoft-edge/webview2/). It checks [Microsoft's two runtime registrations](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) and runs the signed installer only if both are missing or empty. Setup requests user privileges and refuses to provision a missing runtime from an elevated process. Microsoft's updater controls the shared runtime afterward. The smaller `webview2-required` build stops with a message if WebView2 is absent. Neither setup downloads anything.
- Updates stage files before replacing the installed binaries. A locked file, a newer installed version or a folder owned by another program blocks replacement. On an activation error the installer tries to restore the prior files. It leaves interrupted staging folders alone for inspection. Keep results, models and settings outside the installation folder. The uninstaller removes the managed files and shortcut without recursively deleting the directory or removing WebView2.
- These installers are unsigned until a maintainer signs them. Windows can block an unsigned build. Keep protection enabled. A SHA-256 sidecar can detect a changed download but cannot authenticate its publisher on its own.

## If setup stopped partway through

If the app itself reports that it couldn’t start, use the full installer from the affected Windows account. If WebView2 is already present, try repairing Microsoft Edge WebView2 Runtime in Windows Settings. Check free space and access to the local application data folder for storage errors. The [startup handler](../../desktop/src-tauri/src/startup.rs) displays a fixed message without private paths. A policy or loader failure before the program starts is outside its reach.

If setup reports an interruption (exit 17), close Gauge and its CLI. Open `%LOCALAPPDATA%\Programs` in File Explorer. Rename the **whole Gauge folder** to a backup name that is not already in use. Keep everything together, including `.gauge-next`, `.gauge-previous` and any `gauge-install.ini` files. Run the same or a newer installer again. Keep the backup until you have checked the new installation and your saved results. Avoid running files from the backup or copying them into the new installation.

A backup moves the installation record but leaves the original Start menu shortcut in place. Current installers look up its saved number and verify the target and empty arguments before reusing it. They never search for loose links to claim. A backup of an older version with no saved number can leave a duplicate. After checking the new installation, check the target of each shortcut before deciding which one to keep.

This applies to the program folder under `Programs`. Leave the separate `%LOCALAPPDATA%\Gauge` data folder and your model folders in place.

If setup reports a locked file (14), close the named program or file and retry. If the folder, file ownership or Windows **Installed apps** entry belongs to another installation (15), leave it intact. Check which program owns it before making changes. The normal installer always uses the same location. An update will not take over an unrelated CLI, loader or CPU file. Uninstall leaves a changed uninstall command in place.

## Package existing binaries

Run this from the repository root on a Windows build machine in PowerShell 7. The example assumes a release directory containing the GUI-subsystem `gauge-desktop.exe` with embedded production assets. See [the stack notes](../../docs/research/stack.md) for the local WSL cross-build. Keep CLI and desktop versions together when shipping both.

```powershell
$release = 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release'
$package = .\packaging\windows\package.ps1 -DesktopExe "$release/gauge-desktop.exe" -Toolchain MSVC -FetchTools
$package.FullName
```

To reproduce the release bundle, follow the [Windows build steps](../../.github/workflows/check.yml) in order. [Build the CPU server](build-cpu.ps1) from the pinned commit first. Put its SHA-256 in `GAUGE_CPU_SHA256` **before compiling both Rust binaries** and keep the three hashes, including both notice files, available to the packager. The unsigned local example above omits the server without those inputs. Copying a server next to an existing build cannot enable it.

For a local cross-build, set `$release` to the Windows-accessible Cargo output directory and pass `-Toolchain GNU`. Keep Microsoft's signed `WebView2Loader.dll` beside the executable. MSVC uses a statically linked loader. Packaging reads the PE import table and rejects a target mismatch, known missing compiler libraries and a dynamic SQLite dependency. For MSVC CLI builds that import the compiler runtime, use the [Rust static CRT target feature](https://doc.rust-lang.org/reference/linkage.html#static-and-dynamic-c-runtimes) for that build. Check the imports of each release on a clean machine.

| Build option | Effect |
| --- | --- |
| `-CliExe <path>` | Include the CLI. A sibling `gauge.exe` is included automatically. |
| `-Version` | Override the three-part version in [tauri.conf.json](../../desktop/src-tauri/tauri.conf.json) when packaging a prior build for the upgrade test. |
| `-OutputDirectory <path>` | Write the installer and matching `.sha256` file here. Defaults to this folder's ignored `dist` directory. |
| `-CacheDirectory <path>` | Read build inputs from this directory. Defaults to `gauge-windows-tools` in the builder's temporary directory. |
| `-FetchTools` | Explicitly permit downloading missing build inputs. With a populated cache, omit this switch. |
| `-RequireInstalledWebView2` | Omit the standalone runtime installer. Use only on hosts with WebView2 already installed. |

The driver verifies pinned SHA-256 digests for [NSIS 3.13](https://github.com/tauri-apps/binary-releases/releases/tag/nsis-3.13) and the Microsoft x64 installer, plus Microsoft Authenticode signatures for the runtime installer and GNU loader. It extracts the compiler into a private temporary directory. When refreshing the Microsoft pin, obtain the [x64 standalone package from Microsoft](https://go.microsoft.com/fwlink/?linkid=2124701), check its publisher and release, and update its versioned delivery URL and digest together. Refresh the offline runtime regularly. Sign the final application and installer through an approved distribution process and recalculate the sidecar after signing.

## Test the installer

Run on a disposable Windows x64 runner with WebView2. Use only versions of this installer that implement the isolated switch.

```powershell
.\packaging\windows\test-installer.ps1 -Installer $package.FullName -DesktopExe "$release/gauge-desktop.exe"
```

The test installs under a unique temporary path containing spaces and a Greek character. It checks both interrupted directories before and after the install record exists. It denies write access to the uninstaller and record in turn, checks update and removal, and compares every file hash and directory name after each refusal. An unclaimed CLI or dynamic loader must block replacement before activation. It also checks that user registration stays unchanged and uninstall retains a synthetic result. Supply `-PreviousInstaller` with an older package to test both upgrade and downgrade rejection. Pass the same `-CliExe` used when packaging if the CLI came from a separate directory.

Use `-Launch` to make the [release check](../../docs/research/ci.md) open the installed app and verify its database with the installed CLI before uninstall. This option needs Node on the **test host**. The application and CLI receive a system-only search path. The default installer test runs neither executable.

The explicit combination `-Launch -DownloadTest` also runs an installed CPU trial from a second, fresh profile. It downloads a 397,808,192-byte model by default. The release test uses the bundled server. Without it, allow another 25,741,203 bytes for the CPU engine. See the [first-choice variant](../../docs/research/ci.md#first-real-trial-on-windows) before using the larger download. Use only a disposable test host. The temporary test profiles remain for diagnosis. The installer never includes weights.

### Open the Start menu shortcut

To repeat the [normal launch check](test-first-open.ps1) on a disposable Windows x64 VM, install the current package as a standard user and close Gauge. From the checkout root, use the built-in Windows PowerShell 5.1 in a separate process. No source build or download is needed for this check. If the [local policy](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_execution_policies?view=powershell-5.1) blocks scripts, leave it in place and open the shortcut by hand.

```powershell
powershell.exe -NoProfile -NonInteractive -File .\packaging\windows\test-first-open.ps1
```

The script checks its effective Windows role, limits PATH, and opens the original `Gauge.lnk` without arguments. It uses a new Gauge and WebView2 profile under local app data. In that profile, `GAUGE_RECORD_FIRST_OFFER=shortcut` requests a timestamp only on an argument-free launch. The window must stay open and show an enabled test action for the recommended file within 60 seconds of opening the shortcut. The script requests a normal close on that process and checks for a clean exit, a new database, empty history and no model or runtime folder. It leaves the profile on the disposable machine.

The [hosted shortcut check](test-shortcut.ps1) requests [Windows’ normal-user trust level](https://learn.microsoft.com/en-us/windows/win32/api/winsafer/nf-winsafer-safercreatelevel) for the first current-user `/S` install, the ordinary shortcut and both automated shortcut routes. The [restricted helper](restricted-step.ps1) checks the runner account, rejects an effective administrator role and verifies the executable again. Before launching it, the helper limits PATH to the Windows system directories and checks that Git, Node and PowerShell 7 cannot be found there. The original shortcut has no saved arguments.

Only the disposable hosted account exercises Windows registration changes. The test first refuses any existing Gauge installation, registration or shortcut. It fills the available shortcut names with unrelated links to force a failure after activation. Rollback must restore every installed file, including a changed CPU notice, and the previous registered version. It then changes individual registration fields and checks that setup refuses the conflict. The last retargeted entry must survive uninstall. A [separate installer](test-registration.nsi) uses a unique test key and exits before commit. The key must be absent afterward. An otherwise valid entry without a program folder must prevent a downgrade and allow a retry of the same version.

An offline `--smoke` rehearsal and the no-argument check run before the [optional CPU trial](../../docs/research/ci.md#one-small-cpu-trial-per-system). Each launch starts with an empty profile. The host issues a one-use request outside that folder. The 60-second first-offer limit for `--smoke` and the trial includes the hidden PowerShell helpers and PATH probes. The installed CLI checks the result before uninstall.

The hosted machine still has development tools and an administrator account. The build, any WebView2 provisioning, isolated installation, default-profile check, upgrades and uninstall use the runner’s normal privileges. A manual install with the finish page on a fresh standard-user machine remains a separate check.

Another `--smoke` launch uses the default data, WebView2 and engine settings. It refuses existing data. The app must render a usable offer, create its normal database and exit in under 60 seconds. This timer runs from shortcut launch through exit. The installed CLI must read empty history and quote the exact packaged CPU fingerprint with zero runtime bytes. It saves a link to an empty folder. The database must stay byte-for-byte intact through uninstall, reinstall and update.

The separate archive check uses the unbundled `$env:CARGO_TARGET_DIR\debug\gauge.exe` built by `cargo test --locked --workspace --manifest-path native/Cargo.toml` **before** the workflow sets `GAUGE_CPU_SHA256`. In a new profile, `recommend --model q25-05 --layers 0` must quote the pinned 25,741,203-byte CPU archive and identify missing Visual C++ libraries when applicable. No trial or transfer runs for this quote.

The [binary check](test-binaries.ps1) looks for delayed imports and uses the Windows SDK [manifest tool](https://learn.microsoft.com/en-us/windows/win32/sbscs/mt-exe) to check execution privileges. Setup and uninstall must explicitly request `asInvoker`. A [hosted Windows runner](https://docs.github.com/en/actions/reference/runners/github-hosted-runners#administrative-privileges) still runs as administrator with developer tools installed.

For manual inspection, add `-KeepInstalled` and capture the returned executable as a file object. Run the adjacent `Uninstall.exe /S` after closing the application.

The underlying [NSIS switches](https://nsis.sourceforge.io/Docs/Chapter3.html) are `/S /ISOLATED /D=<absolute folder>`. The destination must be last and unquoted even when it contains spaces. This mode skips registration, shortcuts, runtime installation and launch. A normal silent install uses `/S` alone and does register for the current user. Never use a normal install to test an arbitrary directory.

| Exit code | Meaning |
| --- | --- |
| 0 | Setup completed |
| 10–12 | Concurrent setup, incompatible CPU or invalid destination |
| 13 | Missing or unavailable WebView2 |
| 14 | Installed file locked or unwritable |
| 15 | Occupied path, mismatched install record or conflicting Windows registration |
| 16 | Downgrade rejected |
| 17 | Interrupted installation needs a backup before retrying |
| 18 | File replacement or registration failed |

## Evidence and remaining checks

The 2026-12-15 UTC spike used a disposable Tauri page on one PC. Its console-subsystem test package installed, launched from the isolated directory, reached the renderer-to-Rust handshake, then exited 0. The uninstaller retained only the synthetic result. The locked update returned 14. A simulated activation conflict returned 18 and restored all previous file hashes. A synthetic newer version marker returned 16.

Windows Application Control blocked some early unsigned probes on this PC. Protection stayed on. The later [MSVC application](../../docs/research/windows-checks.md) installed here and ran real trials. [Windows CI](https://github.com/ahmadbasyouni10/gauge/actions/runs/49505298796) checked the current-user shortcut, the move from the 0.2 installer layout to the 0.3 layout, a downgrade refusal and an installed CPU trial. The previous installer contained the current executables. This checks file ownership across versions. It does not cover old database behavior.

The [retail check](../../docs/NEEDS-AHMAD.md#3-try-it-on-a-clean-windows-pc) still needs a fresh standard-user machine without Git, Node or PowerShell 7. Test missing WebView2 and missing Visual C++ libraries separately.
