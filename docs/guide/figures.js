// The archive has already been filtered by the Rust planner. Keep CPU-only
// and GPU rates separate. This is the time-per-token rule in split.ts.
function rateAt(points, n) {
  if (points[n].rate) return {speed:points[n].rate, measured:true, basis:[n]}
  const lower = points.findLastIndex((p,i) => i > 0 && i < n && p.rate)
  const upper = points.findIndex((p,i) => i > n && p.rate)
  if (!n || lower < 0 || upper < 0 || points[lower].build !== points[upper].build) return
  const weight = (n-lower)/(upper-lower)
  const seconds = (1-weight)/points[lower].rate + weight/points[upper].rate
  return {speed:1/seconds, measured:false, basis:[lower,upper]}
}

function splitPlot(points) {
  const rates = points.map((_,i) => rateAt(points,i))
  const top = Math.max(...rates.map(r => r?.speed ?? 0))
  const marks = rates.map((r,i) => r ? `<i class="${r.measured ? 'measured' : 'estimate'}"
    title="${i} on GPU · ${num(r.speed,2)} tokens/s · ${r.measured ? 'Measured' : 'Estimated'}"
    style="left:${100*i/(points.length-1)}%;bottom:${100*r.speed/top}%"></i>` : '').join('')
  return `<div class="plot" aria-hidden="true">
      <div class="scale"><span>Writing speed</span><span>0 – ${num(top,1)} tokens/s</span></div>
      <div class="curve">${marks}<b></b></div>
      <div class="scale"><span>● Measured</span><span>○ Estimated</span></div>
    </div>`
}

function splitExample(n) {
  const {points, context, gpuFree, ramFree, loads} = book.example
  const {gpuNeeded, ramNeeded, reserveGpu, reserveRam, contextMemory:c} = points[n]
  const rate = rateAt(points,n)
  const model = book.variants[0]
  const placed = points[n].placed
  const measured = rate?.measured
  const bounds = rate?.basis.map(i=>`${i} ${i === 1 ? 'layer' : 'layers'} (${num(points[i].rate,2)} tokens/s)`).join(' and ')
  const basis = !rate ? 'There is no matching test on both sides.'
    : measured ? `Measured · ${new Date(points[n].at).toISOString().slice(11,19)} UTC · ${points[n].build}`
    : `Estimated from the time per token at ${bounds}.`
  const seconds = rate ? `About ${Math.round(500/rate.speed)} seconds for 500 tokens after startup.` : ''
  const bytes = n
    ? `The GPU gets ${size(placed)} of weights and 768 MiB of working space. The host keeps ${size(model.bytes-placed)} of model data and 384 MiB of working space.`
    : `The CPU gets ${size(model.bytes)} of weights and 512 MiB of working space.`
  const load = loads.find(row=>row.context===context && row.layers===n)
  const kv = n ? `${num(c.deviceKv/2**20)} MiB on the GPU and ${num(c.hostKv/2**20)} MiB in RAM` : `${num(c.hostKv/2**20)} MiB in RAM`
  const source = load ? `A separate Ubuntu load on ${date(load.at)} matched the cache and state sizes the loader reported. An absent row can’t verify a zero. Each side is rounded independently.` : 'Try 1, 2, 16 or 33 to compare with a separate loader check.'
  return metric(rate ? num(rate.speed,2)+' tokens/s' : 'Speed unknown', basis) +
    `<p>${seconds}</p>` +
    `<div class="scale"><span>Memory estimate</span><span>Needed / available</span></div>` +
    bar('GPU',size(gpuNeeded)+' / '+size(gpuFree-reserveGpu),gpuNeeded/(gpuFree-reserveGpu)) +
    bar('System',size(ramNeeded)+' / '+size(ramFree-reserveRam),ramNeeded/(ramFree-reserveRam)) +
    `<p>Estimated KV cache · ${kv}. Recurrent state adds ${num(c.deviceState/2**20,2)} MiB on the GPU and ${num(c.hostState/2**20,2)} MiB in RAM. ${source}</p>
      <p>${bytes} Available space excludes the reserve for other apps.</p>`
}

