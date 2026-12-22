# Gauge

Gauge finds the AI model that works best on your own computer. It tests each one and shows you which answers it got wrong.

<!-- Ahmad’s README introduction goes here. -->

![The Results screen ranks the models tested on one RTX 3060 by correct answers and by speed.](docs/screens/results.png)

- **Pick.** It reads your graphics card and free memory and suggests one model that should fit.
- **Test.** It times a reply and checks three answers. You see which ones it got wrong and why.
- **Compare.** Your tests become a ranking of speed, memory and correct answers on your machine. Each number says if it was measured or estimated.
- **Use.** Chat with the model you picked. It runs on your computer and nothing you type leaves it.

[Watch the 49-second film](docs/launch/gauge-film.mp4) or [try the interface in a browser](CONTRIBUTING.md) with saved results.

## Install

Everything is on the [0.4.0 release page](https://github.com/ahmadbasyouni10/gauge/releases/tag/v0.4.0). You don’t need Git, Node or a GitHub account.

| Your computer | Download |
| --- | --- |
| Windows 11, 64-bit | [Gauge-0.4.0-windows-x64-offline-setup.exe](https://github.com/ahmadbasyouni10/gauge/releases/download/v0.4.0/Gauge-0.4.0-windows-x64-offline-setup.exe) |
| Mac with Apple silicon, macOS 13.3 or later | [Gauge-0.4.0-macos-arm64.zip](https://github.com/ahmadbasyouni10/gauge/releases/download/v0.4.0/Gauge-0.4.0-macos-arm64.zip) |
| Ubuntu 24.04 or later, 64-bit | [gauge-desktop_0.4.0_amd64.deb](https://github.com/ahmadbasyouni10/gauge/releases/download/v0.4.0/gauge-desktop_0.4.0_amd64.deb) |

Gauge isn’t signed yet, so Windows and macOS will warn you the first time. Here is what each one shows.

**Windows**

1. Open the file you downloaded.
2. If you see “Windows protected your PC”, choose **More info**, then **Run anyway**.
3. Finish the setup with **Open Gauge** selected.

If the message says **Smart App Control** blocked it, Windows has [no exception for a single app](https://support.microsoft.com/en-us/topic/what-is-smart-app-control-285ea03d-fa88-4d56-882e-6698afdb7003). Leave it on. Use the Ubuntu version inside [WSL](https://learn.microsoft.com/en-us/windows/wsl/install), which opens in a normal window, or wait for a signed release.

**Mac**

1. Open the ZIP and drag **Gauge** to **Applications**.
2. Open it. macOS says it can’t check the app. Choose **Done**.
3. Open **System Settings → Privacy & Security** and scroll to **Security**. Choose **Open Anyway** next to Gauge and enter your password. [Apple’s instructions](https://support.apple.com/en-us/102445) show the same steps.

**Ubuntu**

```sh
sudo apt install ./gauge-desktop_0.4.0_amd64.deb
```

Then open **Gauge** from your apps, or run `gauge-desktop`.

To check a download, compare its SHA-256 with `SHA256SUMS.txt` on the release page.

## Your first test

1. Home names one model with its download size. Choose **Download & test**. If the model is already on disk, the button says **Test this model**.
2. Wait for the [Quick test](docs/research/checks.md) to finish. It writes a reply and answers three questions.
3. Read the [verdict](docs/research/verdict.md). **Cooking** means every answer was right and the replies were quick. **Simmering** means right but slower. **Cooked** means it got one wrong or was too slow to use. Open a chat, or look at **Results** to compare it with your other tests.

[Using Gauge](docs/using-gauge.md) covers replays, comparing two setups, finding more models and sharing a result.

## What has been tested

| Computer | What ran |
| --- | --- |
| Windows 11 and Ubuntu (WSL) with an RTX 3060 | Real models, start to finish |
| Windows, Ubuntu and Mac build machines | Every release installs and opens. No GPU tests. |
| Mac GPU, AMD, Intel | Not run on real hardware yet. [Your report would help.](CONTRIBUTING.md) |

## What it gets wrong

- Gauge can overlook a better model outside its [catalog](native/data/models.json). **Machine → With model** estimates the fit. Move the slider and open **How this estimate works** to see which [conversation buffers](docs/research/cache-sources.md) would move. Other apps can claim memory before loading.
- A chat verdict can’t predict [coding performance](coding/README.md). In [one RTX 3060 study](docs/research/paired-results.md), Qwen4 35B with OpenCode passed the visible CSV tests twice. Both attempts failed hidden tests.
- A bigger file can still miss the same question. See the [three 4B files](docs/research/precision.md), [Windows chat checks](docs/research/windows-checks.md), [Linux chat checks](docs/research/chat-results.md) and [two 9B files on repairs](docs/research/linux-repairs.md).
- The [install checks](docs/research/ci.md) use build machines. A model can still fail to load with your graphics driver. [See what happened](docs/research/driver.md) when a real GPU reported its temperature but the engine couldn’t use it.

## Help build it

You don’t need a GPU. [CONTRIBUTING](CONTRIBUTING.md) has small, well-described places to start, including adding a model, a logo or a result from your own computer. `pnpm run demo` opens the whole interface in your browser with sample data.

To run from source, install the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/), stable Rust, Node.js 24 and pnpm 11.

```sh
cd desktop
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
cargo run --release --locked --manifest-path src-tauri/Cargo.toml
```

[How the code works](docs/CODE-TOUR.html) and [Offline guide](Inside-Will-It-Cook.html) (download, then open in a browser) · [Command line](native/README.md) · [Browser version](docs/legacy-node.md) · [Security](SECURITY.md) · [MIT license](LICENSE) · [Notices](NOTICES.md)

Ahmad built Gauge with Codex and Claude Code.

<!-- Reserved for Ahmad’s About page. -->
<!-- Reserved for Ahmad’s photo of the test PC. -->
