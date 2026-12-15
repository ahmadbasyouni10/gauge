# Comparing sequential trials

Choose two to five runs. Change one thing at a time, such as the weight file or the GPU layer count. Keep the applications you normally use open throughout the comparison. Save a separate study if you want to close them and measure the effect.

## Read one row

At a depth of 4,096, each test starts with 4,096 prior tokens. Gauge reads two independent measurements from `llama-bench`.

| Stage | Fixed work | Rate | Elapsed time |
| --- | --- | --- | --- |
| Prefill, or pp512 | Process 512 new input tokens | Input tokens per second | Time to process the block |
| Decode, or tg128 | Generate 128 new tokens | Output tokens per second | Time to generate the block |

The [bundled example](../Baseline.json) at zero depth reads about 1,960 input tokens per second, taking 261 ms for 512 tokens. It generates about 54.8 tokens per second, taking 2,336 ms for 128 tokens. A faster reader can still be a slower writer. Loading the model, waiting for a server, tokenizing text and running tools can add more time in an application.

Gauge uses the reported mean duration in nanoseconds when available. Otherwise it estimates milliseconds as `1000 × tokens / mean rate`. Averaging rates and averaging durations can produce slightly different answers.

**Variation** is the decode rate's reported standard deviation divided by its mean, multiplied by 100. In the example, `0.93 / 54.8 × 100 ≈ 1.7%`. A single sample leaves this field blank. Variation describes the spread of the measurements. It does not give a probability that one setup will win next time.

## When Gauge marks the fastest result

Gauge compares the mean decode rates at the selected depth and preserves input order. Exact ties share the fastest marker. If the fastest run's measured range overlaps another, Gauge flags the overlap. Even separated ranges from a few repetitions can be misleading. Run the queue again in reverse order to check for effects from heat, background work and file caching.

The [comparison module](../web/comparison.mjs) checks each run and compares the recorded controls across runs.

- The desktop profile, machine and driver metadata, benchmark build, backend, batch sizes, threads, attention settings, cache types and remaining benchmark flags must agree. Changing free RAM or occupied VRAM alone does not change the identity of the machine.
- Every depth needs the same paired tests and repetition count. Shared depths remain available for inspection when schedules differ, with ranking disabled. A missing rate stays blank.
- Model files, GPU layer counts and CPU expert placement can vary between trials. For CPU-only trials Gauge recognizes the launcher's explicit `--device none`. An offload warning means you are comparing whole configurations. Keep offload fixed to isolate a change in quantization.
- Conflicting metadata, mixed files within one run, or repeated run IDs suppress the ranking. Older snapshots may lack enough settings to compare. Repeat with the same launcher if needed.

Matching metadata cannot prove identical background load, clock speeds or temperatures. Tokenizers can also split the same source code differently. Follow a speed test with a [coding study](selection.md#reading-measured-results) using the same tasks and harness settings.

Run `node --test test/comparison.test.mjs` from the repository root to check the comparison logic offline.
