# A decision with a failure condition

The original work spans three problems. A **fit estimator** predicts capacity before download. A **benchmark harness** executes repeatable trials. A **recommender** changes the proposed setup based on evidence. Gauge has parts of each. The core is the third one, since a failed trial must be able to change what the product recommends next.

## Working brief

Start with local GGUF headers, signed or hashed release artifacts, raw timing rows and actual per-task outcomes. Build a recommendation that one person can disprove on their computer in a single click. Reject unsupported runtime and artifact pairs before comparing speed. Try an empty profile, a known file with old results, a partly downloaded file, a busy GPU and no GPU. Use real launches, timestamped traces and repeatable failure injection. When plausible choices differ, prototype the smallest experiment that separates them. Favor bounded downloads, one active workload and a usable fallback. Let the user own branding and personal stories.

The extra work a specialist would do is control confounders. Randomize order in paired timing tests, block on machine state, read the distribution and retain the failed samples. For a single setup, compare against repeatability first. An outcome is wrong if changing the bytes keeps the same verdict, an untested task receives the top verdict, or completion leaves an unowned server in memory.

## Vocabulary that changes what ships

| Term and source | Where it changes this product |
| --- | --- |
| [GGUF quantization](https://huggingface.co/docs/hub/en/gguf) stores groups of weights at selected precisions. | Compare actual variants, never transfer the original model's quality rating onto a smaller file. |
| [Repository revision](https://huggingface.co/docs/hub/en/repositories-getting-started) identifies a particular version in Git. | Pin a reproducible download and check its bytes separately. |
| [Prompt processing](https://github.com/ggml-org/llama.cpp/blob/master/tools/llama-bench/README.md) processes input tokens together. | Show why a long prompt can delay the first word. |
| [Token generation](https://github.com/ggml-org/llama.cpp/blob/master/tools/llama-bench/README.md) produces successive tokens. | Explain a rate through an estimated answer duration. |
| [Evaluation harness](https://www.swebench.com/) supplies the task, environment and grading rules. | Ask which tools and task version produced a pass. |
| [Model card](https://huggingface.co/docs/hub/en/models-cards) documents a model's intended use and limitations. | Link to the publisher and record license and known gaps. |
| [Exclusive file lock](https://docs.rs/fs2/latest/fs2/trait.FileExt.html) allows only one cooperating process to hold a resource. | Prevent an app and a terminal test from sharing one GPU trial. |
| [Atomic commit](https://www.sqlite.org/atomiccommit.html) makes a set of updates visible together. | A crash must not leave half a result labeled complete. |
| [Inter-process communication](https://v2.tauri.app/concept/inter-process-communication/) carries a typed request between the web view and native process. | Expose a test by model ID instead of a shell to the UI. |
| [Write-ahead log](https://www.sqlite.org/wal.html) records changes before folding them back into the main database. | A history reader can coexist with an in-progress writer. Always export through an explicit snapshot. |

Two useful neighbors are clinical testing, where an inconclusive result stays separate from a failure, and operating systems, where admission control reserves capacity before starting work. Local tests cannot establish clinical levels of confidence and a desktop cannot guarantee exclusive access to VRAM. Keep denominators visible and sample free space again before launch.
