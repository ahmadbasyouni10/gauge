# Did a background encode slow down a reply?

On 15 December 2026 UTC, an RTX 3060 in Ubuntu under WSL2 wrote at a median **54.87 tokens/s** across four Quick tests without a recognized Linux app group. With one software video encode running, four more tests gave **54.80 tokens/s**. Both imply about **9.1 seconds** for 500 tokens after startup at that rate. Keep the video running for this particular workload if that difference is all that matters to you.

Every run missed the instruction check. Chat follow-up and JSON extraction passed. [Quick](checks.md) covered three checks. Running more unrelated apps or switching from WSL to Windows could change both memory pressure and latency.

The [exported kitchen ticket](kitchen-ticket.png) is the second Linux trial, recorded at 11:47:40.251 UTC. That result wrote 54.74 tokens/s. The ticket rounds to one decimal place. The runtime confirmed 33 GPU layers and returned its first token in 166 ms after loading. The recorded GPU reading after writing was 60 °C. The image came from the installed Ubuntu desktop using a copy of this result. No fresh model run.

| What the clock included | No recognized group | With rendering |
| --- | ---: | ---: |
| Writing, tokens/s | 54.87 | 54.80 |
| Range of writing speeds, tokens/s | 54.78–54.89 | 54.65–54.87 |
| Reading the prompt, tokens/s | 267.27 | 271.88 |
| First token after loading, ms | 169.5 | 167.5 |
| Server startup through readiness, s | 27.501 | 28.274 |
| Whole local test, s | 58.138 | 58.965 |

Medians by group except the ranges. The small writing difference sits inside the variation we saw across runs. The time to check the file, start a new server and run the checks matters more when the goal is a single short answer. A persistent chat has different costs.

## What ran

The [reviewed data](apps.json) include file and executable hashes, every sample, times, readings and outcomes. Each input digest identifies the private original. Each timestamp marks the machine reading after writing, before the answer checks. The study removes paths, process names, generated text and exact local IDs. No extra model download.

- **A** had no recognized Linux group. The desktop browser on Windows was outside the Linux process view. The host was in use. “A” cannot tell you how an empty desktop would perform.
- **B** added one instance of FFmpeg in Linux, decoding and encoding a looping capture of Gauge to a null sink. One thread per codec, one filter thread, 640 × 360, 12 frames/s, real-time VP9, software only. This is a modest background CPU task. It says little about playing a game, GPU rendering or running many browser tabs.
- **Order** was A B B A B A A B. A new server ran each time. The harness waited two seconds after starting the encoder and two between runs. A host check looked for games and busy graphics work before launch and watched for conflicting programs throughout. Linux checked the recorded groups before load, at readiness and while writing. No runs discarded.
- **Fixed** Qwen3.5 9B Q4_K_M on the same mounted Windows model file, llama.cpp b13171 Linux CUDA, 33 of 33 layers confirmed by the loader, 8 CPU threads, 4,096 context, F16 cache. Each timed reply used a 45-token prompt and 128 output tokens. The WSL guest reported 15.18 GiB of RAM. Device memory was 12 GiB.

## Reproduce the comparison

In **Compare open apps**, run a Quick test with the apps you normally use. Open another kind of app. From the first result select **Compare open apps → Review repeat test**. Check the file and cost, then run the second test. Keep those apps open while it runs. You can do the same using the installed CLI.

```sh
gauge recommend --model q35-9 --level quick --context 4096
# Review the cost. Use the quote from this recommendation only.
gauge test --model q35-9 --level quick --context 4096 --accept "$QUOTE"
gauge history
gauge compare-apps "$ID"
```

The CLI looks for the closest compatible test up to seven days away. A repeat initiated from a selected result keeps that baseline by ID. If it stops matching, you can start another comparison. A closer trial cannot silently replace the one you chose. [Walk the code](../../Inside-Will-It-Cook.html#activity/0) to see the difference.

The first two recorded rates were 54.78 and 54.74 tokens/s. The app shows those two individual measurements when comparing that pair. The table here includes all eight. Gauge does not estimate an app’s contribution to the difference.

To reproduce the background load in Linux, use your own short video and keep only this encoder running during B. The original source was a 10.234-second WebM. The command ends after three minutes if left running.

```sh
ffmpeg -nostdin -loglevel error -hide_banner -readrate 1 -stream_loop -1 -threads 1 \
  -i "$VIDEO" -t 180 -filter_threads 1 -s 640x360 -r 12 -an -c:v libvpx-vp9 \
  -threads 1 -deadline realtime -cpu-used 8 -crf 36 -b:v 0 -f webm -y /dev/null
```

## Windows with a browser open

On the same RTX 3060 on 15 December 2026 UTC, Windows kept reporting the browser group. Four Quick tests ran with that group present. Four others added a controlled, one-thread video encode. The writing ranges overlap. This experiment tells us what adding the encode cost while a browser was open. We never tried the browser closed on Windows.

| Windows measurement | Browser present | Also encoding |
| --- | ---: | ---: |
| Writing, tokens/s | 53.68 | 53.56 |
| Range of writing speeds, tokens/s | 53.54–54.01 | 53.44–53.66 |
| Reading the prompt, tokens/s | 509.28 | 501.57 |
| First token after loading, ms | 89.5 | 91.0 |
| Server startup through readiness, ms | 2820.5 | 2857.5 |
| Whole local test, ms | 10680.5 | 10789.0 |
| GPU after writing, °C | 60.5 | 61.0 |

These are medians apart from the ranges. [All eight records](apps-windows.json) use the same order as the Linux study. We kept the final run with its 4.4 second startup. The model missed the same instruction in all eight. Each test wrote 128 tokens with 33 confirmed GPU layers. Same file, cache, context, thread count, driver and video as above, with the Windows CUDA build. A new private profile kept the experiment out of personal results. A second lock covered the normal profile. No weight transfer.

Windows Application Control declined the unsigned comparison installer on this PC. We left that policy alone and used the [installed CLI at 629545a](https://github.com/ahmadbasyouni10/gauge/commit/629545a). That build recorded the browser but did not recognize the encoder’s Windows executable name. We recorded the extra process ourselves. Mode A has no added encoder. Mode B starts FFmpeg three seconds before the quote, uses the options above with `NUL` as the output, checks the child is still running throughout the test and records its CPU time before stopping it. Both modes wait three seconds. The group on the quote, the saved result and a fresh quote after each test agreed. Gauge cannot infer the number of tabs or what they were doing.

These samples lack the newer in-app activity record. They remain a separate experiment. The measurement does not predict performance during a game, or isolate an OS effect across builds. The [automated comparison](../../test/app-conditions.test.mjs) sorts each group separately and checks the table against the individual records.

## A different question

For the [storage comparison](storage.md), the apps stayed the same and the file location changed. This affected the time before the answer far more than the writing rate in this experiment. Keep these results separate when deciding whether to close a browser.
