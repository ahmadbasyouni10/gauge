# A demo on the RTX 3060

**Can this PC run a model that follows directions?** Open [the chapter player](index.html) from a local checkout, or play the [45-second MP4](Gauge-45s.mp4) directly. The pause image is a frame from 16.7 seconds. The video starts with the 9B. [Three drafts for LinkedIn](posts.md) are for Ahmad to edit and post.

## Run it on Windows

1. Save your work. If a game is running, use the film. Leave other everyday apps as they are. Check the [installation notes](../../README.md#install-the-desktop-preview). Use **Start → Gauge**. If the OS refuses the unsigned preview, leave the protection on and use the recording.
2. Choose **Chat** and **Quick** on Home. To reuse an existing file, open **Setup details → Choose model folder**. Choose the directory that contains `Qwen3.5-9B-Q4_K_M.gguf`. On the demo PC this is the **LocalAI** folder alongside the checkout. The Windows app uses it directly. Nothing needs to run in WSL for this.
3. If Home chose a different file, go to **Explore → All files**. Search for `Qwen3.5 9B Q4_K_M` and select the row with that exact precision. Use **Check fit on Home** or the offered review action. In **Setup details**, check the filename, engine and maximum transfer. If it needs a download, stop here for the offline demo. The file on this PC has 5,680,522,464 bytes. A matching name alone proves nothing.
4. Choose **Inspect memory → With model**. Move **Where the model runs** toward Processor and back. Then use the model name to preview **Qwen4 35B A3B · IQ3_XXS**. Move the slider toward GPU. The dashed budget and the numbers explain any spill. If it fits on another machine, show that. If no separate GPU is available, explain the single pool. No weights are transferred by previewing a split.
5. Use the **Home** arrow to discard the preview. Confirm the 9B and its cost. Choose **Test this model**. With an older result this may read **Test again** or **Retest**. Gauge checks the file, times a reply and checks three answers. During the timing it pauses the detailed animation. Read the result you actually get. **Cancel** stops an unfinished test. A completed test unloads the model.
6. If there’s time, open **Replay writing test** to see recorded activity. To repeat a particular correction, open **Test history**. A failed check stays visible. If you open chat, choose **Stop & free memory** before returning to a game. Copy anything useful first. Stop clears the conversation and draft.

If a download stalls, the disk fills or a driver fails, show the exact reason and stop. Keep existing files. For a presentation, use the recording or show a dated trial from history. A driver, engine or app change can change your outcome. The audience should know which run they’re seeing.

## 45-second storyboard

| Time | What happens | What to point out |
| --- | --- | --- |
| 0–4 s | Home finds the 9B on disk. | The first estimate uses the PC’s current free memory. |
| 4–11 s | Drag the 9B from GPU to processor and back. | The two levels show the predicted placement. The liquid settles after release. |
| 11–19 s | Choose the larger 35B and move the split. | Its two files total 34.7 GiB. At 16.7 s, 41 of 42 placements are on the GPU. The graphics budget is short by 4.3 GiB and system memory by 9.6 GiB. |
| 19–23 s | Return to Home. | The 9B is still the choice. The 35B did not run. |
| 23–35 s | Start the 9B test. | Verification, engine setup, loading, writing and three answer checks have separate jobs. |
| 35–45 s | Hold the result. | **Cooked.** It followed the conversation and returned JSON. It chose the third word instead of the fourth in the instruction test. |

## Exactly what ran

An uninterrupted, silent 1,350-frame recording from the [installed desktop build](https://github.com/ahmadbasyouni10/gauge/tree/4fc3ab6f22292e137cc620734c34a8907bd1fc20), 16 December 2026 UTC. Captured in a private X11 session on Ubuntu under WSL2, with the RTX 3060 12 GiB exposed and networking disabled. The test saw about 15.2 GiB of system memory inside Linux. Windows can see more. Some labels changed after filming.

- Qwen3.5 9B Q4_K_M, SHA-256 `03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8`. The verified model and CUDA engine were already present. llama.cpp b13171, 4,096-token context, eight CPU threads, F16 cache and 33 of 33 GPU placements including the output.
- 158 ms to the first token and 52.7 tokens/s across the 128-token writing sample. The answer checks took another 938 ms. The test recorded 11.289 seconds overall. One saved measurement, no running model server after completion. The screen recorder was active. Use a separate run to measure [display overhead](../research/overhead-protocol.md).
- 1,220 × 880, 30 frames/s, H.264. MP4 SHA-256 `2719014fa57123179b2618701e4b013aa5741a729a9529ae3d736e90776b7d54`. The [test trace](../../Inside-Will-It-Cook.html#test/0) explains how an answer becomes a verdict. The [publisher check](../research/listings.md#a-change-during-the-test) explains which 35B files the preview counts.

Gauge was built with Codex. No one needs an account to watch the local file. The recording contains no personal chat or customer code.
