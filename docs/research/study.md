# What the first five seconds must teach

Research log, 15 December 2026 UTC. Observations are specific to the interfaces and versions visited. They do not rank models.

## What already exists

| Product | What was exercised | Borrow the principle | Where to differ |
| --- | --- | --- | --- |
| [llmfit](https://github.com/AlexsJones/llmfit) | Ran 1.1.26 on Windows, `recommend --limit 4 --json`. Verified its release digest. | Each candidate carries an estimate basis down to effective context and bandwidth. | Three of four entries in this sample used AWQ. A GGUF-only path must reject incompatible candidates before ranking. |
| [whichllm](https://github.com/Andyyyy64/whichllm) | Ran 0.6.10 in an isolated Python environment, `--top 3 --json`, and visited its [picker](https://whichllm.app/). | Named artifact, quantization and usable VRAM, plus local-match status. It detected both the NVIDIA and the small integrated AMD adapter. | The first candidate was a pair of Q5 shards totaling 42,378,167,072 bytes. The available dedicated memory was 12,240,656,794 bytes. Expose the host cost of offloading and the download before asking a user to try it. |
| [CanIRun](https://canirun.ai/) | Opened the live picker. It identified the RTX 3060 without a form. | Lead with the detected machine and let the owner correct it. | Browser detection alone cannot establish how much VRAM a game is using. |
| [LLMGauge](https://llmgauge.dev/recommendations) | Entered 8 GiB and no dedicated GPU in the Windows form. In this browser it stayed at the initial prompt on submission. | Clearly separate example inputs from scans. Distinguish shared memory. | Always give immediate progress or an actionable reason nothing ran. |
| [BenchLoop](https://bench-loop.com/runs) | Opened the live run feed and inspected two Qwen4 variants on a Radeon. No log-in or uploads. | A run is a portable recipe. Attach the quant, runtime and hardware. | Never infer a local pass from someone else's recipe. |
| [LocalScore](https://www.localscore.ai/download) | Tried the Windows download flow and 0.9.3 CLI. The own-file path works without a model bundled into the executable. | Name the memory cost up front and keep the first-token and generation timings separate. | Make local-only testing the default. |
| [LM Studio](https://lmstudio.ai/docs/app/basics/download-model) | Checked its Windows choices in a browser and launched a temporary copy from the signed 0.4.31 installer. | A person sees the exact variant before committing disk space. | Make the first call on the file choice and let the user change it. |

There is no gap for another list of models that might fit. The interesting test is whether someone can leave with a working local setup, then inspect the proof for the exact file under their normal desktop load. That bet fails if the recommendation still depends on entering a memory budget or on attaching an unrelated published score.

## Interface references

Web visits, public product screenshots and documentation. These were design references. We did not benchmark these products against each other or copy their assets.

- [Jan](https://docs.jan.ai/desktop/manage-models) keeps cancel visible throughout acquisition. [Ollama](https://ollama.com/blog/new-app) moves less common context choices out of the initial action.
- [HWiNFO](https://www.hwinfo.com/) distinguishes the current sample from minimum and peak. [Afterburner](https://www.msi.com/support/technical_details/VGA_MSI_Utility_Afterburner) binds a slider to its number. Keep the value next to the thumb without making the track move.
- [CAM](https://nzxt.com/software/cam) and [iStat Menus](https://bjango.com/mac/istatmenus/) support a glance before a drill-down. [btop](https://github.com/aristocratos/btop#screenshots) aligns time axes. [nvtop](https://github.com/Syllo/nvtop) preserves which adapter a measurement belongs to.
- [3DMark](https://benchmarks.ul.com/3dmark) selects a relevant test. [Geekbench](https://browser.geekbench.com/) separates CPU and GPU results. [Cinebench](https://www.maxon.net/en/cinebench) makes a workload visible. [Blender Open Data](https://opendata.blender.org/) makes its measurement source inspectable.
- [Artificial Analysis](https://artificialanalysis.ai/leaderboards/models) separates time, intelligence and price axes. [Arena](https://arena.ai/leaderboard) separates use cases. [LiveBench](https://livebench.ai/) versions the evaluation. [SWE-bench](https://www.swebench.com/verified.html) and [Terminal-Bench](https://www.tbench.ai/leaderboard/terminal-bench/2.0) make a harness part of the comparison. [Epoch](https://epoch.ai/benchmarks) pairs plots with data sources. Link out where reuse rights are unclear.
- [Linear](https://linear.app/now/how-we-redesigned-the-linear-ui) aligns controls and uses tonal steps. [Raycast](https://www.raycast.com/raycast-vs-alfred) hides secondary commands until requested. [Codex](https://learn.chatgpt.com/docs/long-running-work?surface=app) uses named effort levels at the point of action. The resemblance to a particular slider's physical feel is an aim, not a measurement.
- The design lead reviewed [Abyss](https://developers.openai.com/showcase/abyss), [Afterlight](https://developers.openai.com/blog/building-afterlight-with-astra) and [Strata](https://developers.openai.com/showcase/strata) as case studies. Use coupled motion, a visible meniscus and stable orientation during changes of scale. Do not play an unrelated animation just because the app is idle.

Initial design veto. The old screen hid the answer below a large hardware banner, offered three identical file actions, and paired a used-space bar with a free-space value. Require a single reading edge, one offered experiment and an unambiguous used / total scale. Keep past tests distinct from a current sensor and a proposed allocation.

The 0.9.3 LocalScore executable completed one CPU-only repetition on a verified Qwen2.5 0.5B Q4_K_M, 15 December UTC. The final summary reported 106.64 generated tokens/s, 547.00 prompt tokens/s and 2,598.86 ms to the first token. Submission was disabled with `--no-send-results`. Its stdout included warm-up prose and a summary alongside JSON. Expect the exact output contract from the pinned runtime. LM Studio 0.4.31 reached the native welcome screen. It offered one Get Started button and a terms notice. Stopped before accepting terms, without downloading another model for LM Studio.
