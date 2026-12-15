# Unplugging a running model

15 December 2026 UTC. Installed Ubuntu x64 package in WSL2, software rendering, Qwen3.5 2B Q4_K_M, CPU only, llama.cpp b13171. The test used a private home directory, process list, desktop and network namespace. The existing weight file was mounted read-only. No host GPU, outbound network, real game or personal chat was involved.

## An interruption must not grade an answer

Start a normal writing test. As the Generate stage arrives, start an inert process with a name on the game's recognition list, inside the test namespace. Measure from the request to start that process until the owned model server disappears. Check the database, the exclusive lease and the other process independently. Stop the inert process from the test harness only after the checks.

- In `b4c9147` the first interruption took 0.72 s. In a separate repeat it took 0.80 s. Neither saved a test. The server disappeared, the lease was free and the other process was still alive.
- Without that signal, the repeat completed in 18.37 s. It wrote 128 tokens at 35.5 tokens/s and passed two of three Quick checks. The saved result says Cooked. The model selected the first word in place of the fourth.
- In `c06a9b2` the installed desktop opened that completed test, started chat and received a real question and a second unsent draft through the keyboard. During the answer the same inert signal stopped the server in 0.49 s. The completed test was still the only saved row. The partial reply stayed visible with a separate interruption notice. Focus moved to the read-only draft. The window offered no restart while the game signal was present.

These are observed times for three stops, not a latency guarantee. The [watcher](../../native/src/session/activity.rs) polls at one-second intervals. It checks for a recognized game, not a utilization spike from inference itself. A VM may not see a game on its host. The test exercises the Linux recognition and cancellation path. It does not demonstrate Windows process visibility or the effect on a real game's frame rate.

## An engine can be broken while the model is fine

1. Make an isolated copy of the completed session. Copy the original runtime with its library aliases expanded to regular files. This intentionally breaks the pinned layout. Record all 63 file digests.
2. Ask for the same CPU model. The [planner](../../native/src/plan.rs) reported `runtimeCopy` and withheld consent. No alternate installation was created.
3. Put the exact pinned Ubuntu CPU archive in the separate download cache for offline replay. From Test history choose the original model on Home. Review repair. It offered **0 model bytes**, at most **23,947,989 engine bytes**, and a **128,414,718-byte disk budget** including installation and reserve. Rounding the transfer up gives 23 MiB. Closing here left the database, original files and installation unchanged.
4. In a separate copy, accept the offer from the installed window. The app verified the cached archive and installed the engine in the second store. The network was unavailable throughout. This proves an offline cache hit, not a new network transfer.
5. After the test, the original 63 file digests were identical. The server was absent, the lease free and the database held the previous test and one new result. An ordinary `gauge recommend --model q35-2 --layers 0` rediscovered the second engine and quoted zero download bytes. The [resolver](../../native/acquire/src/runtime.rs) has one spare location. It cannot create an unbounded series of replacements.

![Installed window after the offline repair. Quick missed Follow instructions.](recovery.png)

Installed `c06a9b2`. It wrote 128 tokens at **34.56 tokens/s** with a 199 ms first token. The new result still failed the word-order task. Do not infer a slowdown from two individual measurements. The repair changed which engine directory was usable. It could not correct the model's answer.