function replayControls(trace) {
  const {promptMs, doneMs, tokenMs, load, samples} = trace
  const mark = (ms,kind) => `<i class="${kind}" style="left:${100*ms/doneMs}%"></i>`
  const stops = [[0,'Start'],[promptMs,'Prompt'],[tokenMs[0],'First token'],[doneMs,'End']]
  return `<div class="plot" aria-hidden="true">
      <div class="scale"><span>Loading</span><span>Recording · ${num(doneMs/1000,3)} s total</span></div>
      <div class="timeline">
        ${load.map(p=>mark(p.ms,'load')).join('')}
        ${tokenMs.map(ms=>mark(ms,'arrival')).join('')}
        ${samples.map(p=>mark(p.ms,'sample')).join('')}
        <b></b>
      </div>
      <div class="scale"><span>● Sensor sample</span><span>${tokenMs.length} tokens</span></div>
    </div>
    ${slider('clock','Elapsed milliseconds',0,doneMs,promptMs)}
    <div class="stops" role="group" aria-label="Jump to an event">${stops.map(([ms,label]) =>
      `<button type="button" data-ms="${ms}">${label}</button>`).join('')}</div>`
}

function replayExample(ms) {
  const t = book.example.trace
  const s = t.samples.findLast(x=>x.ms<=ms)
  const loading = t.load.findLast(x=>x.ms<=ms)
  const count = t.tokenMs.filter(x=>x<=ms).length
  const phase = ms===t.doneMs ? 'Complete' : ms<t.promptMs ? 'Loading' : count ? 'Writing' : 'Reading'
  const sample = (n,format) => n == null ? 'Unavailable' : format(n)
  const total = book.example.points.length-1
  const values = [
    ['Reported load',loading ? Math.floor(loading.fraction*100)+'%' : 'No report yet'],
    ['Layers confirmed',ms<t.reportedAt ? 'No report yet' : total+' / '+total+' on GPU'],
    ['Tokens received',count+' / '+t.tokenMs.length],
    ['GPU memory used',sample(s.vramUsed,size)],
    ['GPU temperature',sample(s.temperature,n=>num(n)+' °C')],
    ['GPU activity',sample(s.utilization,n=>num(n)+'%')],
  ]
  return metric(phase, `Latest sensor sample at ${num(s.ms)} ms`) +
    `<dl class="readings">${values.map(([name,value]) => `<div><dt>${name}</dt><dd>${value}</dd></div>`).join('')}</dl>
      <p>The client sent ${t.prompt} input tokens at ${num(t.promptMs)} ms. The first output arrived at ${num(t.tokenMs[0])} ms. “Reading” includes the wait for that response.</p>`
}

const operationNotes = {
  GET_ROWS: 'Each input token selects an embedding row. The prompt selects six rows. The continuation selects one.',
  GATED_DELTA_NET: 'This operation updates recurrent state. Its shape includes more than the token positions, so the row count does not shrink by a factor of six.',
  FLASH_ATTN_EXT: 'The attention output changes in its third dimension. The model processed six prompt positions, then one new position.',
  MUL_MAT: 'The worker requested next-token scores for the last position of each batch. Both passes end with one set of scores, even though the inputs had different lengths.'
}

function graphExample(i) {
  const g = book.graph, node = g.examples[i]
  const elements = values => values.reduce((a,b)=>a*b,1)
  const maximum = Math.max(elements(node.prefill), elements(node.decode))
  const shape = (key,label) => {
    const values = node[key]
    const n = elements(values)
    return `<div class="shape"><strong>${label}</strong> <code>${values.map(x=>num(x)).join(' × ')}</code></div>` +
      bar('Output elements',num(n),n/maximum)
  }
  const stage = { embedding:'Embedding', recurrent:'Recurrent update', attention:'Attention', output:'Output scores' }
  return metric(stage[node.stage], `${node.op} · ${num(node.index+1)} of ${num(g.prefill.count)} · Buffer on ${node.device}`) +
    shape('prefill','Read prompt') + shape('decode','Next token') +
    `<p>${esc(operationNotes[node.op])}</p>`
}
