import { lessons } from './learn.mjs'
import checkoutRun from './checkout-run.mjs'
import { exercise } from './checkout.mjs'
import { get, stages, num, duration, durationSeconds, retained } from './data.mjs'
const flow = (...items) =>
  `<div class="flow">${items.map((name, i) => `<div><small>0${i + 1}</small>${name}</div>`).join('')}</div>`
const link = (url, title) => `<a target="_blank" rel="noreferrer" href="${url}">${title} ↗</a>`
const llama = 'https://github.com/ggml-org/llama.cpp'
const code = llama + '/blob/f5a555cce107b4f5bb27b761bcc76ce770a3ac56/tools/llama-bench/llama-bench.cpp'
const goals = [
  'Find the empty-context row and open its reading time.',
  'Explain why the read and write tests have different token counts.',
  'Show which two speeds produce the retained percentage.',
  'Trace one result from llama-bench through JSON into the chart.',
  'Stop local chat when you finish and check the change in GPU memory.',
]
const chaptersBySlug = [
  'read',
  'spread',
  'code',
  'models',
  'agents',
  'patch',
  'setup',
  'evaluate',
  'study',
]
export function teach(root, run) {
  const ds = stages(run),
    read = get(run, 0, 0),
    write = get(run, 0)
  const samples = read.samples_ts
    .map(
      (v, i) =>
        `<tr><td>${i + 1}</td><td>${num(512000 / v, 2)} ms</td><td>${num(v, 2)} tokens/s</td></tr>`,
    )
    .join('')
  const chapters = [
    [
      'Read a run',
      `<p class="lead">How long does it take the model to read your prompt and write a reply?</p><p>New here? <a href="#guide/setup">Set up a computer</a> · <a href="#guide/evaluate">Read the coding results</a> · <a href="#guide/study">Study the systems</a></p>
    ${flow('Split text<br><b>Tokens</b>', 'Read input<br><b>Prefill</b>', 'Reuse work<br><b>KV cache</b>', 'Write output<br><b>Decode</b>')}
    <details><summary>Why keep a key/value cache?</summary>
<p>Imagine adding one line to a 500-line file. At each ordinary attention layer the new token produces a query, key and value. A query scores earlier keys. Those scores determine how much each stored value contributes. Keeping old keys and values avoids computing them again. Recomputing the same history correctly should give equivalent results within numerical precision. A cache alone doesn’t make the model smarter.</p>
<p>Grouped-query attention shares fewer key/value heads across more query heads. Heads are learned projections, without fixed meanings such as “variables” or “syntax”. The cache in a standard transformer grows with the length of the sequence.</p>
<pre>KV bytes per sequence ≈
2 × tokens × attention layers
  × KV heads × head width × bytes per element</pre>
<p>For 4,096 tokens, 32 layers, 8 KV heads of width 128 and two bytes per element, that’s 512 MiB. This example assumes full attention at every layer. Hybrid models need separate accounting for recurrent state, attention layers and other buffers.</p></details>
    <h3>Explore your context depths</h3>
    <p>A token is a piece of text. Depth counts how many tokens the model had already processed before the stopwatch started. Choose a depth to see the time for each test.</p>
    <div class="worksheet"><div class="wrap">${ds.map((d) => `<button data-depth="${d}">${d ? num(d, 0) : 'Empty'}</button>`).join('')}</div><div id="walk" aria-live="polite"></div></div>
    <p>These are separate llama-bench tests. Reading adds 512 input tokens. Writing generates 128. A real chat also spends time formatting the prompt, queuing, sampling and delivering each token. The reading time alone cannot predict when you’ll see the first word.</p>
    <h3>Try it yourself</h3><p>Open a measured run in <a href="#history">Results</a> and switch between Writing and Reading. Select the first reading value under Measurements. This guide uses a separate recorded example.</p>`,
    ],
    [
      'Understand ±',
      `<p class="lead">The reading test averaged <b>${num(read.avg_ts)} ± ${num(read.stddev_ts, 2)} tokens per second</b>. These numbers answer two different questions.</p>
    <div class="worksheet"><table><thead><tr><th>Trial</th><th>Read 512 tokens</th><th>Speed</th></tr></thead><tbody>${samples}</tbody></table>
    <pre>512 tokens ÷ ${num(512 / read.samples_ts[0], 6)} s ≈ ${num(read.samples_ts[0], 2)} tokens/s</pre></div>
    <h3>How fast?</h3><p>Average the individual speeds. The benchmark exports this as <code>avg_ts</code>. That’s a rate. The model only read 512 tokens per trial.</p>
    <h3>How consistent?</h3><p>The number after ± is <code>stddev_ts</code>, the sample standard deviation. It is ${num((100 * read.stddev_ts) / read.avg_ts, 2)}% of the mean. It describes how much the trials varied. It isn’t a confidence interval or an accuracy score.</p>
    <details><summary>Show the arithmetic</summary><p>Subtract the average from each trial speed, square each difference, add them, divide by the number of trials minus one and take the square root. The benchmark uses unrounded timings.</p></details>
    <h3>Check yourself</h3><p>If a second model writes faster, does it necessarily finish a programming task sooner?</p><details><summary>Reveal answer</summary><p>No. A slower model can finish sooner if it needs fewer tokens, retries or tools. Count successes and time, including failures.</p></details>`,
    ],
    [
      'Follow the code',
      `<p class="lead">Pick one data point. Follow it from a Windows process to the chart in your browser.</p>
    ${flow('Windows<br><b>server/Run.ps1</b>', 'llama.cpp<br><b>llama-bench</b>', 'Run folder<br><b>result.json</b>', 'Browser<br><b>plot.mjs</b>')}
    <h3>Read these files in order</h3>
    <ol><li><code>server/Run.ps1</code> builds the arguments. Look for <code>-p 512 -n 128 -r 3</code>. A reading test, a generation test and three repeats.</li>
    <li><code>Baseline.json</code> holds the original run. Look for <code>n_depth</code>, <code>n_prompt</code>, <code>n_gen</code> and <code>samples_ts</code>. Four depths × two phases = eight rows. Three trials live inside each row.</li>
    <li><code>server/app.mjs</code> exposes those results through <code>/api/history</code>. <code>server/runtime.mjs</code> controls processes and reads live counters.</li>
    <li><code>web/data.mjs</code> checks the paired rows. <code>duration()</code> converts nanoseconds into seconds or milliseconds. <code>web/plot.mjs</code> draws the points.</li></ol>
    <h3>Your definition of done</h3><p>Check off each step when you can explain it. Your browser saves progress when local storage is available.</p>
    <div class="worksheet">${goals.map((g, i) => `<label><input type="checkbox" value="${i}">${g}</label>`).join('')}<b id="progress"></b></div>
    <p>Open PowerShell in the Bench folder to inspect the changes.</p><pre>git log --oneline -8
git diff b102936..HEAD -- web/data.mjs
node --test</pre>`,
    ],
    [
      'Choose a model',
      `<p class="lead">Fit depends on memory. Speed depends on the work per token. Usefulness depends on getting the job right.</p>
    ${flow('SSD<br><b>Weights</b>', 'RAM + VRAM<br><b>Placement</b>', 'History<br><b>Cache</b>', 'Task result<br><b>Grade</b>')}
    <details><summary>Where did my RAM go? Windows, WSL and CUDA</summary><p>Gauge runs Windows binaries directly. Your 15 GiB reading from <code>free -h</code> describes memory visible to the WSL virtual machine. Windows still sees roughly 31 GiB usable. A setting like <code>swap=8GB</code> provides disk space for evicted pages. It adds neither physical RAM nor GPU VRAM. No WSL change is needed here.</p>
<p>CUDA drivers let llama.cpp use your GPU. A prebuilt CUDA release already contains compiled kernels. You need the toolkit when you compile CUDA code yourself. In Linux <code>./build/bin/llama-server</code> means the executable under build/bin relative to the current directory. Ollama is a separate way to manage models.</p></details>
    <h3>9B versus 35B</h3><p>The 9B Q4_K_M file uses four bits for many weights and higher precision for some tensors. The 35B-A3B mixture of experts routes each token through about three billion active parameters. Other weights still need storage. Expert offloading moves selected computation and weights to the CPU, so RAM bandwidth and competing apps matter.</p>
    <p>Qwen4 has a separate, memory-mapped n-gram table. Its 15.54 GB IQ3_XXS file and 21.76 GB Q8 table total 37.30 GB on disk. The OS brings table pages into RAM as needed. The weight quantization, lookup table format and attention cache precision are independent choices.</p>
    <h3>What one RTX 3060 actually did</h3><div class="worksheet"><table><thead><tr><th>Empty context</th><th>Read 512</th><th>Write 128</th></tr></thead><tbody><tr><td>9B · Desktop</td><td>261 ms</td><td>2.34 s</td></tr><tr><td>35B · Busy</td><td>1.04 s</td><td>5.42 s</td></tr></tbody></table></div>
    <p>Three trials per phase. The 35B test used 29 layers of CPU experts and Q8_0 cache. The 9B ran with FP16 cache. Use 9B for quick iteration. Which one fixes more bugs is still open.</p><h3>Repeat fairly</h3><p>Stop chat before benchmarking. Keep apps, depth, repeats and power settings consistent. Test both under Busy and again under Quiet. Reverse the order. A Busy result compared with a Desktop result cannot isolate a model effect.</p>
    <p>Run <code>pwsh -File qwen4/Qwen4.ps1 -Action Menu</code> for the two-file model. Choose 3 to benchmark or 4 for chat on port 8081. Press Ctrl+C in that terminal to release it. The top bar controls 9B on port 8080.</p>
    <p>${link('https://huggingface.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF', 'DASLab model card')}</p>`,
    ],
    [
      'Test agents',
      `<p class="lead">A harness decides what goes in context, which tool to call and when to stop. The model predicts what to do next. Test them separately.</p>
    ${flow('Bug report<br><b>Harness</b>', 'Read a file<br><b>Tool output</b>', 'Try a fix<br><b>Model</b>', 'Run tests<br><b>Grader</b>')}
    <details><summary>Why can’t Qwen just browse?</summary><p>An OpenAI-compatible API lets a client send familiar requests like <code>POST /v1/chat/completions</code> to a local server. It describes message format. It grants no browsing or file access. A harness can offer tools, check a requested action against permissions, run it and return the result to the model. Gauge’s Web tools send the search you choose to GitHub or Hugging Face. Never send private code to a public search service.</p></details>
    <h3>1. Isolate prefix caching</h3><p>Run <code>lab/Replay.cmd</code> with one model active. It seeds a conversation, appends a simulated test result and asks for a number. Each replay runs with prefix reuse off and on. Disabling reuse between requests still allows KV caching within a reply.</p>
    <div class="worksheet"><p>Example task</p><pre>function price(n) { return n * 7 + 3 }
assert.equal(price(6), 44)</pre><details><summary>What should the grader accept?</summary><p>Exactly 45. Check correctness and identical input lengths before comparing timings. Positive time saved means reuse was faster for that pair.</p></details></div>
    <p>The matrix varies stable or changed system prompts, short or long tool outputs, no extra padding or roughly 4K tokens, and reuse off or on. Two requests per condition × 16 conditions = 32 calls per repetition. Open <a href="#lab">Cache lab</a> to inspect the recorded Qwen4 experiment. Switch between a stable and changed prompt. Check how many tokens the model reused.</p>
    <h3>2. Compare real harnesses</h3><p>Gauge ran both clients on five JavaScript maintenance tasks. <a href="#coding">Inspect their code and results</a>. To repeat it, use the pinned ${link('https://opencode.ai/docs/', 'OpenCode')} and ${link('https://aider.chat/docs/install.html', 'Aider')} installations in <code>coding/INSTALL.md</code>. The runner gives both a clean copy of the same task and grades their edits separately. See <code>coding/README.md</code> for settings.</p>
    <h3>3. Compare solo and team runs</h3><p><a href="#coding/review">Inspect the blind review experiment</a>. Give the entire team the same deadline and total token budget as the solo agent. Record failures, retries, tool calls, cached tokens and elapsed time. With one server slot, requests queue. The reviewer needs to prevent enough mistakes to justify extra latency.</p>
    <div class="worksheet" id="checkout"></div>
    <p>Run <code>node lab/checkout.mjs --prepare</code> in the Bench folder to create separate task copies for OpenCode and Aider. The grader stays outside those copies. Use <code>lab/README.md</code> for the commands.</p>`,
    ],
    [
      'Review the patch',
      `<p class="lead">Our first proposed contribution checks that tools like Gauge can trust the structure of llama-bench results.</p>
    <pre>llama-bench -m stories260K.gguf -t 1 -ngl 0 -p 16 -n 4 -d 0,8 -r 2 -o json</pre>
    ${flow('Two depths<br><b>0 and 8</b>', 'Two phases<br><b>16 in or 4 out</b>', 'Four rows<br><b>2 samples each</b>')}
    <p>Predict the four rows. A repeat adds another sample to a row. It doesn’t create another row.</p>
    <details open><summary>Inspect the essential diff</summary><pre>+ expected = [(0, 0, 4), (0, 16, 0),
+             (8, 0, 4), (8, 16, 0)]
+ actual = sorted((r["n_depth"], r["n_prompt"],
+                  r["n_gen"]) for r in rows)
+ assert actual == expected
+ for row in rows:
+     assert len(row["samples_ns"]) == 2
+     assert len(row["samples_ts"]) == 2</pre></details>
    <p>This is a condensed excerpt. The exact patch is <code>docs/llama-bench-depth.patch</code>. Sorting tolerates reordered rows and catches omissions and duplicates. The test cannot prove a reported depth was really computed.</p>
    <h3>Read upstream in 15 minutes</h3><ol>
    <li>${link(llama + '/pull/13096/files', 'PR 13096')} introduced depth. ${link(llama + '/pull/16944/files', 'PR 16944')} changed prior state reuse.</li>
    <li>Find the ${link(code + '#L1324-L1373', 'test cases')}, ${link(code + '#L2431-L2507', 'timer')} and ${link(code + '#L1770-L1797', 'JSON writer')}. Skip CUDA kernels for this contribution.</li>
    <li>Read ${link(llama + '/blob/master/CONTRIBUTING.md', 'the contribution rules')}. Explain why the test checks structure instead of setting a speed threshold.</li></ol>
    <p>The patch applied cleanly to the inspected workflow. A Windows CPU fixture passed and five corrupted outputs failed. Full upstream Ubuntu CI is outstanding. No pull request has been submitted.</p>`,
    ],
  ]
  chapters.push(...lessons)
  root.innerHTML = `<div class="heading"><div class="eyebrow">Gauge / Field guide</div><h1>Inside one benchmark</h1></div>
    <div class="book"><nav class="chapters" aria-label="Guide chapters">${chapters.map(([title], i) => `<button data-chapter="${i}"><span>0${i + 1}</span> ${title}</button>`).join('')}</nav>
    <article class="panel lesson" id="lesson"></article></div>`
  const article = root.querySelector('#lesson')
  function selectDepth(d) {
    const a = get(run, d, 0),
      b = get(run, d)
    const bar = (row, name) =>
      `<div class="between"><b>${name}</b> ${duration(row)}</div><div class="bar"><div style="width:${(durationSeconds(row) * 100) / Math.max(...run.rows.map(durationSeconds))}%"></div></div>`
    root.querySelector('#walk').innerHTML =
      bar(a, 'Read 512 tokens') +
      bar(b, 'Write 128 tokens') +
      `<p>${num(b.avg_ts, 2)} ÷ ${num(write.avg_ts, 2)} = <b>${num(retained(run, d))}%</b> of the original writing speed. This ratio tells you nothing about the answer’s accuracy.</p>`
    root
      .querySelectorAll('[data-depth]')
      .forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.depth === d)))
  }
  function show(i) {
    root
      .querySelectorAll('.chapters button')
      .forEach((b, j) => b.setAttribute('aria-pressed', String(i === j)))
    article.innerHTML = `<h2>${chapters[i][0]}</h2>${chapters[i][1]}<div class="between end"><span>${i + 1} / ${chapters.length}</span>${i + 1 < chapters.length ? ' <button data-chapter="' + (i + 1) + '" class="primary">' + chapters[i + 1][0] + ' →</button>' : '<a href="#history">Return to results →</a>'}</div>`
    if (article.querySelector('#checkout')) exercise(article.querySelector('#checkout'), checkoutRun)
    if (i === 0) selectDepth(ds.at(-1))
    const boxes = [...article.querySelectorAll('input')]
    function update() {
      root.querySelector('#progress').textContent =
        boxes.filter((b) => b.checked).length + ' of ' + boxes.length + ' complete'
    }
    for (const box of boxes) {
      const key = 'gauge.check.' + box.value
      try {
        box.checked = localStorage.getItem(key) === 'true'
      } catch {}
      box.onchange = () => {
        try {
          localStorage.setItem(key, String(box.checked))
        } catch {}
        update()
      }
      update()
    }
  }
  root.querySelector('.book').onclick = (e) => {
    const node = e.target.closest('button')
    if (!node) return
    if (node.dataset.chapter != null) {
      location.hash = 'guide/' + chaptersBySlug[+node.dataset.chapter]
    }
    if (node.dataset.depth != null) selectDepth(+node.dataset.depth)
  }
  show(Math.max(0, chaptersBySlug.indexOf(location.hash.split('/')[1])))
}
