# First contribution · protect llama-bench JSON

**Local proposal only.** Read [the 17-line change](llama-bench-depth.patch) beside the [CPU workflow it extends](https://github.com/ggml-org/llama.cpp/blob/f5a555cce107b4f5bb27b761bcc76ce770a3ac56/.github/workflows/build-cpu.yml#L116-L133). No upstream pull request was opened.

## Start with the number in Gauge

Your empty-context prefill processed 512 input tokens three times. The first trial took 261,961,300 nanoseconds, or 0.262 seconds. Dividing 512 by the unrounded time gives 1,954.49 tokens per second.

| First trial | Second | Third | Mean | Sample standard deviation |
|---:|---:|---:|---:|---:|
| 1,954.49 | 1,961.75 | 1,962.55 | 1,959.60 | 4.44 |

**1,959.6 ± 4.44 tok/s** means the standard deviation was about 0.23% of the mean. The first trial fell more than 4.44 below the mean. That is normal. The ± value describes spread and does not bound the results or predict accuracy. The benchmark stores full nanosecond samples and rounds the displayed rates. [Inspect the first recorded row](../Baseline.json).

## Read only these parts of the upstream code

1. [Merged PR #13096](https://github.com/ggml-org/llama.cpp/pull/13096/files) introduced context depth. [PR #16944](https://github.com/ggml-org/llama.cpp/pull/16944/files) reused cached state at a computed depth. These are other contributors' examples.
2. [Create the tests](https://github.com/ggml-org/llama.cpp/blob/f5a555cce107b4f5bb27b761bcc76ce770a3ac56/tools/llama-bench/llama-bench.cpp#L1324-L1373). Each depth produces a prompt test and a separate generation test. A zero in one token-count column identifies which operation is absent.
3. [Find the stopwatch](https://github.com/ggml-org/llama.cpp/blob/f5a555cce107b4f5bb27b761bcc76ce770a3ac56/tools/llama-bench/llama-bench.cpp#L2431-L2507). The runner fills or restores prior context before starting the timer. Each timed repetition adds one elapsed time to `samples_ns`.
4. [Convert time to speed](https://github.com/ggml-org/llama.cpp/blob/f5a555cce107b4f5bb27b761bcc76ce770a3ac56/tools/llama-bench/llama-bench.cpp#L1535-L1545), [compute spread](https://github.com/ggml-org/llama.cpp/blob/f5a555cce107b4f5bb27b761bcc76ce770a3ac56/tools/llama-bench/llama-bench.cpp#L110-L118), then [write JSON](https://github.com/ggml-org/llama.cpp/blob/f5a555cce107b4f5bb27b761bcc76ce770a3ac56/tools/llama-bench/llama-bench.cpp#L1770-L1797). A missing depth can silently turn a long-context measurement into a misleading baseline in downstream tools.

## What the test checks

The existing Ubuntu CPU job already builds a tiny model. Reuse it without adding a download, dependency or GPU. Run 16 prompt tokens and 4 generation tokens separately at depths 0 and 8. Repeat each twice.

| Prior tokens | Prompt tokens | Generated tokens | Samples per array |
|---:|---:|---:|---:|
| 0 | 16 | 0 | 2 |
| 0 | 0 | 4 | 2 |
| 8 | 16 | 0 | 2 |
| 8 | 0 | 4 | 2 |

Sort and compare all four tuples so missing and duplicate rows fail but output order can change. Check the length of both arrays. A timing threshold would vary across CI machines. This checks the export contract only. If the runner reported the correct depth but skipped the actual cache fill, this test would still pass.

## Evidence and limits

At [upstream f5a555cce1](https://github.com/ggml-org/llama.cpp/tree/f5a555cce107b4f5bb27b761bcc76ce770a3ac56), I checked CPU CI, [CTest registration](https://github.com/ggml-org/llama.cpp/blob/f5a555cce107b4f5bb27b761bcc76ce770a3ac56/tests/CMakeLists.txt), workflow and test scripts, and [related PRs](https://github.com/ggml-org/llama.cpp/pulls?q=is%3Apr+%22llama-bench%22+%22n_depth%22). I found no matching automated check. No existing output bug has been demonstrated.

Local checks passed with the Windows b13171 CPU backend, one thread and the [1.19 MB stories260K GGUF](https://huggingface.co/ggml-org/models/blob/main/tinyllamas/stories260K.gguf). The checker accepted real and reversed rows, rejected omitted and duplicate rows, an altered depth and a missing sample from either array. The patch passed `git apply --check` against the pinned workflow and its shell block passed `bash -n`. I did not build upstream master or run Ubuntu CI's conversion step, ARM64 job or full CI.

## Your review gate

Open the patch as text. Predict the four rows without looking, explain why two repetitions still produce only four rows, and point to the exact line where timing starts. Review [contribution rules](https://github.com/ggml-org/llama.cpp/blob/master/CONTRIBUTING.md) and [AI guidance](https://github.com/ggml-org/llama.cpp/blob/master/AGENTS.md). Before sharing, recheck duplicates, confirm maintainers want this CI coverage, reproduce on current source, run the required checks and disclose assistance. First-time contributors should keep one PR open. You should be able to debug and defend every line yourself.
