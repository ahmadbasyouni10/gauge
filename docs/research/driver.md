# A sensor can see a card the engine can’t use

On 15 December 2026 UTC the installed Linux app could read the temperature and memory on an RTX 3060. In one test the engine lacked its driver library. In another, the library existed but the engine couldn’t find the GPU. These are different failures. They should both stop a person from spending several gigabytes on a model for an engine that cannot use it.

## Known missing library

The local file was Qwen3.5 2B Q4_K_M. A verified CPU engine was available. The app ran with an empty database.

| Build | What happened on the opening screen |
| --- | --- |
| `dad3eda` | [The old offer](driver-old.png) quoted another 788 MiB for the CUDA engine. The cost was 825,415,538 bytes. I left the button alone. |
| 2720e64 | The first fix blocked the transfer. It still left the user with an unusable recommendation for a different file. |
| 6780e80 | [Auto priced the processor](driver-offer.png) before comparing files. The engine and model together required zero download bytes. |
| 84b0ccf | A new profile repeated the test and kept the task name in the offer. The graphics readings remained available in Inspect. |

The [first completed test shown here](driver-test.png) and the [repeat](driver-repeat.png) both used llama.cpp b13171-linux-cpu, 8 threads, a 4,096-token context and the same Quick chat test. A 128-token reply came first. Each answer check ran separately. The two measurements are individual observations. They do not isolate the effect of changing the UI.

| Writing sample UTC | First token | Writing | Answer checks | Recorded duration | Verdict |
| --- | ---: | ---: | ---: | ---: | --- |
| 18:30:47 | 203 ms | 35.06 tokens/s | 1.614 s | 18.743 s | Cooked, 2 of 3 passed |
| 18:43:33 | 226 ms | 31.97 tokens/s | 1.772 s | 20.386 s | Cooked, 2 of 3 passed |

Both chose the first word instead of the fourth. The other checks passed. The controller saw the server start and exit, then acquired the released profile lock and read the one saved result from SQLite. A previous verification attempt had checked the lock too early, as soon as the server disappeared. Waiting for the saved row **and** the free lock is part of the test.

## Driver present, engine cannot use the device

I ran a separate trial at 18:42 UTC and repeated it at 18:55 UTC. The pictures show the repeat on build `95a16c1`. I exposed the real CUDA library in the WSL driver directory without registering that directory in the isolated Linux loader cache. The verified b13171 Linux CUDA runtime was visible read-only. This profile had no models and no network access.

1. [Home](driver-9b.png) offered Qwen3.5 9B Q4_K_M, 5,680,522,464 model bytes and no engine download. It displayed measured temperature, the estimated memory left after loading and the cost.
2. I clicked **Download & test**. [The device check failed](driver-refused.png). On the repeat the screen said the engine couldn’t find the selected GPU. The first build reported a generic graphics problem. Neither run loaded a model.
3. I chose **Check processor instead**. [The same file returned](driver-processor.png) with a processor estimate of 5.9 GiB. The original download size remained visible. I did not accept this second offer.

The test ended with no model directory, no measurement in SQLite, no llama-server and a free inference lock. The device listing is a short-lived process. A successful listing cannot prove the model fits. The [worker](../../native/src/session.rs) checks the selected device, available memory, apps and remaining storage again before the transfer. It checks placement again before loading. The [runner](../../native/runner/src/launch.rs) still verifies the device at launch.

## Boundaries

These were installed x64 Debian package runs under Ubuntu on WSL, with WebKitGTK rendering into a private Xvfb display. I exposed the real WSL device and management library, with a new process, filesystem and network namespace for each trial. I changed only what the test process could see. I did not change the Windows driver, the host loader cache or a user profile. Linux reported about 15.2 GiB of system memory. That is the WSL budget. Windows has a separate view.

No physical card was unplugged. The [inspector tests](../../desktop/spec/machine.spec.mjs) replay a real measurement with a simulated device loss or library failure during a manual placement. The [worker tests](../../native/src/session/device_tests.rs) use short local fixtures to check cancellation, a reported shortage and changes to an already checked file. None of these simulations produces a model score.
