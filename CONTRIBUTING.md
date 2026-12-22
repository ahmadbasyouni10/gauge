# Contributing to Gauge

You don’t need a graphics card, a model or Rust to help. Start by looking at the app with sample data.

```sh
cd desktop
pnpm install --frozen-lockfile --ignore-scripts
pnpm run demo
```

Open <http://localhost:4320>. The menu in the corner switches between one real RTX 3060 and eleven simulated computers, including a Mac, an AMD card and a PC with no graphics card. Every number in it was saved from a real test or computed by the same planner the app uses. It needs Node.js 24 and pnpm 11.

## Pick something

| If you have | You could | Where |
| --- | --- | --- |
| Ten minutes and any computer | Run one test and share the result. Reports from a Mac, AMD or Intel GPU are the biggest gap. | [Rigs like yours](docs/rigs.md) |
| Ten minutes | Add a missing logo. Aider, Pi and Hermes Agent still show a letter. | `desktop/src/logos` and `desktop/src/logos.ts` |
| An hour | Add a model that Gauge doesn’t list. | `native/data/models.json` and the [review steps](docs/research/reviewing.md) |
| An hour | Add a coding tool, app or runtime to the directory. | `native/data/directory.json` |
| An evening, some TypeScript | Improve a screen. Try it on every simulated computer and at 480 px wide. | `desktop/src` and the [design rules](docs/BIBLE.md) |
| An evening, some JavaScript | Add a coding task with hidden checks. | `coding/tasks` and [Propose a task](#propose-a-task) |
| An evening, some Rust | Add an answer check or teach Gauge about another graphics card. | `native/src/checks` and `native/sensors` |

Bigger ideas that need an owner: temperature and power readings on Mac, AMD and Intel, image and audio models, tests that use your own files, and a second runtime beside llama.cpp. Open an issue before you start one of these so we can agree on the size.

## How it fits together

The [code tour](docs/CODE-TOUR.html) (open your copy in a browser, GitHub only shows its source) follows one test from the button to the result. In short:

- `desktop/src` draws the window in TypeScript, with no framework.
- `desktop/src-tauri` connects the window to the Rust side.
- `native` reads the hardware, picks a model, runs llama.cpp, grades answers and stores results. The `gauge` command uses the same code.
- `coding` runs real coding tools against small bugs.

## Check your change

| You changed | Run |
| --- | --- |
| The window | In `desktop`: `pnpm exec playwright install chromium` once, then `pnpm run build && pnpm test` |
| Rust | In `native`: `cargo test --locked`, `cargo fmt --all -- --check` and `cargo clippy --all-targets --locked -- -D warnings` |
| The browser version or coding tasks | `node --test` and `node coding/tasks/check.mjs` |
| Code quoted in the offline guide | `node docs/guide/build.mjs`, then commit the updated page |

Pull requests run [the same checks](.github/workflows/check.yml) on Windows, Ubuntu and macOS, then install and open the app on each. Those machines have no GPU. If you tested on real hardware, say which.

Three rules decide most reviews:

1. A number says where it came from. Measured, estimated and published are different words.
2. A missing reading stays missing. Don’t show a zero.
3. A failed answer stays visible, even when the model was fast.

## Review a model without downloading weights

Take the repository and full revision from the catalog issue, then pick one precision from that revision. The [maintainer example](native/examples/review.rs) makes up to three public metadata requests. It prints a JSON report without changing your catalog, launching a model or opening the app database.

```sh
cargo run --quiet --locked --manifest-path native/Cargo.toml --example review -- \
  --online bartowski/Qwen2.5-1.5B-Instruct-GGUF 9eadc66189c7641e1ddd226b8267a9119b2ce2d4 Q4_K_M
```

Check the [review procedure](docs/research/reviewing.md) before proposing an addition. A listing can justify inspecting an exact file. It cannot prove the file is safe to run, the author has the right license, or a particular GPU can use it.

## Propose a task

1. Start from a small public bug you can redistribute. Use an original minimal reproduction. Keep personal data, employer code and credentials out of prompts, files and test fixtures.
2. Define the allowed files and observable behavior before writing the solution. Keep visible examples, held-out edge cases and an independent reference. Ensure the starter fails for the intended reason. Check that the reference passes on more than one input.
3. Follow [the fixture layout](coding/tasks/README.md). Use a fresh task ID for an incompatible change. Existing fingerprints bind old reports to the exact inputs and grader. Keep post-study probes separate until the next version.
4. Record machine and runtime versions, weights and quantization, model placement, context, client versions, permissions and budgets. Reverse task order for a second round. Include failures and unfinished attempts. Compare results only for equivalent workloads.
5. Explain one failure in the proposed change. Include the smallest useful diff and a command that reproduces the behavior. Separate a measured result from a hypothesis about its cause.

## Protect local data

Review code before running it. The client runner expects trusted local binaries, configuration and fixtures. Imported reports are for display. Never treat them as executable input. The sandbox limits filesystem and network access. It cannot prove a generated program is harmless or the grader is tamper-proof.

Do not commit model weights, unreviewed reports, transcripts, device identifiers or binaries. Keep experiments under `runs/`. Check `git diff --cached --check` and inspect the staged files before a commit. The public examples include candidate source and measurements, so inspect licenses and provenance before redistributing them.
