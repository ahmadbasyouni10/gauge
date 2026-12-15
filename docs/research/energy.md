# What the GPU used while answering

Four requests on one RTX 3060, 15 December 2026 UTC. In both orders, Qwen3.5 2B returned 128 tokens sooner and the GPU counter rose less than for 9B. The test measures energy during a writing exercise. It says nothing about which answers were better.

| File | Client time | GPU counter change | Scaled Wh per 1,000 output tokens | Last temperature |
| --- | ---: | ---: | ---: | ---: |
| Qwen3.5 2B | 845 ms | 111.461 J | 0.24 | 55 °C |
| Qwen3.5 9B | 2,550 ms | 403.159 J | 0.87 | 58 °C |
| Qwen3.5 9B | 2,572 ms | 422.876 J | 0.92 | 59 °C |
| Qwen3.5 2B | 869 ms | 130.184 J | 0.28 | 58 °C |

[Recorded requests and idle counter observations](energy.json) · [Arithmetic and display checks](../../desktop/spec/energy.spec.mjs) · [Recorder](../../native/src/trace/energy.rs)

![The installed Ubuntu app at the end of the first 9B recording. The board reads 58 °C and the reply used 403 J.](energy.png)

These are the raw counter differences at the precision reported by the driver. The decimals say nothing about electrical accuracy. The second 2B reading was 16.8% larger than the first while the client interval grew 2.8%. Two observations per file cannot explain that difference. The rate does not enter the recommendation.

Open the energy disclosure to see the **2.55 s** interval for this reply. The **30.02 s** recording also includes model startup. The **169.8 W** at the cursor is a single driver reading. Gauge never multiplies it by the recording duration. The [independent recording overhead study](observer.md#ubuntu-under-wsl2-with-energy-sampling) used 80 writing samples on the same GPU.

## Scope

On this PC, the Linux CLI from [f3e94cb](https://github.com/ahmadbasyouni10/gauge/tree/f3e94cb) ran inside Ubuntu under WSL2, without network access, on driver 621.24. Both files used Q4_K_M, llama.cpp b13171 Linux CUDA, 4,096 context, F16 cache, eight processor threads and a confirmed full GPU split. File verification and server launch happened before the request. Each trial used a new process. WSL reported a stable app mix. It cannot identify every process on the Windows host.

The client sent the [same writing request](../../native/src/session.rs) each time. No grading followed these four speed-only trials. NVIDIA's [cumulative energy reading](https://docs.nvidia.com/deploy/nvml-api/latest/api/group__nvmlDeviceQueries.html) covers the GPU since the last driver reload. Gauge keeps the **difference** between the loaded and final readings. Only that difference enters the saved recording. It includes the prompt, generation and any other activity on that GPU. It cannot measure an individual process, the CPU, battery drain or the whole computer.

The second row illustrates the timing. The request started at 27,464 ms and the HTTP worker read the final marker at 30,014 ms. The recording ended at 30,020 ms. The first poll could have started at 27,460 ms. The polling window therefore includes up to 12 ms outside the request, allowing for rounding at both ends. This bounds the client's extra time, not the freshness of the hardware reading.

To scale the second row, divide 403,159 millijoules by 3,600 to express the energy in milliwatt-hours. Divide that by 128 output tokens. The result is 0.8749 milliwatt-hours per output token, equivalent to 0.8749 watt-hours per 1,000 output tokens. A longer reply could have a different rate.

## Why a short request needs a warning

A separate five-second probe here on 15 December made 325 reads of `nvmlDeviceGetTotalEnergyConsumption`. It paused for 12 ms between calls. With no Gauge inference running, it saw 50 changes. The 49 intervals between changes ranged from 91.46 to 108.61 ms, median 100.29 ms. This is an observation on one driver, under one load. It does not bound the age of the readings during a test. [Research on other NVIDIA cards](https://hotcarbon.org/assets/2026/paper-46.pdf#page=3) also found stale readings and sensitivity to polling frequency. Faster polling does not guarantee better measurements.

The normal recorder reuses its existing samples. It asks for no energy readings in the token callback. Gauge hides this figure for a missing or reset counter, incomplete adapter enumeration, a change of visible device details, an ambiguous match or an unconfirmed placement. A request must last at least half a second and the extra polling interval can be at most 50 ms and at most 5% of the request. Those are exclusion rules, never an error estimate. The replay omits a scaled value for a short output or mismatched placement. It never multiplies a single wattage by the elapsed time.

A [thermal slowdown flag](https://docs.nvidia.com/deploy/nvml-api/latest/api/group__nvmlClocksEventReasons.html) is separate from temperature. Only an active hardware or software thermal flag supports “Slowed by heat”. Both must be supported and inactive for a negative reading. None of these four trials recorded a positive sample. Brief slowdowns between samples remain possible. This is a short test, with no evidence about hours of sustained use.

## Reproduce the pair

Use verified local files and an idle machine. Review `gauge recommend --model q35-2` and `gauge recommend --model q35-9` for cost, GPU choice and layer counts. Keep the same driver, open apps and settings. Do not run the instructions in parallel.

```sh
gauge test --model q35-2 --speed-only --output small-first.json
gauge test --model q35-9 --speed-only --output large-second.json
gauge test --model q35-9 --speed-only --output large-first.json
gauge test --model q35-2 --speed-only --output small-second.json
```

Open **Test history → a saved test → Replay test**. The same data is available in `trace.energy.mj` and `trace.finishedMs`. A missing energy measurement stays missing.
