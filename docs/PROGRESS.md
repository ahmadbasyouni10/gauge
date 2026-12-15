# Desktop log

## 15 December 2026 · starting point

Main at 9bff0b6 had a green [three-system build](https://github.com/ahmadbasyouni10/gauge/actions/runs/49451723197). Its old web views require Git and Node, a separate runtime, and a local folder next to the checkout. A new checkout and an earlier installation on the same PC had distinct run folders. The historical 9B row was invisible to the fresh checkout. The bundled example must not be promoted to a personal measurement.

The operator's full brief is in docs/BRIEF.md in the development checkout. It includes private device paths and is deliberately excluded from distribution. Product release order is one-click decision, instrument, task evidence, discovery, community, extras. The release gate for each is the running app. No tab for planned work.

Initial removals from the desktop scope include a homepage of model tiles, the setup form, manual GPU values on launch and separate top-level routes for model discovery and past results. Existing data and the compatibility tools remain available. The competitive review and packaging spike precede a real first-run test.

## First decision · Windows, 15 December 2026 UTC

The user can open a native Home, see one model, inspect its assumptions, test it, open a local chat and release memory. Ordinary use needs no terminal. The application starts offline and only requests the transfers shown on Home. The CLI and desktop share local discovery, a profile lock, artifact verification, the inference process and SQLite. Older JSON folders import without changes. The compatibility dashboard remains available.

Evidence from a Windows 11 development PC with an RTX 3060 and Qwen3.5 9B Q4_K_M, pinned llama.cpp b13171 CUDA.

- The new native CLI imported eight measurements from the current checkout and three from another results folder. It skipped one incomplete split-model identity. A repeat import in Ubuntu under WSL created no duplicates. The 9B measurement at the end of the earlier series was 52.444982 tokens/s, with a Q8_0 cache and unrecorded context limit.
- The Windows writing trial used F16 cache, a 4,096-token context, 45 prompt tokens and 128 generated tokens. The CLI measured 52.2677 tokens/s, 105 ms until the first token and 4.052 s to launch the server. Total command time was 13.069 s including file validation. The GPU reported 1,143 MiB before the run and 1,140 MiB afterward. [Render fixture](../desktop/spec/rtx3060.json) retains that reading and two older rows for regression tests. Test fixtures are never packaged into the application.
- In a real Tauri window, clicking **Test this model** produced 48.8 tokens/s. Opening the result for chat, submitting a question about prefill and decode, and selecting **Stop & free memory** returned to Home with 48.8 tokens/s in history and no remaining llama-server. The difference between these two trials is not an estimate of interface overhead. They were sequential trials at uncontrolled load.
- A standalone GNU Windows build reached its rendered Home and shut down in 3.57 s. An isolated install with only Windows system folders on the launch path and a fresh database did the same in 2.25 s. WebView2 was already present. Signed installation, a clean laptop without WebView2 and graphics tests on other vendors remain separate checks.
- The design review rejected the first revision over result scope, confusing transfer copy and narrow theme contrast. The revised nine captures were approved. The offline [reader](../Inside-Will-It-Cook.html) includes source-driven examples and clickable paths for a sensor and a real test. It can be checked with `node docs/guide/build.mjs --check`.

**Removal pass.** Dropped the launch questionnaire, standalone benchmark and result destinations, settings in the recommendation, weight filenames as primary actions, the generic time interval, a redundant live announcement, the desktop scrollbar at 1220 × 820 and plaintext Markdown punctuation in ordinary chat replies. The light theme and contrast use the same token system. Returned the old speed reading to its correct scope. The next gate is installed test acquisition, followed by machine placement and replay.

### Acquisition and stop checks

The second isolated Windows installation launched, rendered and exited in 2,136 ms. In a separate empty profile the installed GUI selected a pinned Qwen2.5 0.5B CPU trial, accepted the displayed offer through the test button, fetched the model and b13171 CPU runtime, verified the bytes and committed a 128-token result. The CLI read it back. The 15.663 s wall time includes downloads, launch and shutdown on this connection. This is an installation check with an explicit CPU choice, not the default recommendation for this machine.

Some repeats stopped before loading. A diagnostic build distinguished a busy reading during cold window startup from a model failure. A detected game still stops the launch immediately. High GPU use alone now triggers up to three additional samples, 500 ms apart, and never admits work without a quiet reading. Reproduced the transient, sustained and game cases in the sensor tests. The compatibility CLI benchmark now uses the same profile lock. Windows Code Integrity event 3077 stopped the subsequent unsigned desktop build on this host before the app executed. The previous installed runs do not certify that binary. The installation path is exercised again in native CI.

## Inspect, replay, explain · 15 December 2026 UTC

**Inspect memory** quotes the displayed file again. It keeps the baseline still while the user moves layers. **Live** refreshes sensor readings. Shared-memory machines have a single vessel. Only the driver can animate the fan. A changed memory budget on Home can withdraw an offer. It cannot silently choose a new download. The desktop pauses heavy drawing during measurement. Open **Replay test** on a recorded result or use **Setup details → Run X-ray** on an installed file.

- An isolated Windows installation rendered Home and shut down in 2.942 s with only system folders on PATH. This was the revised build at af95730. WebView2 was present. Earlier unsigned probes were blocked by Windows policy. No policy was changed.
- The [offload sweep](research/local-splits.md) covered the CPU, partial GPU placement and all 33 layers requested. [Recording](research/observer.md) cost 0.47% of generation speed in the paired study of c01b231. A separate [installed display test](research/cadence.md) measured 164.950 callbacks/s in the revised focused desktop window. These numbers have different denominators and builds.
- [Real X-ray runs](research/xray-view.md) included a 9B CUDA graph and a 0.5B CPU graph. In the installed Windows window, the first 9B lookup dimensions changed from 4,096 × 6 × 1 × 1 to 4,096 × 1 × 1 × 1 between passes. Decode position 1,302 was a view with a zero dimension. The viewer preserves that empty output. It cannot identify the executing device from the result buffer.
- The [solver](research/fluid.md) was tuned with the hidden controls and recorded after rapid reversals. The design review rejected a clipped spill, excessive heat ripples and jumping readouts. The revised recording passed review. Eight simulated machines exercised alternate layouts. The 92 °C profile is a simulation. A second review found stale setup actions, old bubbles after a rewind and a line across a lost sensor reading. Replayed each with [delayed bridge responses and canvas checks](../desktop/spec/transitions.spec.mjs).

**Removal pass.** Removed the periodic wave, speculative speed outside the measured range, duplicated buffer labels and off-screen progress messages during file changes. Dropped false estimates from short generations and contradicted placements. A pending offer cannot start X-ray. The next gate is correctness on the exact setup and a controlled task comparison. Speed alone still earns no top verdict.
