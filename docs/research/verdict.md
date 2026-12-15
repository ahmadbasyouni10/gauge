# What a local verdict means

Gauge grades the writing sample and [answer checks](checks.md) from one run. Quick chat needs 3 correct answers, Standard 5 and Deep 6. JSON extraction, Tool requests, Arithmetic and Record lookup each need all 3 answers for that job. All seven choices use the same writing thresholds. [Coding repairs](coding-protocol.md) have separate rules.

| Verdict | Evidence from that run |
| --- | --- |
| Cooking | All answers passed, writing reached 15 tokens/s or more and the first token arrived within 2 seconds. |
| Simmering | All answers passed and writing reached 3 tokens/s, but the rate was below 15 tokens/s or the first token took longer than 2 seconds. A missing first-token reading also caps a fast pass here. |
| Cooked | At least one answer failed, or all passed and writing was below 3 tokens/s. |
| No verdict (`ungraded`) | The test identity, check sequence, writing method or reported placement is invalid, or all answers passed with an incomplete writing sample. |

A speed-only run has no verdict. The [grader](../../native/src/verdict.rs) compares the recorded rate before rounding it for display. At 15 tokens/s, writing 500 tokens takes about 33 seconds. At 3 tokens/s it takes about 167 seconds. Both estimates exclude loading and prompt processing. The [runner](../../native/runner/src/stream.rs) measures the first generated content from submission, including any reasoning before visible text. Check time is separate.

A graded test uses `llama-server · writing v1` with no prior tokens. A conflicting GPU layer count rules out the run. For a GPU test with a recording, the summary or recording must also confirm the count. If a sensor poll loses track of the selected graphics device or driver, the answers remain in history but cannot rank this setup.

Check names and order must match the selected test. Only Standard and Deep can end early, at the first point with at least three attempts and two or more misses. A valid miss still counts if the writing sample ended short. A pass needs one full 128-token sample with positive prompt and generation rates.

## When the recommendation changes

[Home](placement.md) checks fit first. It looks for another setup before repeating a failed answer or a comparable writing speed below 3 tokens/s. Among the remaining choices a pass beats an unknown result. **Don’t bother** means every fitting automatic choice in this catalog fell short for the selected job and settings. A busy computer, blocked setup or manual choice alone cannot trigger it.

The [planner](../../native/src/plan/evidence.rs) matches ordered file hashes, quantization, hardware, runtime, method, threads, cache, context and placement. A new test must be strictly later to clear a failed answer. A pass with the same timestamp leaves the failure in place.

- For **Chat**, repeat the failed level or a deeper one. A Quick pass after a Deep failure leaves that failure visible. Among unresolved failures, Home uses the latest at the deepest level. When comparing passes, extra questions help only up to the selected level. Choose Deep and a previous Deep pass still counts after a newer Quick pass.
- For a **focused test**, pass all three checks for that same job. Passing the stock lookup in chat cannot clear a failed Tool requests test. Passing Tool requests leaves a separate chat failure visible on Home.

A run can pass every answer and still be too slow. Home can use a more recent speed from another job or a speed-only test because each uses the same writing prompt. This can change the recommendation without changing the saved verdict. Answer checks still count across changes in open apps. Speed comparisons need matching app categories and [system readings](../../native/src/conditions.rs).

From `native/`, run `cargo test --locked -p gauge-local --lib verdict::` and `cargo test --locked -p gauge-local --lib plan::tests` to repeat the [boundary](../../native/src/verdict.rs) and [ranking tests](../../native/src/plan/tests.rs) with synthetic records.
