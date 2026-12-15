# Local chat checks v1

These checks ask the loaded model six small questions at most. Each answer has a rule that can be checked locally. A pass applies to this file, runtime, chat template and setup on these prompts. It says little about an open-ended conversation, a coding agent or the model's full context capacity.

## What each level asks

| First included | Check | Required outcome | Output token limit |
| --- | --- | --- | ---: |
| Quick | Chat follow-up | After one book moves, name the shelf of the other book using the earlier message. | 24 |
| Quick | Follow instructions | Select two words by position, change case and join them in order. | 24 |
| Quick | Extract JSON | Convert a packing note into a string, integer and boolean in one object. | 48 |
| Standard | Call a tool | Request one stock lookup with the exact item and shelf. | 80 |
| Standard | Calculate totals | Subtract damaged cards from a shipment, then report full packs and loose cards as two JSON integers. | 48 |
| Deep | Find two records | Retrieve two codes from a generated register in the requested order. | 32 |

Each level includes the previous one. The output ceilings are 96, 224 and 256 tokens respectively, separate from the writing trial. Each [request](../../native/src/checks.rs) starts fresh with temperature zero, seed 123 and prompt caching off. The first uses a fixed chat history. No prior answers feed later questions. The requests supply no answer grammar or forced function choice. Runtime templates and tool parsing can affect the result.

## What counts

The [grader](../../native/src/checks/grade.rs) ignores surrounding whitespace on plain text. It requires an exact match inside. JSON permits field reordering, standard JSON whitespace and equivalent escapes. Missing, duplicate and additional fields fail. So do mistyped values, arrays, Markdown fences, refusals and trailing prose. A reply that reaches the token limit fails even if its visible text looks complete.

The stock function is a declaration only. Gauge never executes it. The [runner](../../native/runner/src/stream.rs) assembles streamed tool fragments. A pass needs the tool-call finish reason, one function call with an ID, the declared name, the requested JSON arguments in a string and no extra message. Printing a call as ordinary text fails.

Deep uses numbered boxes starting at 1000. Each seal is the first three bytes of SHA-256 of the box number as a four-byte big-endian integer, printed in uppercase hexadecimal. The requested rows are three quarters and one quarter of the way through the register, rounded down from zero-based positions. Neither answer appears in the question after the register.

Each row takes 14 ASCII bytes. Subtract 512 from the selected context for the instructions, template and output, divide by 14, round down and cap at 1,024 rows. This conservative sizing rule gives 109, 256, 548, 1,024 and 1,024 rows for windows of 2,048 through 32,768 tokens in doubling steps. Tokenizers differ. The result gives the actual row count and the runtime's measured prompt tokens.

## Interpreting a run

Passing requires all 3, 5 or 6 checks for the requested level. After the three Quick checks, two or more failed answers stop further work. Only attempted checks are returned and the last one explains an early stop. Progress keeps the original total. Cancellation, a broken stream, a rejected request or inconsistent token counts return an error without publishing a partial grade.

Each stored check contains a name, a pass flag and a fixed explanation, plus the measured scope for retrieval. Prompts, model text, reasoning, tool arguments and call IDs stay out of those records. The fixed questions are public and can be memorized. Compare like-for-like runs and inspect individual failures alongside speed.

The word check can identify a wrong position, reversed order, capital letters or extra spaces. The card check distinguishes the pack count from the loose card count. Both JSON checks can report correct values inside a code block, which still fails. The block must contain one object that passes the same field and type checks. A message with an empty list of tool calls gets a separate explanation from a call with an extra message.

On 15 December 2026 UTC, the [offline tests](../../native/src/checks/tests.rs) passed on Linux under WSL with fixture responses. Run `cargo test --locked -p gauge-local --lib checks::` from `native/` to repeat them. These tests exercise request construction, grading and cancellation. They supply no measurements of a model.
