# Three drafts for Ahmad

Nothing here has been posted. Keep the dates with the numbers. The runs used different settings.

## 1 · The calendar bug

I tested two AI models on my PC. The faster one got 0 out of 10 coding tasks right.

That was five JavaScript bugs, twice each, on December 13, 2026. Qwen3.5 9B wrote faster on my RTX 3060. With OpenCode it solved 0/10 attempts. With Aider it also solved 0/10. Qwen4 35B solved 6/10 with OpenCode and 5/10 with Aider.

One bug was in a calendar. With OpenCode, both models passed the examples they could see. A hidden check gave them a read-only array. The 9B tried to sort it in place. The 35B sorted a copy.

Two days later, with different settings, the 9B fixed the calendar twice with OpenCode. A small test on one PC can tell you where to look next. It can’t rank every coding model.

I built Gauge with Codex to put the file, settings, tool and failed checks next to each other.

[The two runs and the calendar example](https://github.com/ahmadbasyouni10/gauge/blob/main/docs/DECISIONS.md#one-failed-setup-is-enough-for-a-page)

## 2 · The film

The fastest AI model on my PC got every answer wrong.

It’s a tiny one, Granite 4.0 350M. It wrote 428 tokens a second on my RTX 3060. Then it missed all three short questions. Qwen3.5 2B wrote less than half as fast and got two of them right.

So I built Gauge. It looks at your computer, suggests a model that should fit, then tests it and shows you every answer. You can also give the models small bugs to fix. In one run, 80 attempts gave me 6 working fixes.

It’s free and open source. I built it with Codex and Claude Code, and I’m learning the Rust side as I go. If you have a Mac, an AMD card or an Intel card, I’d like to see what it gets wrong on yours.

[Attach gauge-film.mp4. Put the link in the first comment.](https://github.com/ahmadbasyouni10/gauge)

## 3 · How much can a tool change?

I ran three local models with two coding tools on my RTX 3060. Each pair got the same five JavaScript bugs twice.

On December 15, 2026, Qwen4 35B with Aider took a median 16.2 seconds per attempt. With OpenCode it took 27.8 seconds. Aider solved two bugs twice. OpenCode solved three twice.

The difference was a paginated feed. Aider missed the same hidden check both times.

Across all six pairs, 31 attempts passed every visible check. Nineteen of those failed at least one hidden check. The timer included tool calls, retries and failures. Starting the model and grading the patch were separate.

For these repairs I’d try the 35B with OpenCode and read the diff. None of the six pairs solved every attempt.

I built the comparison into Gauge with Codex. The tasks and method are public.

[What passed, what failed and why](https://github.com/ahmadbasyouni10/gauge/blob/main/docs/research/paired-results.md)

## Before you post

- Pick one. Post the film with draft 2.
- Upload the MP4 to LinkedIn itself. The film has no sound and its words are on screen, so it works muted.
- Use the poster image as the thumbnail.
- Change any sentence you wouldn’t say. Draft 2 says you’re learning Rust. Remove it if you’d rather not.
- Check that the release page opens in a private window first.
