const esc = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
const link = (path, label) => `<a href="${esc(path)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`
const num = (n, digits = 0) => n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits })
const date = t => new Date(t).toLocaleDateString('en-GB', { timeZone:'UTC', day:'numeric', month:'short', year:'numeric' })
const size = n => num(n/2**30, 2) + ' GiB'
const { variants, study, timing, example, graph } = book
const modelName = variants[0].title + ' · ' + variants[0].quant
const replayRate = example.points.at(-1).rate
const setupNote = [example.gpu, num(example.context)+' tokens of context', example.cache.toUpperCase()+' cache',
  example.threads+' threads', example.apps.join(', ')+' open'].map(esc).join(' · ')
const catalog = link(book.catalogFile, 'File catalog') + ' · ' + date(book.asOf)
const llamaDocs = path => 'https://github.com/ggml-org/llama.cpp/tree/master/tools/' + path
const metric = (value, description) => `<div class="metric">${esc(value)} <span>${esc(description)}</span></div>`
function bar(label, text, fraction) {
  return `<div><div class="row"><span>${esc(label)}</span><strong>${esc(text)}</strong></div>
    <div class="track" aria-hidden="true"><i style="width:${100 * Math.min(1,Math.max(0,fraction))}%"></i></div></div>`
}
function slider(id, name, min, max, value, step = 1) {
  return `<div class="range">
    <label for="${id}">${name}<output for="${id}" id="${id}-label"></output></label>
    <input id="${id}" type="range" min="${min}" max="${max}" value="${value}" step="${step}">
  </div>`
}
function select(id, name, labels, initial = 0) {
  return `<label>${name}<select id="${id}">${labels.map((label,i) => `<option value="${i}"${initial === i ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select></label>`
}

const lessons = [
  {
    id: 'tokens', label: 'Tokens', title: 'A space can change the token count',
    intro: 'A tokenizer turns text into a sequence of vocabulary entries. Its integer IDs are what the model consumes. One word may use several entries.',
    source: 'Toy vocabulary · Try changing the space before score',
    controls: `<label for="line">Code to split</label><input id="line" type="text" maxlength="80" value="return score;" spellcheck="false" autocomplete="off">`,
    render({ line }) {
      const words = ['return',' score','sc','ore','ing','ed','const',' +',' =',' value']
      const pieces = []
      while (line) {
        const token = words.find(w => line.startsWith(w)) || String.fromCodePoint(line.codePointAt(0))
        pieces.push(token)
        line = line.slice(token.length)
      }
      return metric(pieces.length, 'tokens in this example') +
        `<div class="tokens">${pieces.map(t => `<span>${esc(t.replaceAll(' ', '␣'))}</span>`).join('')}</div>
        <p>␣ marks a space. This miniature tokenizer takes the first match in its list, then falls back to one Unicode character.</p>
        <p>Its whole list is ${words.map(w=>`<code>${esc(w.replaceAll(' ', '␣'))}</code>`).join(' ')}.</p>`
    },
    takeaway: 'Real models have their own vocabulary, merge rules and chat template. For the true count, use that model’s tokenizer on the full formatted conversation, including tool definitions.',
    refs: link('https://huggingface.co/docs/transformers/en/tokenizer_summary', 'Hugging Face · Tokenization algorithms'),
  },
  {
    id: 'attention', label: 'Attention', title: 'Which prior token matters here?',
    intro: 'A query describes what the current position seeks. Prior positions supply keys for matching and values to combine. In causal attention, future positions are hidden.',
    source: 'Toy head · One number per vector',
    controls: slider('query','Query',-4,4,1,.25),
    render({ query }) {
      const keys = [-1,0,1], values = [2,6,10]
      const scores = keys.map(k => Math.exp(query*k))
      const weights = scores.map(x => x/scores.reduce((a,b)=>a+b))
      const value = weights.reduce((n,w,i) => n + w*values[i], 0)
      return keys.map((k,i) => bar(`Key ${k} · value ${values[i]}`,num(weights[i]*100,1)+'%',weights[i])).join('') +
        metric(num(value,2),'weighted output') +
        `<p>Scores come from query × key. Softmax exponentiates them and divides each by their sum. The resulting weights blend the values. At zero each gets a third.</p>`
    },
    takeaway: 'A real head uses vectors and scales the dot products by the square root of the key dimension. Different heads can learn different relationships. No head has a guaranteed human-readable job.',
    refs: link('https://arxiv.org/abs/1706.03762', 'Vaswani et al. · Attention Is All You Need'),
  },
  {
    id: 'cache', label: 'KV cache', title: 'Keep old keys and values',
    intro: 'At each generation step the prefix grows by one token. Reusing earlier keys and values avoids rebuilding them. The new query still needs to read relevant history.',
    source: 'Projection arithmetic · Illustrative single sequence',
    controls: slider('length','Sequence length',1,64,16) +
      select('window','Cache capacity',[2048,4096,8192,16384,32768].map(n => num(n)+' tokens')),
    render({ length, window }) {
      const all = length*(length+1)/2
      const capacity = 2048 * 2**window
      const perToken = variants[0].kvBytes
      return bar('Recompute every prefix',num(all)+' pairs',1) + bar('Append once per position',num(length)+' pairs',length/all) +
        metric(size(capacity * perToken),'estimated KV budget at selected capacity') +
        `<p>The first two rows count key/value projections per layer over ${length} steps. The separate memory estimate uses ${esc(variants[0].title)} at ${num(perToken)} bytes per token from the planner. It excludes weights, recurrent state and scratch space.</p>`
    },
    takeaway: 'With unchanged inputs and precision, caching should preserve the calculation up to numerical differences. It saves work. It cannot recover text that has fallen outside the context window. Grouped-query attention shares KV heads among groups of queries.',
    refs: catalog + ' · ' + link('https://huggingface.co/docs/transformers/en/cache_explanation','How caching works') + ' · ' +
      link('https://arxiv.org/abs/2305.13245', 'Grouped-query attention'),
  },
  {
    id: 'quant', label: 'Quantization', title: 'One model, different bytes',
    intro: 'Learned weights need space. Quantization stores many of them with fewer bits, usually with scales for blocks of values. Rounding can alter the answer.',
    source: 'Catalog file sizes · Same model family',
    controls: select('variant','Weight format', variants.map(v=>v.quant)),
    render({ variant }) {
      const current = variants[variant], largest = Math.max(...variants.map(m=>m.bytes))
      return metric(size(current.bytes), current.title + ' · ' + current.quant) +
        variants.map((v,i)=>bar((i === variant?'Selected · ':'') + v.quant,size(v.bytes),v.bytes/largest)).join('') +
        `<p>${esc(current.repo)} · ${num(current.bytes)} bytes. The SHA-256 fingerprint starts with <code>${esc(current.sha256.slice(0,12))}</code>.</p>
        <p>For Q4_K_M, K names a block quantization family and M means Medium. The recipe can mix precisions across tensors. Four bits per parameter alone will not predict the actual file size.</p>`
    },
    takeaway: 'Keep weight format separate from cache format. A Q4 file can use a higher-precision KV cache. Test each file on the same task before estimating what quality it gives up.',
    refs: catalog + ' · <a href="#concepts/trials">Compare 9B answers</a> · <a href="#concepts/repairs">Compare 9B repairs</a> · ' + link(llamaDocs('quantize'),'llama.cpp quantization'),
  },
  {
    id: 'experts', label: 'Experts', title: 'Active weights and stored weights',
    intro: 'In a mixture-of-experts layer, a router scores small networks called experts and selects some for each token. The next token can activate a different set.',
    source: 'Toy router · Six experts of equal size',
    controls: select('word','Current token',['Fix',' the',' cache']) + slider('top','Experts per token',1,6,2),
    render({ word, top }) {
      const order = [[2,4,1,5,0,3],[0,2,3,4,1,5],[5,3,0,2,1,4]][word].slice(0,top)
      return `<div class="strip" aria-hidden="true">${repeat(6,i=>`<span class="${order.includes(i)?'on':''}"></span>`)}</div>` +
        metric(`${top} of 6`, 'experts active · all six stored') +
        `<p>This illustration uses a fixed routing order per token. Selected experts in order are ${order.map(i=>i+1).join(', ')}. A real router learns scores from the hidden state, including context.</p>
        <p>The catalog’s ${esc(book.moe.title)} file set occupies ${size(book.moe.bytes)}. Its active parameter count does not shrink the files you download.</p>`
    },
    takeaway: 'A runtime can keep some expert weights in system memory. The cost depends on which experts run, where their data sits and how much memory traffic each step creates.',
    refs: catalog + ' · ' + link('https://arxiv.org/abs/1701.06538', 'Shazeer et al. · Sparsely gated experts'),
  },
  {
    id: 'offload', label: 'Offloading', title: 'How much work should move to the GPU?',
    intro: 'Drag from CPU only to full GPU placement. This file has 32 blocks and an output layer. Try 14 layers, then 16. Only one of those settings was tested.',
    source: modelName + ' · '+date(example.at),
    controls: splitPlot(example.points) + slider('layers','Layers on GPU',0,example.points.length-1,example.points.length-1),
    render: ({layers}) => splitExample(layers),
    takeaway: `The first step moves only the output. The cache moves with its layers. Memory uses tensor sizes checked ${date(example.layoutDate)} and a cache layout checked ${date(example.cacheDate)}. Speed comes from earlier Windows trials. Between compatible GPU trials, Gauge estimates the time per token.`,
    refs: '<a href="#machine/0">How the liquid moves</a> · '+link(example.file,'Recorded splits')+' · '+link('docs/research/cache-loads.json','Loader readings')+'<br>'+setupNote,
  },
  {
    id: 'replay', label: 'Replay', title: 'When did the first token arrive?',
    intro: `This recording measured speed only. At ${num(replayRate,1)} tokens/s, 500 tokens would take about ${Math.round(500/replayRate)} seconds after startup. No answers were checked. Move the playhead to see the last sensor reading at that instant.`,
    source: modelName + ' · '+date(example.trace.startedAt),
    controls: replayControls(example.trace),
    render: ({clock}) => replayExample(clock),
    takeaway: `The loader reported ${num(example.trace.deviceMib,2)} MiB of device buffers and ${num(example.trace.hostMib,2)} MiB on the host. GPU memory also includes the cache, workspace and other apps. Loader events cannot measure disk or PCIe bandwidth.`,
    refs: '<a href="#test/0">Trace today’s chat test</a> · '+link(example.file,'Speed-only recording')+' · '+link('docs/research/trace.md','Recording format')+'<br>'+setupNote+' · '+esc(example.build),
  },
  {
    id: 'xray', label: 'X-ray', title: 'What changes in a forward pass?',
    intro: `Compare four operations from a separate, untimed run. Reading six tokens and processing one more each took ${num(graph.prefill.count)} graph operations. The output arrays, called tensors, changed shape.`,
    source: modelName + ' · '+date(graph.archivedAt),
    controls: select('operation','Operation',graph.examples.map(n=>n.op)),
    render: ({operation}) => graphExample(operation),
    takeaway: 'Multiply the four dimensions for the element count. A buffer label tells you where the output lives. The recording cannot tell you which processor ran a kernel, how long it took or how many new bytes it allocated.',
    refs: '<a href="#xray/0">How the worker records a graph</a> · '+link(graph.file,'Graph excerpt')+'<br>'+esc(graph.setup.gpu)+' · '+esc(graph.setup.build),
  },
  {
    id: 'timing', label: 'Prefill & decode', title: `Why ${num(timing.pairs[0].read.mean)} tokens/s can feel slow`,
    intro: 'Prefill processes the prompt, often many positions at once. Decode writes new tokens one after another. A fast prefill figure tells you little about the wait for a long answer.',
    source: 'Measured rates · Estimated reply time',
    controls: select('depth','Earlier tokens',timing.pairs.map(r=>num(r.depth))) +
      slider('prompt','New prompt tokens',128,4096,512,128) + slider('reply','Answer tokens',20,1000,500,20),
    render({ depth, prompt, reply }) {
      const { read, write } = timing.pairs[depth]
      const a = prompt / read.mean, b = reply / write.mean
      const rate = r => num(r.mean,1) + ' ± ' + num(r.spread,2) + ' tokens/s'
      return metric(num(a+b,2)+' seconds','estimated without loading or client overhead') +
        bar('Read · '+rate(read),num(a,2)+' s',a/(a+b)) +
        bar('Write · '+rate(write),num(b,2)+' s',b/(a+b)) +
        `<p>The mean and the ± standard deviation come from ${read.samples.length} trials. Reading samples were ${read.samples.map(x=>num(x,2)).join(', ')} tokens/s. The spread describes variation between runs.</p>
        <p>Measured separately on ${esc(timing.device)} with llama-bench b${timing.build}, ${esc(variants[0].title)} ${esc(variants[0].quant)} and ${esc(timing.cache)} cache. The original prompt had ${read.tokens} tokens and the output ${write.tokens}.</p>`
    },
    takeaway: 'Divide each length by its own rate and add the seconds. This assumes constant rates and separate phases. Time to the first visible answer also depends on loading, queuing and the client. This microbenchmark does not measure that latency.',
    refs: link(timing.file,'Saved speed study') + ' · ' + date(timing.pairs[0].read.at) + ' UTC · ' + link(llamaDocs('llama-bench'),'llama-bench methodology'),
  },
  ...evidenceLessons(),
  {
    id: 'harnesses', label: 'Earlier patches', title: 'Why copying the outer array can still fail',
    intro: 'Inspect a timeline repair from the earlier two-model study. Both harnesses had to merge ranges without changing the input. Open the patch below the counts.',
    source: 'Older study · '+date(study.outcomes[0].at)+' UTC · RTX 3060',
    controls: select('model','Model',study.models.map(m=>m.title)) + select('client','Harness',study.clients.map(c=>c.title)),
    render({ model, client }) {
      const m = study.models[model], c = study.clients[client]
      const runs = study.outcomes.filter(a=>a.model === m.id && a.client === c.id)
      const solved = runs.filter(a=>a.passed).length
      const stops = runs.filter(a=>a.status === 'budget').length
      const ungraded = runs.filter(a=>a.status === 'complete' && a.public.every(v => v === null)).length
      const publicOnly = runs.filter(a=>a.status === 'complete' && a.public.every(Boolean)).length
      const example = runs.find(a=>a.status === 'complete' && a.public.every(Boolean) && a.misses.length)
      return metric(`${solved} / ${runs.length}`,'fully solved attempts') +
        bar('All visible tests passed',`${publicOnly} / ${runs.length}`,publicOnly/runs.length) +
        bar('Visible and hidden tests passed',`${solved} / ${runs.length}`,solved/runs.length) +
        `<p>${esc(c.title)} ${esc(c.version)} · ${esc(c.mode)}. ${esc(m.variant)}. The client had up to ${num(study.policy.tokens)} output tokens, ${study.policy.calls} calls and ${study.policy.seconds} seconds per attempt.</p>
        ${example ? `<p><strong>${esc(example.task)}, round ${example.round}.</strong> The visible checks passed. A hidden case failed — “${esc(example.misses[0])}”.</p>` : ''}
        <p>${stops ? stops + ' attempts exhausted the budget. ' : ''}${ungraded ? ungraded + ' finished without a grade. ' : ''}${stops || ungraded ? 'Both conditions count as unsolved.' : 'Every attempt finished within budget and received a grade.'}</p>
        ${patchEvidence(runs.find(a=>a.example))}`
    },
    takeaway: 'Keep these attempts separate. The later Windows study added a model, changed placement requests and capped server memory. These changes prevent attributing the difference to one cause.',
    refs: '<a href="#concepts/repairs">Compare the later studies</a> · ' + link(study.file,'Earlier coding study') + ' · ' + link('coding/tasks/README.md','Held-out grading method'),
  },
]

function patchEvidence(run) {
  const {sort,push} = run.example
  const cause = sort.includes('ranges.sort(')
    ? 'This sorts the original array in place. A frozen input exposes the mutation.'
    : push.includes('push(range)')
      ? 'The outer array is copied. Pushing the original pair still aliases the input, so changing the merged end can mutate a source pair.'
      : 'This sorts a fresh array and pushes a fresh pair. The selected patch passed every check in this task.'
  return `<details><summary>Read the timeline patch · Round 1</summary>
    <p>The task requires an unchanged input. Compare these two lines from different parts of the edit.</p>
    <pre>${esc(sort)}\n\n${esc(push)}</pre><p>${cause}</p></details>`
}

function lesson(index) {
  const page = lessons[index]
  const next = lessons[index+1]
  let experiment = page.studies?.[0] ?? page
  content.innerHTML = title('How models run', 'Try one change and watch what it costs in memory, time or accuracy.') + `
    <div class="split">
      ${sidebar('concepts',lessons,index)}
      <article class="lesson" id="reading" tabindex="-1" aria-labelledby="detail" data-lesson="${page.id}">
        <div class="kicker">Concept ${step(index)} · ${esc(page.label)}</div>
        <h2 id="detail">${esc(page.title)}</h2><p>${esc(page.intro)}</p>
        <div class="experiment">
          <span class="label">${esc(experiment.source)}</span>
          ${page.studies ? select('study','Study',page.studies.map(s => s.label)) + '<div class="choices">'+experiment.controls+'</div>' : page.controls}
          <div id="result" aria-live="polite" aria-atomic="true"></div>
        </div>
        <p class="note">${esc(page.takeaway)}</p>
        <div class="ref">${experiment.refs}</div>
        <div class="pager">
          <a class="btn ghost" href="#concepts">All concepts</a>
          <a class="btn primary" href="${next ? '#concepts/'+next.id : '#review'}">${next ? next.label : 'First edits'}${svg('next')}</a>
        </div>
      </article>
    </div>`
  const panel = content.querySelector('.experiment')
  // Replace the dependent choices before reading them. The study picker
  // keeps focus, and no model or client carries over from the previous run.
  const picker = panel.querySelector('#study')
  picker?.addEventListener('input', () => {
    experiment = page.studies[picker.selectedIndex]
    panel.querySelector('.label').textContent = experiment.source
    panel.querySelector('.choices').innerHTML = experiment.controls
    content.querySelector('.ref').innerHTML = experiment.refs
  })
  function update() {
    const params = {}
    for (const control of panel.querySelectorAll('input,select')) {
      params[control.id] = control.type === 'text' ? control.value : Number(control.value)
      if (control.type === 'range') {
        document.getElementById(control.id+'-label').textContent = Number(control.value).toLocaleString('en-US')
        if (panel.querySelector('.plot')) {
          panel.style.setProperty('--position', 100*control.valueAsNumber/Number(control.max)+'%')
        }
      }
    }
    panel.querySelector('#result').innerHTML = experiment.render(params)
  }
  panel.addEventListener('input',update)
  const plot = panel.querySelector('.curve,.timeline')
  if (plot) {
    const range = panel.querySelector('input[type=range]')
    const seek = event => {
      const box = plot.getBoundingClientRect()
      range.valueAsNumber = (event.clientX-box.left)*Number(range.max)/box.width
      update()
    }
    plot.addEventListener('pointerdown',event => {
      if (event.button !== 0) return
      plot.setPointerCapture(event.pointerId)
      range.focus({preventScroll:true})
      seek(event)
    })
    plot.addEventListener('pointermove',event => {
      if (plot.hasPointerCapture(event.pointerId)) seek(event)
    })
  }
  for (const stop of panel.querySelectorAll('button[data-ms]')) {
    stop.addEventListener('click', () => {
      panel.querySelector('#clock').value = stop.dataset.ms
      update()
    })
  }
  update()
}
