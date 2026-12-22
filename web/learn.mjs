export const lessons = [
  [
    'Set up a PC',
    `<p class="lead">Start with one question. How long can you wait for an edit that passes every test?</p>
<div class="flow"><div><small>01</small>Inspect<br><b>Hardware</b></div><div><small>02</small>Fit<br><b>Weights</b></div><div><small>03</small>Run<br><b>Inference</b></div><div><small>04</small>Verify<br><b>Edits</b></div></div>
<h3>Choose a starting point</h3>
<details open><summary>Windows with a discrete GPU</summary><p>Use the Windows CUDA build of llama.cpp with an NVIDIA driver. Gauge’s dashboard and model process are separate. Run <code>node server/app.mjs</code> to start the dashboard. Start 9B in the top bar, or use <code>pwsh -File qwen4/Qwen4.ps1 -Action Menu</code> and choose <b>4</b> for 35B. Choose <b>5</b> for the 16K coding preset. Use one at a time. For 9B use the dashboard’s power button to stop it. For 35B press Ctrl+C in its terminal. Closing the chat tab alone leaves weights loaded.</p><pre>nvidia-smi --query-gpu=name,memory.used,memory.total --format=csv</pre><p>Option 4 uses general chat defaults. The study used 29 CPU expert layers, 16K context, Q8_0 keys and values, reasoning off. See <code>coding/study.example.json</code> for exact settings.</p></details>
<details><summary>Linux or WSL2</summary><p>Use a Linux build of the runtime and <code>native/dist/gauge-linux-x86_64</code> for x86-64 machines. WSL reports the VM’s available memory. The Windows server can use host RAM. This study leaves inference on Windows and uses Linux for disposable coding clients. A pipe carries local API requests between them. With WSL’s default NAT, localhost in Linux may differ from localhost in Windows.</p><pre>free -h
nvidia-smi
./native/dist/gauge-linux-x86_64 doctor</pre><p><a href="https://learn.microsoft.com/en-us/windows/wsl/networking">Microsoft’s WSL networking guide ↗</a></p></details>
<details><summary>Apple silicon or CPU only</summary><p>The standalone HTML can inspect GGUF files in your browser. In Model finder, select unified memory for Apple silicon or CPU only for a machine with no GPU. Reserve headroom for your OS and other apps. Build the native CLI from source and use the matching llama.cpp build. Apple Silicon passed a Rust target check here. Native execution and Metal performance still require a Mac.</p></details>
<h3>Try a model you already have</h3>
<ol><li>Open <a href="#models">Model finder</a>. Enter the available memory, desired history and typical app load. Alternatively import the Rust CLI’s hardware JSON.</li>
<li>Choose a local GGUF including all shards. The reader examines file headers without uploading weights. A public search sends your query to Hugging Face.</li>
<li>Start with one configuration. Run a short benchmark. Check for memory errors, disk paging and a usable generation speed before increasing context. A model that barely fits may slow down sharply when other apps start.</li>
<li>Compare the same tasks with the same settings. Keep the fastest configuration that meets your accuracy target. If none qualifies, say so.</li></ol>
<h3>What lives where?</h3>
<p>The model is the set of learned weights. GGUF is a file format. llama.cpp reads weights and computes tokens, often using CUDA kernels on NVIDIA GPUs. Its HTTP server exposes chat completions. The harness decides what to put in the prompt and changes files. Gauge measures the result. Ollama is optional.</p>
<p><a href="https://github.com/ggml-org/llama.cpp/blob/master/docs/build.md">llama.cpp build options ↗</a> · <a href="https://docs.nvidia.com/cuda/wsl-user-guide/index.html">CUDA on WSL ↗</a></p>`,
  ],
  [
    'Run an evaluation',
    `<p class="lead">A fast answer is useful when the resulting code works. Start by trying to break one answer.</p>
<h3>Trace a real edit</h3><p>Open <a href="#coding">Coding trials</a> and select the timeline bug. Compare the 9B patches. Sorting the caller’s array in place changes it. Spreading an array copies the outer array but leaves inner pairs shared. Both approaches can pass ordinary examples.</p>
<pre>input = [[6,8], [1,4], [3,5]]
result = [[1,5], [6,8]]

What if Object.freeze protects every input pair?</pre>
<p>In the score table, select any cell. Read the original issue, inspect additions and deletions, then look at the held-out cases. Switch to Requests to see how much text went in, how much was reused and how many calls the client needed. The second round reverses the order. On the 35B study, try the 20-second and 30-second deadlines to see how the choice changes. A client can pass once and fail next time.</p>
<h3>A practical choice for the measured PC</h3>
<p>Start with Qwen4 and OpenCode for an issue that needs inspection across files. For a small change where you know the file, Qwen4 with Aider is a useful first pass. In the five-task sample OpenCode solved six attempts and Aider solved five. The only difference in full solves was one change-feed repair. At a 20-second deadline Aider delivered three passing patches and OpenCode delivered none.</p>
<p>OpenCode made 36 requests and reused 120,450 of 166,128 input tokens. It still processed 45,678 fresh tokens. Aider processed 12,674. For a batch of ten attempts OpenCode took 349 seconds and Aider took 171. Divide by their six and five successes for 58.2 and 34.1 seconds of client time per successful edit. This includes time lost on failed tasks.</p>
<h3>How one missing check changed the answer</h3>
<p>Open the <a href="#coding/transfer">Gauge regression</a> and inspect Qwen4 with Aider. Both edits passed 10 of 11 tests. The missing case is precise. If a system prompt changes, the replay can reuse up to 32 fixed header tokens. A row claiming 33 must be marked contaminated even when viewed alone. Checking only when two rows are compared lets the bad row through. Qwen4 with OpenCode passed all 11 twice.</p>
<p>In the <a href="#coding">five-task study</a>, neither client fully solved the concurrent worker pool or CSV parser. For those jobs, break the problem into smaller invariants and ask for tests before trusting a patch. The six budget failures with 9B and OpenCode are a reason to retest with more room for tool calls.</p>
<h3>Try the setup on one file</h3>
<p>Open the Bench folder. Run <code>pwsh -File qwen4/Qwen4.ps1 -Action Menu</code> and choose <b>5</b>. Leave that window open until it reports port 8081. In another terminal run <code>node coding/suggest.mjs --interactive</code>. Use <b>35b</b> and <b>opencode</b> for the strongest result in this study, or <b>aider</b> for a faster first pass. This applies to the tested PC and tasks.</p>
<div class="worksheet"><b>First practice request</b>
<pre>coding/tasks/intervals/fixture/ranges.mjs</pre>
<p>Merge adjacent intervals. Preserve all original pairs, even if the input is frozen. Do not share inner arrays with the caller.</p></div>
<p>The terminal prints the proposal folder. Compare the output with your original. Inputs, transcripts and edits stay under <code>runs/suggestions</code>. No generated code runs in suggestion mode. Start with public files. The client receives only selected files and has no general view of the repository. Stop the model with Ctrl+C in its terminal.</p>
<h3>Why clients differ</h3>
<div class="flow"><div><small>AIDER</small>Files up front<br><b>Full rewrite</b></div><div><small>OPENCODE</small>Read and edit<br><b>Tool calls</b></div><div><small>GAUGE</small>Same rules<br><b>Test files</b></div></div>
<p>Here Aider gets the target files and visible tests up front. It returns complete file replacements. OpenCode can inspect files and use targeted edits. Each model request competes for the same 2,048-token output budget. Extra tool calls can prevent a bad edit, or exhaust the budget. The comparison includes client startup and retries. Neither client sees the held-out tests or has permission to run a shell in the study.</p>
<h3>Does a second agent help?</h3>
<p>Open <a href="#coding/review">Second pass</a>. In this experiment two clients run sequentially on one model. Aider drafts an edit. OpenCode gets only the issue, current files and visible tests in a fresh session. It can fix a defect, keep the draft or introduce a regression. Neither stage knows the grade.</p>
<div class="flow"><div><small>01</small>Saved edit<br><b>Aider</b></div><div><small>02</small>Subtract<br><b>Draft cost</b></div><div><small>03</small>Cold review<br><b>OpenCode</b></div><div><small>04</small>Compare<br><b>Same tests</b></div></div>
<p>Track which failures became correct, which correct edits broke and the added time per attempt. If an answer changes from seven to eight passing checks but still misses one, it remains unsolved. A parallel swarm would run several independent candidates, then pay for a way to select or combine them. That requires its own experiment, including GPU contention and the cost of selection.</p>
<p>Qwen4 improved from five to eight full passes with a second agent. The three gains came from one change-feed edit and two worker-pool edits. The reviewer used up the budget on both CSV attempts. That explains why total checks fell from 75 to 72 even as full passes increased. Review added a median 31.2 seconds per draft.</p>
<details open><summary>How can a 9/9 worker pool still have bugs?</summary>
<p>In Second pass, filter to the worker pool and inspect the reviewed edit in round one. All nine original checks pass. Follow the lifetime of a single queued job through the code.</p>
<ol><li>A queued job subscribes to an abort signal. When work begins, the code removes the listener only for jobs admitted immediately. A queued job leaves a listener attached after it finishes. A long-lived signal can hold completed jobs in memory.</li>
<li>The promise resolves before the continuation that releases the slot. A caller awaiting the result can submit another job before the pool marks the worker free. That job starts late.</li></ol>
<pre>await submit(() =&gt; 1)
let started = false
const next = submit(() =&gt; { started = true })
// Is started already true here?</pre>
<p>The reviewed patch returned false at that point. The reference returned true. Read <code>coding/audit/probe.mjs</code> and run <code>node coding/audit.mjs</code> with the isolated tools installed. Both checks were written after reading the edit. They are excluded from the published scores. Add them to a future version before comparing new models.</p></details>
<h3>Reproduce it</h3>
<p>Run these from the Bench directory. The first command only prints a plan. The second checks the reference solutions.</p>
<pre>node coding/study.mjs --config coding/study.example.json
node coding/tasks/check.mjs</pre>
<p>To run it, add <code>--execute</code> to the first command. Use <code>coding/transfer.json</code> for a shorter study. It starts one dedicated local server at a time. Use Coding → Import JSON to load the new report. Setup is in <code>coding/INSTALL.md</code>. Each study saves local logs. Review source files and metadata before sharing a report.</p>
<h3>Read the code in this order</h3>
<ol><li><code>coding/tasks/intervals/task.json</code> defines what success means. Read <code>fixture/ranges.mjs</code>, then try the task before inspecting <code>hidden.mjs</code>.</li>
<li><code>coding/client.mjs</code> configures each harness. Look for the client’s model name, the edit format and which tools it can use.</li>
<li><code>coding/runner.mjs</code> enforces the budget. <code>coding/isolate.sh</code> separates the client workspace from the grader. <code>coding/pack.mjs</code> pairs results with the original tests.</li>
<li><code>web/coding-data.mjs</code> decides which attempts count and what a time budget buys you. <code>native/src/process.rs</code> manages the lifecycle of a throughput benchmark.</li></ol>
<details><summary>Where do the conclusions stop?</summary><p>Five small JavaScript maintenance tasks are a diagnostic. They say little about large C++ repositories, debugging with a terminal, other quantizations or hour-long sessions. Comparing whole configurations can guide your own setup. The scores cannot separate the effect of model weights from quantization or CPU placement.</p></details>`,
  ],
  [
    'Study the systems',
    `<p class="lead">Build one mental model of the path from an issue to a verified patch. Then measure the expensive parts.</p>
<h3>A short reading path</h3>
<ol>
<li><a href="https://aider.chat/docs/more/edit-formats.html">Aider’s edit formats ↗</a>. Why would replacing an entire file consume more tokens than a targeted diff? Compare it to <a href="https://opencode.ai/v1/docs/providers/">OpenCode V1 providers ↗</a>. The study used V1.19.6. Check <a href="https://opencode.ai/docs/migrate-v1/">migration notes ↗</a> before reusing config with V2.</li>
<li><a href="https://www.anthropic.com/research/demystifying-evals-for-ai-agents">Anthropic on agent evaluations ↗</a>. Identify the task, trial, transcript and grader in this repo. Predict which tests a shallow patch would pass.</li>
<li><a href="https://cursor.com/blog/continually-improving-agent-harness">Cursor’s harness evaluation ↗</a>. Take a real failure from daily work, minimize it and turn it into a repeatable task. Strip private identifiers and internal code.</li>
<li><a href="https://openai.com/index/harness-engineering/">OpenAI on harness engineering ↗</a>. Look for the role of readable tooling and independent verification. Compare those ideas with the runner’s permission boundary.</li>
<li><a href="https://github.com/ggml-org/llama.cpp/tree/master/tools/llama-bench">llama-bench ↗</a>. Find where history is prepared, where timing starts, and which samples survive export. Then <a href="#guide/patch">review the proposed test</a>.</li></ol>
<h3>Separate the benchmark from the inference engine</h3>
<p>Gauge can test many engines through adapters. Your own engine can start small. Finish separate Q, K and V projections in the toy. Assert equivalent cached and uncached logits before optimizing. Load one real trained model, compare a CPU forward pass against known outputs and add one GPU operation at a time.</p>
<div class="flow"><div><small>01</small>Waiting<br><b>Scheduler</b></div><div><small>02</small>Admission<br><b>KV blocks</b></div><div><small>03</small>One step<br><b>GPU batch</b></div><div><small>04</small>Stream<br><b>Retire or loop</b></div></div>
<p>When a request finishes, free its cache blocks. Admit new work at the next step. That is the core of continuous batching. Write tests for cancellation, block reuse and fairness. Compare throughput and tail latency across concurrent users. One local chat is a different workload from a production serving queue.</p>
<p>For a CUDA exercise read <code>cuda/read_bandwidth.cu</code>. The study PC’s RTX 3060 read 256 MiB per pass in a median 0.854 ms, or <b>314.4 GB/s</b> of requested data. The CPU checked the GPU results. Inspect <code>cuda/rtx3060.json</code> for the samples. Compare this synthetic read bandwidth with the bytes a decoder would have to fetch for each token. Caches, quantization, CPU offload, expert routing and computation all affect actual throughput. A memory benchmark alone cannot predict model speed.</p>
<h3>The product opportunity</h3><p><a href="https://github.com/AlexsJones/llmfit">llmfit ↗</a> estimates compatibility. <a href="https://github.com/jordimarsal/ggufbench">ggufbench ↗</a> also covers agent behavior. Gauge asks a more personal question. Which setup delivered a correct edit on your tasks before your deadline, and can you inspect the code that earned that score?</p>`,
  ],
]
