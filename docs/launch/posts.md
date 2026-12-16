# Three drafts for Ahmad

Nothing here has been posted. Keep the dates with the numbers. The runs used different settings.

## 1 · The calendar bug

I tested two AI models on my PC. The faster one got 0 out of 10 coding tasks right.

That was five JavaScript bugs, twice each, on December 13, 2026. Qwen3.5 9B wrote faster on my RTX 3060. With OpenCode it solved 0/10 attempts. With Aider it also solved 0/10. Qwen4 35B solved 6/10 with OpenCode and 5/10 with Aider.

One bug was in a calendar. With OpenCode, both models passed the examples they could see. A hidden check gave them a read-only array. The 9B tried to sort it in place. The 35B sorted a copy.

Two days later, with different settings, the 9B fixed the calendar twice with OpenCode. A small test on one PC can tell you where to look next. It can’t rank every coding model.

I built Gauge with Codex to put the file, settings, tool and failed checks next to each other.

[The two runs and the calendar example](https://github.com/ahmadbasyouni10/gauge/blob/main/docs/DECISIONS.md#one-failed-setup-is-enough-for-a-page)

## 2 · The word it skipped

Qwen3.5 9B wrote a reply at 52.7 tokens a second on my GPU. It still missed a word.

I recorded this 45-second demo on December 16, 2026. I previewed how a 35B model would split across system memory and a 12 GiB RTX 3060. The larger file went over budget. I went back and ran Qwen3.5 9B.

The 9B passed two of three short chat checks. It answered a follow-up, missed the word test and returned valid JSON.

The word test gave it “Bread, Tea, Rice, Water” and asked for the second and fourth words as “tea/water”. It chose Rice instead of Water.

Gauge gives that run a “Cooked” verdict and shows the exact miss. You can still try the model in chat.

I built it with Codex. The recorder was running, so treat this as a demo. The result is from one Ubuntu session under WSL2.

[Watch the run](https://github.com/ahmadbasyouni10/gauge/blob/main/docs/launch/Gauge-45s.mp4)

## 3 · How much can a tool change?

I ran three local models with two coding tools on my RTX 3060. Each pair got the same five JavaScript bugs twice.

On December 15, 2026, Qwen4 35B with Aider took a median 16.2 seconds per attempt. With OpenCode it took 27.8 seconds. Aider solved two bugs twice. OpenCode solved three twice.

The difference was a paginated feed. Aider missed the same hidden check both times.

Across all six pairs, 31 attempts passed every visible check. Nineteen of those failed at least one hidden check. The timer included tool calls, retries and failures. Starting the model and grading the patch were separate.

For these repairs I’d try the 35B with OpenCode and read the diff. None of the six pairs solved every attempt.

I built the comparison into Gauge with Codex. The tasks and method are public.

[What passed, what failed and why](https://github.com/ahmadbasyouni10/gauge/blob/main/docs/research/paired-results.md)
