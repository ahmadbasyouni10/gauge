# What a chat verdict means

Gauge grades one local writing trial and its [answer checks](checks.md). Quick needs all three answers, Standard all five and Deep all six. Each level includes every question in the smaller levels. The result applies to this setup and these questions. It cannot predict coding performance.

| Verdict | Evidence from that run |
| --- | --- |
| Cooking | All checks passed, generation reached 15 tokens/s or more and the first token arrived within 2 seconds. |
| Simmering | All checks passed and generation reached 3 tokens/s, but the rate was below 15 tokens/s or the first token took longer than 2 seconds. A missing first-token reading also caps a fast pass here. |
| Cooked | At least one answer failed, or all passed and generation was below 3 tokens/s. |
| Ungraded | No checks ran, the evidence is incomplete or the loader reported a different GPU split. |

These are product choices for short chat. At 15 tokens/s, writing 500 tokens takes about 33 seconds. At 3 tokens/s it takes about 167 seconds. Those estimates assume a steady rate and exclude loading and prompt processing. The separate 2-second limit keeps a long initial pause visible. The [runner](../../native/runner/src/stream.rs) times the first generated content from submission, which can include reasoning before visible text. The [verdict](../../native/src/verdict.rs) uses unrounded measurements.

A pass requires the named checks in the original order and one 128-token `llama-server · writing v1` reply with no prior tokens. A missing loader report leaves placement unconfirmed. A contradictory report excludes that run. A deliberate early stop after wrong answers still counts as a failure. The checked names must be an exact prefix of the suite. A worker can only stop at the first point with both three completed questions and at least two misses. A damaged record missing the level, an answer or an earlier stop stays ungraded. The denominator stays at the requested level. A shortened reply or a row of duplicate pass flags cannot prove a pass.

## When the recommendation changes

The [planner](../../native/src/plan/evidence.rs) first checks fit. Among setups that fit, try a different option before repeating a failed check or a speed below 3 tokens/s. Within the remaining options, a pass beats an unknown result. Speed comparisons require matching foreground app categories. If every available automatic chat setup has a measured reason against it, Home points to the evidence. That advice applies to this catalog at these settings. A manual selection, missing sensor, busy computer or lack of space cannot trigger it.

Answer evidence follows the same file hashes, quantization, hardware, runtime, test method, threads, cache, context and placement across app changes. Only a strictly newer complete pass at the same level or deeper clears a failure. When several failures remain, Home shows the deepest one. At that level it shows the newest failure. If Deep fails, Quick fails and then Quick passes, Home still points to the Deep test.

The [history list](../../native/src/history.rs) covers the latest 500 tests. The planner also reads older answer checks and grades them again. If an older test decides the recommendation, Home includes that record so you can open it. Speed comparisons and the placement slider still use the recent list. Each test keeps its own verdict.

Choose Deep after a passing Deep test and a newer Quick pass, and the planner still uses the Deep result. Among otherwise viable setups, a pass covering more of the requested test takes precedence over speed. Coverage stops counting at your chosen level. With Quick selected, passing extra questions gives no advantage. A shorter test never clears a deeper failure.

From `native/`, run `cargo test --locked -p gauge-local --lib verdict::` and `cargo test --locked -p gauge-local --lib plan::tests` to repeat the [boundary](../../native/src/verdict.rs) and [ranking tests](../../native/src/plan/tests.rs) with synthetic records.
