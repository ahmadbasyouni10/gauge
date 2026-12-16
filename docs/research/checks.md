# Local answer checks v1

On Home, choose **Chat** or one of four jobs under **What should the model do?** Each test starts with the same [writing sample](../../native/src/session.rs) of up to 128 tokens about how a bicycle turns. Gauge times the answer checks separately. Each request starts fresh with temperature 0, seed 123 and prompt caching off. Only **Chat follow-up** includes a fixed exchange. No answer feeds the next question.

## Chat

Quick asks the first three questions. Standard adds two and Deep adds one more. The [requests](../../native/src/checks.rs) allow up to 96, 224 or 256 output tokens in total after the writing sample.

| First included | Check | Required answer | Token limit |
| --- | --- | --- | ---: |
| Quick | Chat follow-up | Name the atlas shelf after the dictionary moves. Return only `oak`. | 24 |
| Quick | Follow instructions | Write the second and fourth words as `tea/water`. | 24 |
| Quick | Extract JSON | Convert a packing note to `{"color":"green","count":17,"labeled":false}`. | 48 |
| Standard | Write a tool request | Request `check_stock` with `{"item":"pencils","shelf":27}`. | 80 |
| Standard | Calculate totals | Remove damaged cards and report `{"packs":10,"loose":5}`. | 48 |
| Deep | Find two records | Copy two seal codes in the requested order with a slash between them. | 32 |

Gauge always asks the first three questions. It stops there if two or more answers failed. Otherwise it continues until the second miss or the end of the test. Only attempted checks appear in the record. The [verdict](verdict.md) keeps the original question count.

## One job

Each [focused test](../../native/src/checks/focused.rs) repeats one chat question and adds two. Gauge asks all three even after two misses. All three must pass in one run. Parentheses give each output limit in tokens.

| Job | First check | Second check | Third check |
| --- | --- | --- | --- |
| JSON extraction | Extract JSON (48) | List open orders (80) | Apply a correction (64) |
| Tool requests | Write a tool request (80) | Choose a lookup (80) | Skip an unneeded call (32) |
| Arithmetic | Calculate totals (48) | Apply a discount (48) | Split a budget (48) |
| Record lookup | Find two records (32) | Find the latest bin (32) | Match route and day (32) |

- **JSON extraction** keeps the open orders in log order, `{"ids":["Q-08","M-42"],"units":[14,3]}`. The corrected booking is `{"room":"north","day":"tuesday","guests":9,"projector":true}`.
- In **Tool requests**, the model must choose `branch_hours` from two library functions and supply `{"branch":14,"day":"saturday"}`. For the notice, it must return only `10:30` without a call.
- **Arithmetic** uses whole cents. Applying the discount before shipping gives `{"savings":135,"total":890}`. Splitting the budget after expenses gives `{"per_team":221,"leftover":7}`.
- **Record lookup** asks for the bin from the item’s last move and the driver code matching both route and day. Each answer must contain only the requested code.

## What counts

The [grader](../../native/src/checks/grade.rs) trims surrounding whitespace on plain text and requires an exact match inside. Direct answers must finish with `stop` and no calls. A `length` finish fails even if the visible answer looks complete.

JSON must be one object. Field order, JSON whitespace and equivalent escapes can vary. Missing, duplicate or extra fields, wrong types, code fences and trailing prose fail. Only the open orders question expects arrays inside the object. Gauge supplies no answer grammar.

History stores **Write a tool request** as `Call a tool`. The [runner](../../native/runner/src/stream.rs) joins streamed fragments. A valid request needs the `tool_calls` finish reason, exactly one function call with a nonblank ID, the right name and a string containing the required JSON arguments. Extra message text fails. Gauge lets the model choose whether to request a function and never executes one.

## How long the lists are

Subtract 512 from the context limit for instructions, formatting and output. Divide by 14 for the box and move lists or 19 for the route list. Round down and cap each list at 1,024 rows. At 4,096 tokens that gives 256, 256 and 188 rows. These divisors use ASCII bytes per row as a conservative allowance. Each result records the actual row count and prompt tokens.

