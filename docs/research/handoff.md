# When a model misses a question

On 15 December 2026 the installed Ubuntu app timed a reply from Qwen3.5 2B, found a wrong answer and offered another file. The next download would have been 5.3 GiB. The first file could still answer a question offline. A wrong answer needs a warning. It doesn’t need to cost someone another download.

![The installed app shows the 2B file, the instruction check it missed, an option to try it in chat and the dated writing speed.](handoff.png)

## Follow the decision

1. **Test this model.** In a fresh profile with the 2B file already on disk, Auto chose the processor. The test wrote 128 tokens, then checked three answers. “Follow instructions” asked for the fourth word and the model selected the first one. Two passes and one miss earned **Cooked**. The server exited and one result remained in SQLite.
2. **Check alternatives.** The 9B offer required 5,680,522,464 model bytes. Only the 2B file was visible to this isolated process. This says nothing about other files installed on the host.
3. **Review Qwen3.5 2B on disk.** This is a fresh estimate for the same file, without accepting a transfer or starting chat. The missed question and original result stayed visible. If the file has disappeared or the engine now costs bytes, Gauge stops here.
4. **Try it in chat.** A 4,602-character test note survived pasting, pressing Enter and copying the full text back. The editor said to remove 602 characters. A separate question asked for the number of hours between 9 am and 2 pm. The answer was 5. A successful chat turn never replaces a failed test.

The [selection code](../../native/src/plan.rs) looks for a compatible installed failure when an automatic offer would cost a download and lacks a passing answer test. An earlier failed Deep check can survive a newer Quick result. Home shows one direct route back to a file. Use **Explore → All files** to see other copies. A manually selected file takes precedence.

## What ran

These were separate functional trials. Other CPU work was allowed. Don’t use the difference between speeds to judge an optimization.

| Installed source | Recorded, UTC | First output | Writing | Answer checks | Elapsed | Result |
| --- | --- | --- | --- | --- | --- | --- |
| [c81404d](https://github.com/ahmadbasyouni10/gauge/commit/c81404d) | 17:36:15 | 371 ms | 25.412 tokens/s | 1.835 s | 21.695 s | 2 of 3 |
| [84c785b](https://github.com/ahmadbasyouni10/gauge/commit/84c785b) | 17:52:22 | 250 ms | 28.866 tokens/s | 1.778 s | 20.416 s | 2 of 3 |

The date in the app comes from the result’s recorded time. The writing rate describes the measured reply only. Total elapsed time includes setup, loading and checking. In the first trial, the time from requesting Stop in the window until the model process disappeared was 0.342 s. The process lock was available and the database still held one result.

The second source produced the screenshot above. First offers in two independent offline package checks took 1,107 and 942 ms. A separate offline Explore check saw its first offer after 822 ms. None of those three checks includes installing the package.

## Leave a draft open

In the second installed build, send the short question, then paste the 4,602-character note again without sending it. At 525 seconds after Enter, the editor still held the complete note. At 561 seconds it displayed [the final-minute warning](draft.png). Both clipboard reads matched the entire original draft, including the end. The server process disappeared **600.604 seconds after Enter**. The window returned to the earlier failed test. The lock was free and the database still contained a single measurement.

The worker measures ten minutes from when it becomes ready, including after each completed answer. The external timer started at the simulated Enter keypress. Their zero points differ by the time it takes to answer. The window checks every two seconds, so the warning also depends on a working connection. The worker and Send lock the same session. A turn accepted while the timeout is being checked keeps the conversation alive.

### Reproduce on Linux

- Install the Ubuntu x64 package. Use a disposable profile and a private display. Provide the verified llama.cpp b13171 CPU engine and [the indexed Qwen3.5 2B Q4_K_M](../../native/data/models.json). The model SHA-256 was `aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223`.
- The observed environment was Ubuntu under WSL2, WebKitGTK, software compositing, Xvfb at 1440 × 900, a 1220 × 820 window, Ryzen 7 7700X3D, eight inference threads, 4,096 tokens of context and no graphics layers. The model was mounted read-only. The process had a private home, network and process namespace with no host GPU. No connections outside the namespace were available.
- Launch the installed app normally. Follow the four actions above. Verify the file and settings in **Test details**. To repeat the paste, use 4,547 characters of repeated “Shift notes. ” followed by two spaces and “End. Keep the final row. Can you see this exact text?”. Use a private clipboard. Copy the entire draft back before and after pressing Enter and compare the bytes. Select all before typing the shorter question.
- Check the server independently of the window. After the test, verify it has stopped, the exclusive lock can be taken, and exactly one measurement exists. Do the same after chat ends. The measurement contains the setup and check results. Chat text and drafts stay out of it.

For automation without a model, [these browser cases](../../desktop/spec/handoff.spec.mjs) exercise changing offers and [these editor cases](../../desktop/spec/draft.spec.mjs) exercise disconnection and Unicode. They use a test bridge. Only the installed trials above exercised the real model.
