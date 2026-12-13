# Small JavaScript maintenance tasks

The five primary fixtures exercise distinct edits. Each starts with working behavior worth preserving, visible failures and held-out cases. The baseline already passes 17 of the 45 checks. A useful result fixes the remaining failures without introducing regressions.

| Task | Files to edit | Initial public | Initial held-out | Reference |
|---|---:|---:|---:|---:|
| [Timeline merging](intervals/task.json) | 1 | 1/3 | 1/5 | 8/8 |
| [LRU expiry](lru/task.json) | 1 | 2/3 | 3/6 | 9/9 |
| [Change feed](pages/task.json) | 2 | 1/3 | 2/7 | 10/10 |
| [Async worker pool](pool/task.json) | 1 | 1/3 | 3/6 | 9/9 |
| [Streaming CSV](csv/task.json) | 1 | 1/3 | 2/6 | 9/9 |

## Separate project transfer task

[Reject impossible cache hits](transfer/task.json) asks whether a configuration can apply its skills to a real Gauge defect. Report this task separately from the five primary tasks. Its starter passes **1/3 public and 2/8 held-out checks**. The [reference](transfer/reference/replay-data.mjs) is a snapshot of [Gauge’s validator](../../web/replay-data.mjs) and passes all 11.

The [first sweep](../../lab/README.md) reported 5,232 cached tokens after a 4,150-token seed. The starter reconstructs the defect by removing the seed checks, changed-prompt guard and validation of imported rows. It preserves the original API. An edit must catch excess reuse while accepting a stable prompt that reuses the entire seed. When the first word changes, the suite allows up to 32 shared header tokens, bounded by the seed length. This limit belongs to the Alpha/Beta experiment. Different templates may require a different bound.

To try it yourself, copy only `transfer/fixture/` to a scratch directory, read the issue in `transfer/task.json`, then run `node --test public.mjs` there. Inspect the held-out tests and reference only after your attempt.

## Reproduce the checks

Run these in the Gauge repository with Node.js 24. No package installation is required.

```sh
node --test coding/tasks/intervals/fixture/public.mjs
node coding/tasks/check.mjs
node --test coding/tasks/references.mjs
```

The first command intentionally shows two failures in the starter code. The [Node test runner](https://nodejs.org/docs/latest-v24.x/api/test.html) discovers these suites only when given their filenames. This keeps the broken fixtures out of the application’s default test run.

The second command runs the supplied starter and reference files in temporary directories. It verifies file lists, exit codes and exact passing counts for both sets of tests. The third checks the trusted reference implementations separately. It covers 9,261 ordered triples of intervals, 5,000 deterministic cache operations, all 32 ways to partition a six-event stream, all 16 cancellation patterns for four queued jobs, and every two-chunk split of 81 generated CSV records. These additional checks do not contribute to the model score.

## Compare harnesses

1. Give each attempt a fresh copy of `fixture/`, the same `prompt` and the same list of `editable` files from `task.json`. The client can read `public.mjs`. Keep the rest of the task directory outside its workspace.
2. Transfer only the permitted source edits into a clean grading directory. Supply the original public tests and `hidden.mjs` separately from trusted copies. These files are public in this repository. “Held-out” means the harness does not receive them during the attempt.
3. Grade the two files independently. Count the task as solved only when every expected check passes. Keep timeouts, invalid edits, crashes and missing cases visible. A partial count can help explain failure. It cannot establish that the task is complete.
4. Compare complete tasks first, then elapsed time and token use. Score a retry as a new attempt or include its cost within the original budget. Do not silently replace a failed result with a better one.

The fixture checker is for trusted, reviewed source. Run generated code inside an isolated grader. [Node’s permission model](https://nodejs.org/api/permissions.html) alone cannot contain hostile code. Likewise, a TAP transcript is useful for diagnosis but cannot prove that adversarial code behaved honestly.

## Read a failure

- **Timeline.** Draw each occupied span. A shorter meeting inside an existing interval should leave the end unchanged. Sorting a shallow copy still leaves the inner arrays shared.
- **Cache.** Advance the supplied clock to the exact deadline. Then try an insertion while a newer key has expired and the oldest key is still valid.
- **Feed.** Separate the fetch sequence from the merge. Retrying a transient error can reuse the current cursor. Following a link back to an earlier page is a cycle. Revising a record changes its contents while preserving its original position.
- **Pool.** Block all slots, enqueue work, then cancel a waiting job. Cancellation should reject that job while leaving the active count unchanged. Releasing one slot should admit only the highest-priority eligible job.
- **CSV.** Pause at a quote at the end of a chunk. The next character might turn it into an escaped quote. Splitting into lines before processing quotes can corrupt a valid multiline field.

Five small dependency-free JavaScript tasks cannot predict performance on C++, GPU work or long repository investigations. A new task should include a concise contract, an imperfect but runnable starter, a reference implementation, and held-out checks for both regressions and intended changes. Register the counts in `check.mjs` and rerun every harness on the same task revision.
