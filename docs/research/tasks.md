# What should I use for a specific job?

The smaller Qwen3.5 2B file passed the strict JSON test twice. The 4B file missed two of the three questions on both runs. Gemma 4 E4B got every JSON value right and still failed every extraction. It added Markdown fences, which a strict JSON reader rejects.

## What passed

One row per file, all Q4_K_M. Read each cell as the number of correct answers out of three in the first run and then the repeat.

| File | JSON | Tool requests | Arithmetic | Record lookup |
| --- | ---: | ---: | ---: | ---: |
| Qwen3.5 2B | 3 then 3 | 3 then 3 | 0 then 0 | 2 then 2 |
| Qwen3.5 4B | 1 then 1 | 3 then 3 | 0 then 0 | 3 then 3 |
| Qwen3.5 9B | 3 then 3 | 3 then 3 | 0 then 0 | 3 then 3 |
| Gemma 4 E4B | 0 then 0 | 3 then 3 | 0 then 0 | 3 then 3 |
| Phi-4 mini | 0 then 0 | 1 then 1 | 0 then 0 | 0 then 0 |

Qwen3.5 2B matched the 9B on JSON and tool requests. On record lookup it missed the pair of codes both times, but found the latest stock bin and the correct driver. The 4B file passed all three lookups and failed two extraction questions. On each file, both repetitions produced the same pass flags and explanations. There are only three distinct questions per job.

The [offline reader](../../Inside-Will-It-Cook.html#concepts/jobs) lets you change the file and the job, then inspect each outcome. [Public measurements](tasks.json) include both passes through the list. These are project observations. No one else's copy of Gauge starts with them in local history.

## Why the distinctions matter

- **Structured extraction.** A program reading a response as one JSON object can break on an extra sentence or a Markdown code block. The grader also checks duplicate keys, field types, missing data, extra data and the requested values. The separate diagnostic looks inside a fenced response to explain the cause. It never upgrades the grade.
- **Requests for tools.** The model has to request the right item, choose the right function for a library lookup and sometimes answer without a call. No function runs. This does not establish that any particular coding client can use the result.
- **Arithmetic.** Each question requires two integers in JSON. The first leaves 85 cards, or 10 packs and 5 loose cards. On the invoice, 15% of 900 cents saves 135. Add 125 for shipping to get 890. The final split is 1,775 cents across eight teams, or 221 each with seven left. Every model missed all three problems. The Qwen files returned JSON with wrong numbers. The other two models also put their wrong values in code blocks. No result here justifies relying on this setup for arithmetic without a separate calculation.
- **Record lookup.** Two prompts each contain 256 records. A shorter table has 188. The first asks for two codes in a specified order, the second for the current location of a stock item and the last for one route on one day. Token counts vary with the file. These short synthetic tables don’t test document upload or retrieval over a whole codebase.

## How to read the times

Every trial verifies and loads the file, measures one 128-token writing sample on the same bicycle prompt and asks three fresh questions. `firstMs` and `decode` refer only to writing. `checkMs` covers all three checks. `elapsedMs` covers the trial through the checks. Use the time of the machine reading after the reply for `at` in Unix milliseconds. The prompt field counts input tokens. The answer checks retain only a pass flag and an explanation. No raw answers appear here.

For example, Qwen3.5 2B wrote 170.3 and 171.1 tokens/s in the two JSON trials. The 9B wrote 53.0 and 53.2 tokens/s. The checks were equally successful on these three prompts. The rate describes the separate bicycle sample. Neither speed predicts success with a new schema.

## Where this ran

15 December 2026 UTC on one RTX 3060 12 GB, Ryzen 7 7700X3D, Windows host, Ubuntu under WSL2. Driver 621.24, llama.cpp `b13171-linux-cuda`, one slot, eight threads, 4,096-token limit, F16 cache, full GPU placement confirmed on every trial. The server used `--reasoning off`. Each answer check used temperature zero, seed 123, prompt caching off and a fixed output cap. See the [requests](../../native/src/checks.rs), [additional tasks](../../native/src/checks/focused.rs), [grader](../../native/src/checks/grade.rs) and [verdict thresholds](verdict.md).

One measured worker at a time with a Windows lock and a second lock in the guest. The worker ran without network access. All weights came from already downloaded files on the mounted Windows drive. The second round reversed the exact order of the first. No application class changed in the Linux readings. Development builds and browser checks continued in the background. Windows activity was not a controlled variable. Use the times for scale. Changing file storage alone [can change load time](storage.md).

The CLI was compiled from the native source recorded in [fe72f34](https://github.com/ahmadbasyouni10/gauge/tree/fe72f34a882bfec426c3fa7b371d82c169a97aaa/native). The public record gives the executable SHA-256 and the files in loader order. A separate profile kept this comparison apart from private history.

## Repeat one test

With the CLI installed and this exact file already available, use the same options for the proposal and the trial.

```sh
gauge recommend --model q35-2 --context 4096 --level json
gauge test --model q35-2 --context 4096 --level json
```

If the proposal shows a transfer or temporary copy, inspect the cost first. The command needs `--accept` with the quote returned for the same setup. For the other jobs, replace `json` with `tools`, `math` or `recall` on both commands. Changing sampling, enabling reasoning, using a grammar or letting a harness repair a reply is a different experiment.

## The installed CPU path

The [installed desktop](tasks.png) ran separately on 15 December. This was the Ubuntu package built from [0a00c2e](https://github.com/ahmadbasyouni10/gauge/tree/0a00c2e) under WSL2 with software rendering, no GPU access and no network. The profile already held a failed Quick chat test from the [recovery study](recovery.md). In this run Qwen3.5 2B passed all three JSON questions. It wrote the 128-token sample at 34.2 tokens/s, with the first output in 214 ms. The checks took 3.6 seconds.

**Try JSON in chat** opened an empty conversation. A new request about two bikes and a bell got [the requested counts](tasks-chat.png), `{"bikes":2,"bells":1}`. **Stop & free memory** left no owned server running. A check 0.37 seconds after the click returned found the lock available. Home retained both the failed chat grade and the passed JSON grade.

Two separate CPU runs of the tool test passed all three checks with writing samples of 29.2 and 33.8 tokens/s. **Browse harnesses** opened the directory offline. This exercises the local directory. No external tool ran.
