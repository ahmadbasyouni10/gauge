# Gauge

Gauge picks a local AI model for your computer and the job you want it to do. See the download size, test the answers and start a private chat. If two files pass, you can see which one wrote faster.

<!-- Ahmad’s README introduction goes here. -->

![Gauge recommends Qwen3.5 2B for JSON extraction. It matched the 9B on all three checks and wrote the test sample at 171.1 tokens per second.](docs/desktop.png)

*The installed Ubuntu app under WSL2, using [real results on one RTX 3060](docs/research/tasks.md). [Setup details](docs/research/choice.png) shows the two measurements.*

## Install the desktop preview

Sign in to GitHub and open the newest [successful Gauge build on `main`](https://github.com/ahmadbasyouni10/gauge/actions/workflows/check.yml?query=branch%3Amain+is%3Asuccess). Under [Artifacts](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts), download your ZIP and extract it. The last number is the build attempt. Downloads expire after one day. If yours has expired, [build from source](#build-from-source).

| System | Artifact | After extraction |
| --- | --- | --- |
| Windows x64 | `Gauge-x86_64-pc-windows-msvc-1` | Run the file ending in `offline-setup.exe`. Leave **Open Gauge** selected. |
| macOS 13.3+ on Apple silicon | `Gauge-aarch64-apple-darwin-1` | Extract the inner ZIP. Drag **Gauge.app** to Applications. |
| Ubuntu x64 | `Gauge-x86_64-unknown-linux-gnu-1` | Install the `.deb` with your package manager. Open **Gauge**. |

Windows setup is unsigned. Apple hasn’t notarized the Mac app. Keep system protections on. The Windows installer includes a processor engine that works without the [Visual C++ runtime](native/acquire/README.md#what-the-runtime-still-needs). On a new setup, check the file and engine sizes on Home before you agree to a download.

## Try one model

1. Review the download on Home. To reuse a matching model, open **Setup details → Choose model folder**.
2. Choose **Test this model** if everything is on disk. Otherwise, **Download & test** gets the missing files. **Download engine & test** means you already have the model. The [Quick test](docs/research/checks.md) times a reply and checks three answers.
3. Read the [verdict](docs/research/verdict.md). Choose **Open chat** to start a conversation. If an answer failed, **Check alternatives** shows another option when available. You can also [try the saved copy](docs/research/handoff.md) with the missed questions in view.

Open **Test history** to replay a run or find older tests. Coming from the browser version? Choose **Import earlier Gauge results** and pick your original `runs` folder. A speed test tells you how fast the file wrote. It can’t tell you if an answer was right.

To test one job, change **What should the model do?** under the first recommendation. Try JSON extraction, tool requests, arithmetic or record lookup. Each asks [three questions](docs/research/checks.md). A tool test checks what the model would request. Nothing runs on its behalf. [Inspect the answers](Inside-Will-It-Cook.html#concepts/jobs) from five measured files in the offline guide.

Gauge [verifies downloads](native/acquire/README.md) from Hugging Face and GitHub. Tests and chat run locally. Stop clears the conversation and draft. They also clear ten minutes after opening chat or receiving the last reply, even if you’re typing.

Open **Inspect memory** to see how a different split would fit before starting anything. In a result, **Replay writing test** shows the recorded readings. In Test history, choose **Replay test**. On supported NVIDIA GPUs the recording also shows [energy during one reply](docs/research/energy.md).

Want to keep a browser or editor open? Choose **Compare open apps** in a result to repeat the test under different conditions. The [Windows and Linux measurements](docs/research/apps.md) show how much a background video encode changed writing time.

To [save a result as an image](docs/research/kitchen-ticket.png), open **Test history → a result → Kitchen ticket** under **Measured setup**. Review the picture and choose **Save PNG**. Give it a new name. Gauge won’t replace an existing file.

Open [Explore](docs/inventory.md) to compare files on this computer. Pick a task under **For you** to see what passed here. Choose **All files** to see failures and files you haven’t tested. A selection goes back to Home for a fresh estimate.

Choose **Explore → Sources & updates → Check GitHub** to see [which reviewed files changed](docs/research/reviewing.md#same-app-new-choices). Turn on the daily check there to refresh the list when you open Explore. The [public catalog check](docs/research/freshness.md) runs independently of community submissions. The first recommendation works offline.

For [new listings](docs/research/listings.md), open **Explore → New → Find on Hugging Face**. Check the latest public files directly or paste a repository like `unsloth/Qwen3.5-0.8B-GGUF`. Gauge can [check other sizes](docs/research/publishers.md) of a reviewed model. For some unfamiliar files, **[Estimate memory](docs/research/memory.md)** checks the original model’s settings without downloading weights. Other files keep their size and source. **GitHub releases** checks a tool without installing it.

In Explore, [Rigs like yours](docs/rigs.md) compares reviewed reports by hardware. The five initial reports came from Gauge’s own Windows tests. You can inspect the exact data before sharing a result. Submitting it takes a separate action on GitHub.

## What it gets wrong

- Gauge can overlook a better model outside its [catalog](native/data/models.json). **Inspect memory → With model** estimates the fit. Move the slider and open **How this estimate works** to see which [conversation buffers](docs/research/cache-sources.md) would move. Other apps can claim memory before loading.
- A chat verdict can’t predict [coding performance](coding/README.md). In [one RTX 3060 study](docs/research/paired-results.md), Qwen4 35B with OpenCode passed the visible CSV tests twice. Both attempts failed hidden tests.
- A bigger file can still miss the same question. See the [three 4B files](docs/research/precision.md), [Windows chat checks](docs/research/windows-checks.md), [Linux chat checks](docs/research/chat-results.md) and [two 9B files on repairs](docs/research/linux-repairs.md).
- The [install checks](docs/research/ci.md) use build machines. A model can still fail to load with your graphics driver. [See what happened](docs/research/driver.md) when a real GPU reported its temperature but the engine couldn’t use it.

## Build from source

Install the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/), stable Rust, Node.js 24 and pnpm 11. Run from the repository root to open Gauge.

```sh
cd desktop
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
cargo run --release --locked --manifest-path src-tauri/Cargo.toml
```

[Command line](native/README.md) · [Original Node.js dashboard](docs/legacy-node.md) · [Offline guide](Inside-Will-It-Cook.html) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT](LICENSE) · [Notices](NOTICES.md)

Ahmad built Gauge with Codex.

<!-- Reserved for Ahmad’s About page. -->
<!-- Reserved for Ahmad’s photo of the test PC. -->
