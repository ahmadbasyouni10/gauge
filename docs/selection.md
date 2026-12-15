# Choosing the next experiment

If you have 7 GB of downloads left, a 6 GB model can take almost the whole budget.
Suppose the same publisher offers a 3 GB version, and a second model costs 4 GB.
Gauge suggests the 3 GB and 4 GB files so you can test two models. Raise the budget to
10 GB and it can restore the preferred 6 GB version. Already have a model on disk?
Include it as a free baseline.

## From files to trials

```text
Inspected files → estimated fit → small trial list → measured coding study
                     ↓                   ↓                      ↓
               Check unknowns     Confirm downloads       Keep tradeoffs
```

1. [Inspect the files](discovery.md) at your intended context size. Memory is a per-run constraint. Test one model at a time. Leave room for the other programs you normally keep open.
2. Set a total download budget. A 0 GB budget allows local files only. Gauge counts all shards in decimal GB, checks integer byte totals before display rounding and charges local selections zero. It does not check free disk space, initiate downloads or reserve memory.
3. Test one variant from each shortlisted family. Use the same task set, harness version, context, prompt, time and token limits. Gauge groups matching file stems inside a single repository revision. Two publishers can both distribute a file called `model-Q4_K_M.gguf` and still get separate trials.
4. Use remaining slots for a second quantization. To isolate its effect, verify the base checkpoint and conversion settings. If the larger file crosses from GPU to hybrid placement, record that change too. A measured slowdown could come from offloading.
5. Compare harnesses with the strongest surviving model and one alternative. Run every combination in this smaller grid, rotate run order and repeat. Include failed attempts. Keep studies on different hardware or task versions separate.

## How the shortlist works

[`planTrials`](../web/tournament.mjs) takes the ordered rows from `compareVariants`. It sets review and excluded rows aside. If all shards have SHA-256 values, the ordered hashes and byte lengths identify a repeated artifact across publishers. Otherwise it uses source, revision, name, byte count and paths. It never assumes a matching local filename proves a download is already present.

Local variants with the same architecture and filename stem form a tentative family. Gauge can group them with a single remote snapshot when a filename, architecture and byte count match unambiguously. This is a planning convenience. Verify the publisher, base checkpoint and checksums before attributing results to quantization. A remote file always retains its full download cost.

The planner reserves the cheapest file per family in ascending cost order, then fills leftover slots with distinct family and format pairs. It exchanges reservations only when it can preserve family coverage, trial count and the total budget. The default cap is three.

For a family with multiple slots, Gauge favors different nominal bit widths before repeating one. Starting at `Q4_K_M`, it prefers `Q5_K_M` and `Q3_K_M` on the same device over two more 4-bit recipes. When the closest labels are unavailable, it considers other recipes at the same placement, then changes in placement. A label such as **GPU → Hybrid** flags a possible offload cost. Limits can still leave only same-width options. The numbers in format names are approximate guides to precision. They do not predict actual memory usage, speed or correctness.

For `n` inspected variants and a limit of `k` trials, sorting and checking reservations costs `O(n log n + nk)`, plus reading the shard metadata. The test suite compares the result against every possible subset of a small fixture.

## Reading measured results

`pareto(report, taskId, round)` accepts one Gauge coding report. For example, run this from the repository root in a terminal with Node installed.

```sh
node --input-type=module -e "import {pareto} from './web/tournament.mjs'; import report from './web/coding-sample.mjs'; console.table(pareto(report).frontier.map(r => [r.model.title, r.client.title, r.solved, r.expected, r.wall]))"
```

The columns give the model, harness, solves, attempted cases and total elapsed milliseconds. The bundled study is a saved example. To evaluate your machine, use your own report.

Gauge validates task fingerprints and checks that every model and harness pair attempted the same selected tasks and rounds. Missing attempts or zero solves yield an empty shortlist. A timeout counts as an unsuccessful attempt. The report author must still keep the hardware, environment and runtime settings consistent.

First keep only the highest solve count. Among ties, keep a pairing unless another is at least as good on every measure and strictly better on one.

| Measure | Preference |
| --- | --- |
| Tasks solved in every selected round | More |
| Total wall time including failures | Less |
| Generated tokens across attempts | Fewer |

Two pairings can both survive. One may finish sooner while the other emits fewer tokens. Token counts depend on the tokenizer, so check elapsed time and actual resource usage before inferring cost. Tiny differences in a single study can be noise. Repeat close results under the desktop conditions you care about.

Run `node --test test/tournament.test.mjs` to check both selection stages offline.
