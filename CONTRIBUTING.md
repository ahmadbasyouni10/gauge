# Contributing to Gauge

## Check a change without a GPU

Start with a clean checkout and Node 24. The viewer and tests use built-in modules. These commands do not install models or agents.

```sh
node --test
node coding/tasks/check.mjs
node --test coding/tasks/references.mjs
node server/report.mjs Baseline.json Gauge.html --coding
```

Open `Gauge.html`. Check the five-task results and the separate regression. Move the deadline from 20 to 30 seconds. Inspect a failing patch with the keyboard. Narrow the window and confirm the tables scroll within their panels. Load an invalid JSON file, then confirm the previous report is still usable.

For [native changes](native/README.md) run `cargo test --locked`, `cargo fmt --all -- --check` and `cargo clippy --all-targets --locked -- -D warnings` in `native`. The [test workflow](.github/workflows/check.yml) targets Linux, Windows and macOS. A passing unit test on a hosted runner cannot establish support for a GPU backend. Report what you actually tested, including WSL versus a native install.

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
