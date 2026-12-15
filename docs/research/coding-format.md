# Reading a saved coding study

The [native importer](../../native/src/coding.rs) reads the final `coding.json` written by [the study controller](../../coding/study.mjs) and [the packer](../../coding/pack.mjs). It treats the file as untrusted data. It never executes an edit, imports JavaScript, starts a client or contacts a server. A valid report establishes internal consistency. Its author can still invent the timings, model hashes or outcomes. Binding a study to a verified machine requires separate evidence.

## What a result means

One row covers one exact file set, requested placement and client in a single study. A study keeps its engine label, environment, reported hardware label, shared arguments, cache, context, budget, task versions and round count. The first and last attempt start times are Unix milliseconds. The last start is the study date. Each outcome also keeps its own start time.

Every model, client, task and round combination must occur exactly once. A missing or duplicate attempt rejects the whole file. The [review experiment](../../coding/review.mjs) reuses draft attempts and has a different protocol. Partial reports and reviews stay outside this importer. Compare rows within the same study. Keep the separate project transfer task out of the five-task comparison.

- A solve requires a completed submission, at least one changed editable file and every expected public and held-out test passing. The unmodified starter can pass individual checks.
- `reliable` counts distinct tasks solved in every round. Six solves across two rounds can mean three tasks fixed both times.
- Each test slot stays in the denominator. The packer can mark a submitted syntax error `complete` with missing TAP outcomes and an error. The importer calls this `incomplete tests`, discards the error text and counts only explicitly passing checks. It never awards a solve.
- A budget stop, timeout, client failure, disallowed edit, missing file or grader timeout must have no submitted edits and all-null test slots. Each earns zero credit. A grader error invalidates the report.
- Wall totals and median attempt time include failed attempts. The [runner](../../coding/runner.mjs) measures client time including tools and retries. A terminated trial can also include sandbox startup and shutdown. Server loading, file verification and grading are outside this clock. Use a separate generation benchmark for writing speed.

## When a request runs out of time

The controlled runner stops the attempt at 180 seconds. If its timer interrupts a sent request, the attempt records `status: "timeout"`, the total elapsed `wallMs` and a positive `interruptedMs` for that request. It earns no credit. The study continues. Cancellation, a crashed client, an invalid response or a broken connection still stops the study.

`calls` contains only finished requests. A first-request timeout is the only case where this list may be empty. The interrupted request consumes one of the eight slots and requires remaining token budget. Its duration must fit the wall clock alongside the finished requests. A timeout between calls has no `interruptedMs` and needs at least one finished request. Earlier v1 reports omit the field.

Token totals include finished requests from failed attempts. When `interruptedMs` is present, the final request's token counts and cache use are unknown. A subtotal of zero means no tokens were accounted for by finished requests. The timing breakdown is unavailable for that comparison row.

## What is checked

The [wire reader](../../native/src/coding/wire.rs) accepts `gauge.coding.v1` JSON up to 16 MiB. Callers should read at most `coding::LIMIT + 1` bytes. The reader bounds arrays while decoding, requires named object fields and rejects duplicate keys. A final study can contain 1–12 models, one or both supported clients, 1–6 pinned tasks and 1–10 rounds.

- File identity comes from matching every SHA-256 digest in order against the [catalog](../../native/data/models.json). Missing, reordered and joined shards fail. File titles, quantizations and IDs come from the catalog. A report alias only joins attempts to the manifest.
- OpenCode 1.19.6 uses the Build agent with file tools. Aider 0.86.2 uses whole-file edits. The sampling policy fixes temperature at zero and seed at 42. Each attempt gets 2,048 generated tokens, eight requests and 180 seconds.
- The first request must start cold. The cache count cannot exceed the prompt length. Request timings must fit the wall clock with half a millisecond of rounding per request and for the outer clock. Reported read and write times together may exceed the rounded request by at most 1 ms. Failed attempts have a 240-second sanity limit to allow overdue cleanup.
- The supported engine labels describe llama.cpp b13171. The original study supplied a shared `-ngl`. The current writer supplies it per model. Both forms preserve requested layer and CPU expert counts. They do not establish actual placement. Cache keys and values must agree, the context must be 8,192–131,072 tokens and all runtime options must be recognized and unique.

Two digests protect each [task definition](../../coding/tasks/README.md). The writer fingerprints the ordered definition, editable sources, public suite and held-out suite. Rust also checks a digest of the full packed manifest. This binds the original files and ordered test names even if someone copies a valid fingerprint into a changed task. Each attempt must repeat its task fingerprint.

| Task | Public | Held out | Accepted task fingerprint (SHA-256) |
|---|---:|---:|---|
| intervals | 3 | 5 | `26751afaa64178b264018c32c79bb50a84a4cb25672b394d6c495790a8bdc486` |
| lru | 3 | 6 | `97aa9ea6d3005557ec7380740436965b0487b5bf089d52f8781348acabad88bd` |
| pages | 3 | 7 | `7a9bdd3640385d9c89376c6bcba6c91bda0c936911a553b354e676b111e1688a` |
| pool | 3 | 6 | `25722e4088519258a970f3ee4aac880972de77cdb3ddcc474d7a3d80973eef48` |
| csv | 3 | 6 | `2a7a673a4a72f54c90ec5233688f4706a10550c3ca3be23c85aa450014cd44da` |
| transfer | 3 | 8 | `b41e095c94abd7c89cc86934262affbe7b764de982ac0bb571a765b6097be71f` |

## What survives import

The serializable summary keeps check counts, outcomes, solve flags, status labels, edit presence, finished request counts, generated token subtotals and timings. Each outcome retains `interruptedMs` when present. The importer drops prompts, source, proposed edits, filenames, aliases, tool names, logs and error text. The native memory readings and known GPU labels survive. Other hardware names are removed. Free-form labels become `Local device`. Never infer the host from this field.

The study ID is `coding-` followed by SHA-256 of the compact summary with its ID initially empty. Reformatting the source JSON or reordering attempt records leaves that ID unchanged. This is a deduplication key. It provides no signature or proof of origin.

## Verification

From the repository root, run `node --test test/adapter.test.mjs`. A loopback server and mock clients exercise the deadline before response headers, during a JSON body and during a streamed reply. The tests advance the trial clock without waiting three minutes.

From `native`, run `cargo test --locked --lib coding::`. The [tests](../../native/src/coding/tests.rs) rebuild all six manifests from the local task definitions and compare the [historical study](../../web/coding-sample.mjs) and [current-format transfer study](../../web/transfer-sample.mjs) against totals from the [browser scorer](../../web/coding-data.mjs). They also exercise malformed reports, private labels, bad timings and split-file identity. No GPU, Node installation or client is required.
