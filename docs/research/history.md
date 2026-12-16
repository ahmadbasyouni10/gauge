# What happened to the test I ran?

The [saved recording](cache-trial.json) is a real Qwen3.5 9B Q4_K_M Quick chat test from 16 December 2026 UTC. The RTX 3060 held 16 layers. The file wrote 13.55 tokens/s and missed the instruction to pick the fourth word. It got two checks right. See the [original conditions and memory readings](cache-sources.md).

## Open the same file on a different setup

I installed the Ubuntu package built from `ecccdaa` inside an isolated Ubuntu 26.04 environment in WSL, with an X display, software rendering and no network or visible GPU. In a fresh profile the first offer took 780 ms. I checked a second profile with a copy of the original single recording. The processor offer had no measured speed or grade. It did have the earlier RTX 3060 check. Matching the file and matching the setup answer different questions.

Home kept the same earlier check after the unrelated rows described below were added.

![Home estimates processor memory and links to the earlier check on the RTX 3060.](history-home.png)

## Find the oldest recording

In a disposable copy of the single-test profile I added 520 clearly labeled, synthetic rows for unrelated files with newer dates. None represent measurements. The original recording stayed unchanged. The installed CLI walked all 521 IDs in the expected order over 14 pages. I also opened **Test history** in the installed desktop, used **Older tests** 13 times and opened the result and its recording with the keyboard.

At 38.69 seconds [the replay](history-replay.png) showed 114 tokens and 16 of 33 layers on the GPU. I used **Test details** to reopen the failed answer, then **All tests** with the keyboard to get back to the same row. The time stayed at 04:13 throughout. The recording had started during the previous minute. After exit, the database still had 521 rows. There was no model server running and the profile lock was free.

![Keyboard focus on the original row after returning from replay.](history-focus.png)

## Repeat the check on your own archive

`gauge history --page` starts with the newest tests. Copy the `next` value to `gauge history --after CURSOR` and repeat until it returns `null`. A page with no readable runs can still have a next page. `skipped` counts damaged records on that page. The original `gauge history` command still returns a plain array.

The [SQLite query](../../native/src/history/page.rs) reads up to 40 records or 2 MB of encoded summaries on each page. The limit excludes recording data. A cursor binds the top row number and the last key on the page. The extra check is for a changed or mistyped position. Opening the list again includes later tests and imports, even if an imported test predates the one you were viewing. The [storage tests](../../native/src/history/page/tests.rs) cover date ties, concurrent additions, damaged records and IDs that a webview could misread.

The [desktop checks](../../desktop/spec/history.spec.mjs) also exercise a missing recording, a failed page read and a missed Deep check followed by a passing Quick test at a different split. These are simulated failure and navigation cases. They don't measure model performance.