Box numbers start at 1000. Each seal is the first three bytes of SHA-256 of the box number as a four-byte big-endian integer, printed in uppercase hexadecimal. The requested rows are three quarters and one quarter of the way through the register, rounded down from zero-based positions.

## What a result proves

The questions are public and can be memorized. A pass applies to these prompts, this file, runtime, template and settings. It says little about open conversation, coding or full context capacity. Gauge saves names, outcomes and fixed explanations. Prompts, model replies, reasoning and tool calls stay out of history. Cancellation, a broken stream, a rejected request or inconsistent token counts leave no partial grade.

The [original chat tests](../../native/src/checks/tests.rs) passed with fixture responses on Linux under WSL on 15 December 2026 UTC. Run `cargo test --locked -p gauge-local --lib checks::` from `native/` to exercise the grader, including the [focused cases](../../native/src/checks/tests/jobs.rs). These offline tests supply no model measurements.

## One fast answer and three mistakes

On 16 December 2026 at 09:00 UTC I ran the installed Ubuntu package from `321b024` under WSL2 with no network or GPU. I opened the app in a new profile with a verified processor engine and one file on disk, chose **Test this model** and left everything on Auto. The setup was Qwen2.5 0.5B Q4_K_M with `b13171-linux-cpu`, 4,096 tokens of context and eight threads. The 397,808,192-byte file’s SHA-256 was `6eb923e7d26e9cea28811e1a8e852009b21242fb157b26149d3b188f3a8c8653`.

[The result](miss-result.png) showed 116 ms to the first token and 102.7 tokens/s over the 128-token writing sample. The three checks took 702 ms. The full trial took 2.586 seconds. It earned **Cooked**. All three answers missed the requirement.

| Check | What the grader could establish |
| --- | --- |
| Shelf | It chose the dictionary’s new shelf. The question was about the atlas. |
| Instructions | It chose the first word in place of the second and joined the pair with a comma. |
| JSON | It got the values right and wrapped the object in a code block. A JSON reader would reject it. |

A fixed hint applies only when the complete answer supports it. A sentence that mentions a shelf is insufficient. The [earlier test](ci.md#a-local-run-without-the-network) is still an earlier test. There is no transcript to regrade. Speed changed between the two runs on a shared host. They cannot tell us what caused that change.

The worker exited, the lock was free and the database contained one measurement. I followed [Check alternatives](miss-quote.png) to a 5.3 GiB quote, then [opened Explore](miss-explore.png), [checked the same file](miss-details.png) and reopened [the original test](miss-saved.png). That left the file, answers and row count unchanged. No transfer began.

### Open the same record on a later build

At 09:07 UTC I opened a copy of that profile with `cdf4e09`. The app ran offline. In [Explore](miss-first.png) the result says **0 of 3 passed** above the writing speed. A [GitHub retry](check-offline.png) correctly failed. I reopened [the same test](miss-held.png) and checked the measurement time, processor, explanations and grade. One trial was still saved, the model was unloaded and the lock was free. No new inference ran.

### Copy an answer and free memory

At 10:16 UTC I used the installed 0.3.1 Ubuntu package from [22d2d5e](https://github.com/ahmadbasyouni10/gauge/tree/22d2d5edc99cf620b9748257c7a220e56714535a) under WSL2. The private display had its own clipboard. No GPU or external network was available to the process. I opened a copy of the profile with the same 09:00 result, chose the downloaded Qwen2.5 0.5B file and selected **Try in chat**.

I asked for three words. [Select latest reply](copy-reply.png) by keyboard, then Ctrl+C, put only `Green River Stone` on the test clipboard. Ctrl+A inside the message log followed by Ctrl+C also copied just those 17 bytes. [Stop & free memory](after-stop.png) closed chat. The model server exited and released the lock. One saved test remained, identical to the original row. The three words were absent from a case-insensitive byte search of this SQLite database and its side files. A person who copies an answer still needs to manage their own clipboard.
