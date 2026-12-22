import { playback } from './playback.mjs'
import { home, preferences } from './home.mjs'
import { observeMachine } from './monitor.mjs'
import { comparisonView, readComparison } from './comparison-view.mjs'
import { benchmarks, examples } from './workspace.mjs'
import reference from './reference.mjs'
import { machineControl } from './machine.mjs'
import { coding } from './coding.mjs'
import { mountDiscovery } from './discovery.mjs'
import { catalog } from './catalog.mjs'
import { repository } from './library.mjs'
import { replay } from './replay.mjs'
import example from './sample.mjs'
import { teach } from './guide.mjs'
import { icons } from './icons.mjs'
import { shortlist } from './fit.mjs'
import { searchHub } from './planner.mjs'
import {
  num,
  depth,
  get,
  retained,
  scoreTip,
  validate,
  stages,
  duration,
  durationSeconds,
} from './data.mjs'
import { board } from './hardware.mjs'
import { colors, draw } from './plot.mjs'

let trial = example
const $ = (id) => document.getElementById(id)
const snapshot = $('snapshot')
const launch =
  '<a class="btn primary" href="http://127.0.0.1:4317/" target="_blank" rel="noreferrer">Open live app ↗</a>'
const esc = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const icon = (name) =>
  `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`
const tip = (label, text) =>
  `<button class="info" aria-label="${esc(label)}" data-tip="${esc(text)}">${icon('info')}</button>`
const btn = (action, label, image, cls = '') =>
  `<button class="${cls}" data-do="${action}">${image ? icon(image) : ''}${label}</button>`
const opt = (v, name, selected = false) =>
  `<option value="${esc(v)}" ${selected ? 'selected' : ''}>${esc(name)}</option>`
const field = (name, id, options) => `<label>${name}<select id="${id}">${options}</select></label>`
const title = (name, sub, actions = '') =>
  `<div class="between heading"><div><h1>${name}</h1><p>${sub}</p></div><div class="row">${actions}</div></div>`
const statusDot = (on) => `<span class="dot ${on ? 'on' : ''}"></span>`
const chatLink = `<a class="btn" href="http://127.0.0.1:8080/" target="_blank" rel="noreferrer">Open chat ${icon('arrow-up-right')}</a>`
let livePage,
  syncing = false
const primary = ['home', 'discover', 'models', 'benchmarks', 'history']
const tabs = {
  compare: ['activity', 'Compare runs'],
  discover: ['globe', 'Discover'],
  home: ['cpu', 'Home'],
  benchmarks: ['activity', 'Benchmarks'],
  examples: ['layers', 'Examples'],
  overview: ['layout-dashboard', 'Overview'],
  coding: ['activity', 'Coding'],
  history: ['history', 'Results'],
  lab: ['activity', 'Cache lab'],
  models: ['boxes', 'Models'],
  research: ['globe', 'Web tools'],
  guide: ['book-open', 'Field guide'],
}
const pre =
  'Prefill measures processing 512 additional input tokens, in tokens per second. It affects how long a model spends reading your prompt.'
const dec =
  'Decode measures generation of 128 tokens one at a time, in tokens per second. It determines how fast text streams after the first token.'
const prior =
  'Tokens already present before each timed test. 16K means 16,384 tokens. The benchmark allocates its own context, independent of chat.'
const spread =
  'Sample standard deviation across repeated trials. A smaller number means the measured speeds were closer together.'
let history = [],
  current,
  other,
  state,
  gen = 128,
  rates = false,
  tab,
  observer,
  toastTimer,
  working = false
const label = (run) => esc(run.rows[0].model_filename.replace(/(-00001-of-\d+)?\.gguf$/i, ''))
const stamp = (run) =>
  new Date(run.rows[0].test_time).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
const toast = (message) => {
  $('toast').textContent = message
  $('toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => ($('toast').hidden = true), 5200)
}
async function api(path, payload, signal) {
  const config = payload
    ? {
        method: 'POST',
        headers: {
          'X-Gauge': document.querySelector('meta[name=session]').content,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      }
    : {}
  const response = await fetch('/api/' + path, { ...config, signal })
  const data = await response.json()
  if (!response.ok) throw Error(data.error)
  return data
}
function showTip(node) {
  const t = $('tip'),
    rect = node.getBoundingClientRect()
  t.textContent = node.dataset.tip
  t.hidden = false
  t.style.left =
    Math.max(
      8,
      Math.min(innerWidth - t.offsetWidth - 8, rect.left + rect.width / 2 - t.offsetWidth / 2),
    ) + 'px'
  t.style.top =
    (rect.top > t.offsetHeight + 12 ? rect.top - t.offsetHeight - 8 : rect.bottom + 8) + 'px'
}
for (const event of ['pointerover', 'focusin'])
  document.addEventListener(event, (e) => {
    const node = e.target.closest('[data-tip]')
    if (node) showTip(node)
  })
for (const event of ['pointerout', 'focusout', 'scroll'])
  document.addEventListener(event, () => ($('tip').hidden = true), true)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('tip').hidden = true
})
function dialog(name, content) {
  $('modal').innerHTML =
    `<div class="between"><h2>${name}</h2><button class="plain" aria-label="Close" data-do="close">${icon('x')}</button></div><div class="stack">${content}</div>`
  $('modal').showModal()
}

function rig() {
  const m = current.meta,
    before = m.gpu[0]?.split(',') ?? []
  const gpu = snapshot
    ? { name: current.rows[0].gpu_info, usedMiB: +before[1], totalMiB: +before[2] }
    : state?.gpu
  const ram = snapshot ? { totalGiB: m.totalKiB / 1048576, freeGiB: m.freeKiB / 1048576 } : state?.ram
  function meter(name, used, total) {
    if (!Number.isFinite(used) || !(total > 0)) return ''
    return `<div><div class="between"><span>${name}</span><b>${num(used)} <span class="muted">/ ${num(total)} GiB</span></b></div>
      <div class="meter" role="meter" aria-label="${name}" aria-valuenow="${Math.round((100 * used) / total)}"><div style="width:${(100 * used) / total}%"></div></div></div>`
  }
  return `<div class="between"><h2>${snapshot ? 'Test machine' : 'Your machine'}</h2><small class="live">${snapshot ? 'Before test' : state ? statusDot(true) + ' Live' : 'Offline'}</small></div>
    <div class="hardware">${board()}</div>
    <div class="identity">${esc(gpu?.name || 'GPU unavailable')}</div>
    ${gpu ? meter('VRAM used', gpu.usedMiB / 1024, gpu.totalMiB / 1024) : ''}
    ${ram ? meter('RAM used', ram.totalGiB - ram.freeGiB, ram.totalGiB) : ''}
    <div class="apps">${snapshot ? esc(m.os) : state?.apps.length ? 'Open now · ' + state.apps.map(esc).join(', ') : 'No tracked apps detected'}</div>`
}
function sidebar() {
  const on = state.chat === 'running'
  const canStart = state.chat === 'stopped' && state.capabilities?.chat
  const control =
    state.task.state === 'running'
      ? btn('cancel', 'Cancel test', 'square')
      : working || state.busy
        ? 'Working…'
        : on
          ? chatLink +
            `<button aria-label="Stop Qwen" data-do="stop" data-tip="Stop Qwen and release its GPU memory.">${icon('power')}</button>`
          : canStart
            ? btn('start', 'Local chat', 'message-square')
            : state.chat === 'stopped'
              ? ''
              : esc(state.chat)
  const markup = state.preview
    ? '<span class="badge">Preview</span>'
    : `<div class="row">${control}</div>`
  if ($('server').dataset.last !== markup) {
    $('server').innerHTML = markup
    $('server').dataset.last = markup
  }
  $('live').innerHTML =
    `${statusDot(true)} ${state.task.state === 'running' ? esc(state.progress.message) : 'Gauge server connected'}`
  if ($('rig')) $('rig').innerHTML = rig()
}
async function sync() {
  if (syncing) return
  syncing = true
  try {
    await readState()
  } finally {
    syncing = false
  }
}
let lastTask
async function readState() {
  const before = state?.task.state ?? lastTask
  try {
    state = await api('state')
    observeMachine(state)
  } catch {
    state = undefined
    $('server').dataset.last = ''
    $('server').textContent = 'Disconnected'
    livePage?.(null)
    $('live').textContent = 'Disconnected · restart node server/app.mjs'
    if ($('rig')) $('rig').textContent = 'Live readings unavailable'
    return
  }
  sidebar()
  lastTask = state.task.state
  livePage?.(state)
  if (before === 'running' && state.task.state !== 'running') {
    if (state.task.state === 'done' || state.task.saved?.length) {
      const fresh = await api('history')
      history = [...fresh.map(validate), ...history.filter((r) => r.imported)]
      current = history[0]
      other = null
      if (tab === 'benchmarks' && state.task.saved?.length > 1) go('compare/' + state.task.id)
      else if (tab === 'benchmarks') go('overview')
      else if (tab === 'history' || tab === 'home') route()
      toast(
        state.task.message
          ? state.task.message + ' Completed trials are in Results.'
          : 'Benchmark complete · saved to Results',
      )
    } else toast(state.task.message)
  }
}

function overview() {
  const r = current,
    ds = stages(r),
    f = r.rows[0]
  const controls =
    btn('compare', 'Compare', 'git-compare-arrows') +
    (snapshot || !state?.capabilities?.benchmark ? '' : btn('new', 'New benchmark', 'plus', 'primary'))
  const filename = f.model_filename.replace(/\.gguf$/i, '').replace(/-00001-of-\d+$/, '')
  const main = filename.replace(/-(I?Q\d.*|MXFP4)$/i, '')
  const quant = filename.slice(main.length + 1)
  const shell = `<div class="between heading"><div>
    <div class="eyebrow">${icon('activity')} Benchmark report</div>
    <div class="title"><h1>${esc(main)}</h1>${quant ? '<span class="badge">' + esc(quant) + '</span>' : ''}</div>
    <p>${esc(r.meta.profile)} · ${esc(r.meta.suite)} run <span class="sep">/</span> ${esc(stamp(r))} <span class="sep">/</span> llama.cpp b${esc(f.build_number)}</p></div><div class="row">${controls}</div></div>`
  $('page').innerHTML =
    shell +
    `<div class="grid">
  <section class="chartpanel panel">
    <div class="between wrap">
      <h2>Speed by context ${tip('Prior context', prior + ' Select a point for the individual trials.')}</h2>
      <div class="segment"><button data-do="decode" aria-pressed="${!!gen}">Writing · Decode</button><button data-do="prefill" aria-pressed="${!gen}">Reading · Prefill</button></div>
    </div>
    <div id="headline"></div><div id="legend" class="legend"></div><div id="plot" class="chart"></div><div class="axis">Tokens already in context</div>
    <div id="delta"></div>
  </section><section id="rig" class="panel rig">${rig()}</section></div>
  <div id="captured"></div><section class="panel results">
    <div class="between wrap"><h2>Measurements ${tip('Trials', spread + ' Click a time or speed to see how it was measured.')}</h2>
      <div class="row">${btn('settings', 'Run details', 'sliders-horizontal', 'plain')}${btn('export', 'Export JSON', 'download', 'plain')}</div></div>
    <div class="between wrap tools"><p id="table-note"></p><div class="segment"><button data-do="times" aria-pressed="${!rates}">Time</button><button data-do="rates" aria-pressed="${rates}">Tokens/s</button></div></div>
    <div class="tablewrap" id="numbers"></div>
  </section>
  <a href="#guide" class="readmore">${icon('book-open')} How to read these results ${icon('arrow-right')}</a>`
  playback($('captured'), r.meta.telemetry)
  showTable()
  observer = new ResizeObserver(redraw)
  observer.observe($('plot'))
  redraw()
}

function showTable() {
  $('table-note').textContent = rates
    ? 'Average speed ± sample standard deviation. Higher speed is better.'
    : 'Average time per test. Shorter is faster. Select a value for the math.'
  function cell(p, i) {
    const name = p.n_gen ? 'Decode' : 'Prefill'
    const content = rates ? `${num(p.avg_ts)} <small>± ${num(p.stddev_ts, 2)}</small>` : duration(p)
    const message = `${name} · ${p.n_gen || p.n_prompt} tokens\n${duration(p)} on average at ${num(p.avg_ts)} tokens/s.\nClick for individual trials.`
    return `<td><button data-do="inspect:${i}:${p.n_depth}:${p.n_gen}" class="cell" data-tip="${message}">${content}</button></td>`
  }
  const runs = [current, other].filter(Boolean)
  const rows = [...new Set(runs.flatMap(stages))]
    .sort((a, b) => a - b)
    .flatMap((d) =>
      runs.map((r, i) => {
        const read = get(r, d, 0),
          write = get(r, d)
        if (!write) return ''
        const samples = (p) => p.samples_ts.map((v) => num(v, 2)).join('  /  ')
        const rate = retained(r, d)
        return `<tr><td><button class="plain expander" aria-expanded="false" data-do="expand">${icon('chevron-right')}${other ? (i ? 'B · ' : 'A · ') : ''}${d ? num(d, 0) : 'Empty'}</button></td>
      ${cell(read, i)}${cell(write, i)}
      <td><button class="cell" data-tip="${scoreTip(r, d)}" data-do="inspect:${i}:${d}:128">${num(rate)}% <i class="mini"><i style="width:${Math.min(rate, 100)}%"></i></i></button></td>
      <td>${write.samples_ts.length}</td></tr>
      <tr hidden><td class="expand" colspan="5">Read · ${samples(read)} tokens/s<br>Write · ${samples(write)} tokens/s</td></tr>`
      }),
    )
    .join('')
  $('numbers').innerHTML =
    `<table><thead><tr><th>Prior tokens${tip('Prior tokens', prior)}</th><th>Read 512 tokens${tip('Reading', pre)}</th><th>Write 128 tokens${tip('Writing', dec)}</th><th>Writing speed kept${tip('Speed kept', scoreTip(current, stages(current).at(-1)))}</th><th>Trials${tip('Spread', spread)}</th></tr></thead><tbody>${rows}</tbody></table>`
}

function inspect(run, d, g) {
  const row = get(run, d, g),
    n = row.n_gen || row.n_prompt,
    count = row.samples_ts.length
  const name = g ? 'Writing' : 'Reading'
  const spreadRate = (100 * row.stddev_ts) / row.avg_ts
  const samples = row.samples_ts
    .map(
      (v, i) =>
        `<tr><td>${i + 1}</td><td>${num(v, 2)} tokens/s</td><td>${num((1000 * n) / v, 1)} ms</td></tr>`,
    )
    .join('')
  dialog(
    name + ' ' + n + ' tokens',
    `<p>${d ? num(d, 0) + ' prior tokens' : 'Starting with empty context'} · ${g ? 'Decode' : 'Prefill'}</p>
    <div class="formula">${num(row.avg_ts)} <span>± ${num(row.stddev_ts, 2)}</span> <small>tokens/s</small></div>
    <p>Across ${count} trials the model ${g ? 'wrote' : 'read'} ${n} tokens in ${duration(row)} on average. The rate tells you how much it could process in one second at that pace.</p>
    <table><thead><tr><th>Trial</th><th>Speed</th><th>Time</th></tr></thead><tbody>${samples}</tbody></table>
    <p><b>${num(row.avg_ts)}</b> is the average of the trial speeds. <b>± ${num(row.stddev_ts, 2)}</b> is the sample standard deviation, about ${num(spreadRate, 2)}% of the average. It describes variation between runs, not a guaranteed range.</p>
    <p>${scoreTip(run, d, g)}</p>
    <a href="#guide" class="link" data-do="guide">Explore the full explanation ${icon('arrow-right')}</a>`,
  )
}
function redraw() {
  if (!$('plot')) return
  const runs = [current, other].filter(Boolean)
  const d = stages(current).at(-1),
    first = get(current, 0, gen),
    last = get(current, d, gen)
  const labelText = gen ? 'write 128' : 'read 512'
  $('headline').innerHTML =
    `<div><strong>${num(first.avg_ts)}</strong> <span>tokens/s</span> ${tip('Starting speed', gen ? dec : pre)}</div>
    <p>${duration(first)} to ${labelText} tokens with empty context${d ? ' · ' + duration(last) + ' at ' + depth(d) : ''}</p>`
  $('legend').innerHTML = other
    ? runs
        .map(
          (r, i) =>
            `<span><i class="swatch" style="background:${colors[i]}"></i>${i ? 'B' : 'A'} · ${label(r)} · ${esc(r.meta.profile)} · ${esc(r.meta.suite)}</span>`,
        )
        .join('') + btn('remove', 'Remove B', 'x', 'plain')
    : ''
  draw($('plot'), runs, gen, d)
  if (other) {
    const shared = stages(current)
      .filter((depth) => get(other, depth, gen))
      .at(-1)
    const a = get(current, shared, gen).avg_ts,
      b = get(other, shared, gen).avg_ts
    const gap = 100 * (b / a - 1)
    $('delta').textContent =
      `At ${num(shared, 0)} prior tokens, B ran at ${num(b)} versus A’s ${num(a)} tokens/s (${gap > 0 ? '+' : ''}${num(gap)}%). ${current.meta.profile !== other.meta.profile ? 'Desktop conditions differ. This comparison cannot isolate the effect of the model.' : 'Check that the hardware and workload match before interpreting the difference.'}`
  } else if (d) {
    const gap = durationSeconds(last) - durationSeconds(first)
    $('delta').innerHTML =
      `${icon('clock-3')}<span>${depth(d)} of history ${gap >= 0 ? 'added' : 'saved'} <b>${num(1000 * Math.abs(gap), 0)} ms</b> for this ${gen ? 'reply' : 'prompt'}. ${num(retained(current, d, gen))}% of the starting speed remained.</span>${tip('Calculation', scoreTip(current, d, gen))}`
  } else
    $('delta').textContent =
      'Only empty context was measured. Use a Full run to see the effect of longer history.'
}
function settings() {
  const details = [current, other]
    .filter(Boolean)
    .map(
      (r) => `<details open><summary>${label(r)} · ${esc(r.meta.profile)}</summary>
    <p>${esc(r.rows[0].cpu_info)}<br>${esc(r.rows[0].gpu_info)} · ${esc(r.rows[0].backends)}<br>${num(r.meta.freeKiB / 1048576)} GiB available RAM at the start</p>
    <pre>llama-bench -m "${esc(r.rows[0].model_filename)}" ${esc(r.meta.args?.join?.(' '))}</pre><p>SHA-256</p><pre>${esc(r.meta.sha256)}</pre></details>`,
    )
    .join('')
  dialog('Run details', details)
}
function listRuns() {
  const groups = new Map()
  for (const run of history) {
    const id = run.meta.series?.id
    if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id)) continue
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push(run)
  }
  const sets = [...groups].filter(([, runs]) => runs.length > 1)
  $('page').innerHTML =
    title(
      'Results',
      'Compare recorded measurements. Imported runs stay in this tab.',
      (history.length > 1 ? '<a class="btn primary" href="#compare">Compare runs</a>' : '') +
        btn('import', 'Import JSON', 'upload') +
        (snapshot || !state?.capabilities?.benchmark
          ? ''
          : btn('new', 'New benchmark', 'plus', 'primary')),
    ) +
    (sets.length
      ? `<section class="panel"><h2>Saved comparisons</h2>${sets.map(([id, runs]) => `<a class="saved-series" href="#compare/${id}"><span><b>${esc(stamp(runs[0]))} · ${runs.length} runs</b><small>${runs.map(label).join(' / ')}</small></span>${icon('arrow-right')}</a>`).join('')}</section>`
      : '') +
    `<section class="panel"><h2>${history.length} saved and imported runs</h2><div class="tablewrap"><table><thead><tr><th>Model</th><th>Environment</th><th>Test time</th><th>Decode at 0</th><th>Actions</th></tr></thead><tbody>${history.map((r, i) => `<tr><td>${label(r)}</td><td>${esc(r.meta.profile)} · ${esc(r.meta.suite)}</td><td>${esc(stamp(r))}</td><td>${num(get(r, 0).avg_ts)} tok/s</td><td><div class="row">${btn('view:' + i, 'View')}${r !== current ? btn('versus:' + i, 'Compare to A') : '<span class="badge">A</span>'}</div></td></tr>`).join('')}</tbody></table></div></section>`
}
function compare() {
  const choices = history
    .map((r, i) => (r === current ? '' : opt(i, label(r) + ' · ' + r.meta.suite + ' · ' + stamp(r))))
    .join('')
  dialog(
    'Compare runs',
    `<p>A · ${label(current)} · ${esc(stamp(current))}</p>
    ${choices ? field('B · Saved run', 'pick', choices) + btn('select', 'Show comparison', 'git-compare-arrows', 'primary') : ''}
    ${btn('import', 'Import a result.json file', 'upload')}<p>Quick tests have one point. Compare matched depths and check model, runtime and app conditions before attributing differences.</p>`,
  )
}
function newRun(file) {
  if (snapshot)
    return dialog(
      'Run a benchmark',
      '<p>Run <code>node server/app.mjs</code> in the project folder to connect the local runner.</p>' + launch,
    )
  if (!state) return toast('Waiting for the local runtime.')
  if (!state.capabilities?.benchmark) return go('benchmarks')
  if (state.task.state === 'running')
    return dialog(
      'Benchmark running',
      '<p>' + esc(state.progress.message) + '</p>' + btn('cancel', 'Cancel benchmark'),
    )
  const ready = state.chat === 'stopped' && state.models.length > 0
  dialog(
    'New benchmark',
    `${field('Local weights', 'model', state.models.map((m) => opt(m, m, m === file)).join(''))}
    <div class="split">${field('Desktop profile', 'scenario', ['Desktop', 'Quiet', 'Busy'].map((n) => opt(n, n)).join(''))}
    ${field('Test suite', 'suite', opt('Full', 'Full · 4 depths') + opt('Quick', 'Quick · 1 depth', true))}</div>
    <p>Desktop keeps your usual apps open. For Quiet, close optional apps yourself. Busy is for heavier workloads. Each test runs three times.</p>
    <label>Layers requested on GPU<input id="layers" type="number" min="0" max="999" value="99"></label>
    <p>99 requests all layers of this model. Lower it to move some work to system memory. Full tests 0, 4K, 8K and 16K prior tokens.</p>
    ${
      !state.models.length
        ? 'No weights found in LocalAI.'
        : ready
          ? btn('run', 'Run benchmark', 'play', 'primary')
          : '<div class="notice">Finish your chat and stop Qwen to free memory before measuring. You can restart it after the test.</div>' +
            btn('stop', 'Stop Qwen…', 'power')
    }`,
  )
}
let discovery
function modelFinder() {
  const { manual, workload, context } = preferences()
  const actual = shortlist({ state })
  const budget = manual?.gpu ?? actual.gpuGiB
  const ram = manual?.ram ?? actual.ramGiB
  const layout = manual?.memory || (actual.ready ? actual.memory : 'discrete')
  const installed = manual ? [] : (state?.inventory ?? [])
  const input = (id, name, value) =>
    `<label>${name}<input id="${id}" type="number" required step="any" min="0" max="1000000" value="${Math.floor(value * 100) / 100}"></label>`
  $('page').innerHTML =
    title(
      'Models',
      'Inspect files you own or compare variants from Hugging Face.',
      '<a class="btn" href="#discover">Discover models ↗</a>',
    ) +
    `<section class="panel" id="prefs">
    <div class="stats">${field('Workload', 'use', opt('chat', 'General') + opt('code', 'Coding') + opt('agent', 'Coding agent') + opt('math', 'Math'))}
    ${field('Optimize for', 'priority', opt('balanced', 'Balanced') + opt('speed', 'Small footprint') + opt('quality', 'Workload suitability'))}
    ${field('Context window', 'context', [4096, 8192, 16384, 32768, 65536, 131072].map((n) => opt(n, depth(n), n === context)).join(''))}</div>
    <details id="budgets" ${!manual && !actual.ready ? 'open' : ''}><summary id="memoryNote">Memory settings</summary>
    <div class="stack">
    <div class="stats">
    ${field('Memory layout', 'memlayout', opt('discrete', 'Dedicated GPU and RAM') + opt('unified', 'Unified memory') + opt('cpu', 'CPU only'))}
    ${input('budget', 'Available VRAM · GiB', budget)}
    ${input('hostmem', 'Available RAM · GiB', ram)}
    ${input('reserve', 'Reserve VRAM · GiB', 1)}
    ${input('hostreserve', 'Reserve RAM · GiB', 2)}
    ${input('max', 'Total download budget · GB', 50)}</div>
    <div id="machineControl"></div>
    </div></details></section>
    <section class="panel stack" id="discovery"></section>
    ${
      installed.length
        ? `<section class="panel stack"><h2>On this computer</h2><div>${installed
            .map(
              (item, i) => `<div class="specrow"><span>${esc(item.path)}</span>
      <b>${num(item.bytes / 2 ** 30)} GiB</b>${item.complete ? `<button data-installed="${i}">Inspect</button>` : 'Incomplete set'}</div>`,
            )
            .join('')}</div></section>`
        : ''
    }
    <details class="panel stack"><summary id="count"></summary><p>These are starting configurations. Workload hints do not measure correctness.</p><div id="matches"></div></details>`
  $('memlayout').value = layout
  $('use').value = workload
  discovery = mountDiscovery(
    $('discovery'),
    null,
    state?.capabilities?.series
      ? (text) => {
          trialPlan = text
          go('benchmarks')
        }
      : undefined,
  )
  const scanner = discovery
  function inspect(i) {
    const item = installed[i]
    if (!item?.complete) return
    scanner.inspectLocal(() => api('inspect', { path: item.path }))
    $('discovery').scrollIntoView({ block: 'start' })
  }
  for (const b of $('page').querySelectorAll('[data-installed]'))
    b.onclick = () => inspect(+b.dataset.installed)
  let origin = manual ? 'Manual budget' : actual.ready ? 'Hardware snapshot' : 'Enter available memory'
  machineControl($('machineControl'), (machine, gpu) => {
    $('hostmem').value = String(Math.floor((machine.ram ?? 0) * 100) / 100)
    $('budget').value = String(Math.floor((gpu?.free ?? 0) * 100) / 100)
    $('memlayout').value = gpu ? 'discrete' : /darwin|macos/i.test(machine.name) ? 'unified' : 'cpu'
    origin = 'Using the imported snapshot'
    update()
  })
  function update() {
    const memory = $('memlayout').value
    const separate = memory === 'discrete'
    for (const id of ['budget', 'reserve']) $(id).disabled = !separate
    if (
      [...$('prefs').querySelectorAll('input[type=number]')].some(
        (n) => !n.disabled && !n.validity.valid,
      )
    ) {
      scanner.update(null)
      $('count').textContent = 'Check memory limits'
      $('matches').textContent = ''
      $('memoryNote').textContent = 'Enter valid memory and download limits.'
      return
    }
    const options = {
      gpuGiB: separate ? +$('budget').value : 0,
      ramGiB: +$('hostmem').value,
      reserveGiB: separate ? +$('reserve').value : 0,
      hostReserveGiB: +$('hostreserve').value,
      downloadGB: +$('max').value,
      context: +$('context').value,
      priority: $('priority').value,
      workload: $('use').value,
      memory,
      models: manual ? [] : (state?.models ?? []),
    }
    $('memoryNote').textContent =
      origin +
      ' · ' +
      (separate ? num(options.gpuGiB) + ' GiB VRAM · ' : '') +
      num(options.ramGiB) +
      ' GiB RAM · Adjust limits'
    scanner.update(options)
    const results = shortlist({
      ...options,
      state: {
        gpu: { freeMiB: options.gpuGiB * 1024 },
        ram: { freeGiB: options.ramGiB },
        models: options.models,
      },
    }).candidates
    $('count').textContent =
      'Starter catalog · ' +
      results.filter((r) => r.eligible).length +
      ' of ' +
      results.length +
      ' within budget'
    $('matches').innerHTML = results
      .map(
        (
          r,
        ) => `<div class="model"><div><a href="${esc(r.url)}" target="_blank" rel="noreferrer">${esc(r.name)} ${icon('arrow-up-right')}</a><p>${esc(r.reason)}</p></div>
    <div><b>${esc(r.quant)}</b><small>${r.installed ? 'Installed' : num(r.downloadGB, 2) + ' GB download'}</small></div>
    <div><b>${num(r.estimatedGiB)} GiB</b><small>Est. total</small></div><span class="badge ${r.eligible ? 'good' : ''}">${r.eligible ? r.placement : 'Excluded'}</span></div>`,
      )
      .join('')
  }
  $('prefs').oninput = (e) => {
    if (e.target.closest('#budgets') && !e.target.closest('#machineControl')) origin = 'Edited budget'
    update()
  }
  update()
  if (location.hash === '#models/compare') {
    if (!comparison.length && !snapshot) {
      try {
        const last = JSON.parse(sessionStorage.getItem('gauge.compare.v1'))
        if (Array.isArray(last) && last.length <= 5)
          comparison = last.map((id) => repository('models', { id }).id)
      } catch {}
    }
    if (comparison.length) scanner.inspectSet(comparison)
    else toast('Choose models in Discover to start a comparison.')
  } else if (location.hash.startsWith('#models/local/')) {
    const name = location.hash.slice('#models/local/'.length)
    const i = installed.findIndex((f) => encodeURIComponent(f.path) === name)
    if (i >= 0)
      requestAnimationFrame(() => {
        if (discovery === scanner) inspect(i)
      })
    else toast('File unavailable. Refresh the live inventory.')
  }
}

async function github(term, signal) {
  const url = new URL('https://api.github.com/search/repositories')
  url.search = new URLSearchParams({ q: term, sort: 'stars', per_page: '6' })
  const response = await fetch(url, { signal, credentials: 'omit' })
  if (!response.ok)
    throw Error(
      'GitHub search returned HTTP ' +
        response.status +
        '. Try a more specific term or wait for the public API limit to reset.',
    )
  const result = await response.json()
  return result.items
    .filter((r) => /^[\w.-]+\/[\w.-]+$/.test(r.full_name))
    .map((r) => ({
      name: r.full_name,
      url: 'https://github.com/' + r.full_name,
      summary: `${num(r.stargazers_count, 0)} stars · ${r.language || 'Language unknown'} · ${r.description || 'No description'}`,
    }))
}
function research() {
  $('page').innerHTML =
    title('Web tools', 'Search a public index, select sources, then ask your local model.') +
    `<section class="panel"><h2>Find sources</h2><div class="stack">
    <form class="wrap" id="search"> <div><select id="source" aria-label="Source">${opt('git', 'GitHub repositories') + opt('hf', 'Hugging Face GGUF')}</select></div>
    <input id="term" class="grow" required maxlength="180" aria-label="Search terms" placeholder="e.g. llama.cpp benchmark" style="min-width:155px">
    <button class="primary" type="submit">${icon('search')}Search</button></form>
    <p>Only your search term and public filters go to the selected site. Keep private code out of this field. Qwen receives selected titles and metadata on this PC. It cannot open pages or run commands here.</p>
    <div id="results" aria-live="polite"></div></div></section>
    <div id="askPanel" hidden><section class="panel stack"><h2>Ask local Qwen</h2><label>Question<textarea id="question" maxlength="1600">Which results are most relevant to local inference? Cite the source numbers and flag missing details.</textarea></label>
    ${btn('ask', 'Ask about selected sources', 'message-square', 'primary')}<pre id="answer" aria-live="polite"></pre></section></div>`
  const form = $('search'),
    results = $('results'),
    ask = $('askPanel')
  form.onsubmit = async (e) => {
    e.preventDefault()
    const term = $('term').value.trim()
    if (!term) return
    form.querySelector('button').disabled = true
    results.textContent = 'Searching…'
    ask.hidden = true
    $('answer').textContent = ''
    try {
      const signal = AbortSignal.timeout(15000)
      const rows =
        $('source').value === 'git' ? await github(term, signal) : await searchHub(term, signal)
      results.innerHTML =
        rows
          .slice(0, 6)
          .map(
            (r, i) =>
              `<div><label><input type="checkbox" ${i < 3 ? 'checked' : ''} aria-label="Include ${esc(r.name)}"><span class="grow"><a class="link" href="${esc(r.url)}" target="_blank" rel="noreferrer">[${i + 1}] ${esc(r.name)} ${icon('external-link')}</a><p>${esc(r.summary || num(r.downloads, 0) + ' downloads · GGUF repository')}</p></span></label></div>`,
          )
          .join('') || 'No matches. Try a shorter phrase.'
      ask.hidden = !rows.length || !!state?.preview || !!snapshot
    } catch (error) {
      results.textContent = error.message
    } finally {
      form.querySelector('button').disabled = false
    }
  }
}
async function ask() {
  const sources = [...$('results').querySelectorAll('input:checked')].map(
    (n) => n.nextElementSibling.innerText,
  )
  if (!sources.length) return toast('Select at least one source.')
  const answer = $('answer'),
    button = $('askPanel').querySelector('button')
  button.disabled = true
  answer.textContent = 'Generating locally…'
  try {
    answer.textContent = (await api('ask', { question: $('question').value, sources })).answer
  } catch (error) {
    answer.textContent = error.message
  } finally {
    button.disabled = false
  }
}
function guide() {
  teach($('page'), reference)
}
function go(name) {
  if (location.hash !== '#' + name) location.hash = name
  else route()
}
let comparison = []
let trialPlan
async function startSeries(data) {
  if (!state || state.busy || state.task.state === 'running')
    throw Error('Wait for the active operation.')
  state.task = await api('series', data)
  trialPlan = undefined
  route()
  await sync()
}
function route() {
  livePage = null
  discovery?.dispose?.()
  discovery = undefined
  observer?.disconnect()
  $('tip').hidden = true
  const hash = location.hash.slice(1).split('/')[0] || document.body.dataset.initial
  tab = Object.hasOwn(tabs, hash) ? hash : 'home'
  const group = ['overview', 'compare'].includes(tab) ? 'history' : tab
  document.body.dataset.page = tab
  $('nav').innerHTML = primary
    .map((k) => [k, tabs[k]])
    .map(
      ([key, [image, text]]) =>
        `<a href="#${key}" class="${group === key ? 'selected' : ''}" ${group === key ? 'aria-current="page"' : ''}>${text}</a>`,
    )
    .join('')
  document.title = tabs[tab][1] + ' · Gauge'
  const ctx = { state, history, icon, esc, tip, dialog, newRun, snapshot, launch, refresh: sync }
  if (!current && ['overview', 'history'].includes(tab)) {
    $('page').innerHTML = title(
      'No measurements yet',
      'Run a local benchmark or import a result.json file. Sample studies are under Examples.',
      '<a class="btn primary" href="#benchmarks">Benchmarks</a>' + btn('import', 'Import', 'upload'),
    )
  } else
    ({
      home: () => (livePage = home($('page'), ctx)),
      discover: () => {
        discovery = catalog($('page'), {
          ...ctx,
          api,
          compare(ids) {
            comparison = ids
            if (!snapshot)
              try {
                sessionStorage.setItem('gauge.compare.v1', JSON.stringify(ids))
              } catch {}
            location.hash = '#models/compare'
          },
        })
      },
      examples: () => examples($('page'), ctx),
      benchmarks: () => (livePage = benchmarks($('page'), { ...ctx, plan: trialPlan, startSeries })),
      compare: () =>
        comparisonView($('page'), { ...ctx, stamp, seriesId: location.hash.split('/')[1] }),
      overview,
      coding: () => coding($('page')),
      history: listRuns,
      lab,
      models: modelFinder,
      research,
      guide,
    })[tab]()
  if (['lab', 'coding', 'research', 'guide'].includes(tab)) {
    const bar = document.createElement('div')
    bar.className = 'studycrumb'
    bar.innerHTML =
      tab === 'guide'
        ? '<a href="#home">← Home</a> / Guide'
        : '<a href="#examples">← Examples</a> / ' + tabs[tab][1]
    $('page').prepend(bar)
  }
  window.scrollTo(0, 0)
}
function compareTo(run) {
  if (current) other = run
  else current = run
  if ($('modal').open) $('modal').close()
  go('overview')
}
function lab() {
  replay($('page'), trial)
  $('loadtrial').onclick = loadTrial
  function loadTrial() {
    importFile((data) => {
      replay($('page'), data)
      trial = data
      $('loadtrial').onclick = loadTrial
    })
  }
}
function importFile(onReplay) {
  const f = document.createElement('input')
  f.type = 'file'
  f.accept = '.json'
  f.onchange = async () => {
    try {
      const file = f.files[0]
      if (file.size > 8e6) throw Error('Max file size is 8 MB.')
      const data = JSON.parse(await file.text())
      if (onReplay) return onReplay(data)
      if (data?.schema === 'gauge.comparison.v1') {
        const id = crypto.randomUUID()
        const restored = readComparison(data, id)
        history.unshift(...restored)
        current = restored[0]
        other = null
        if ($('modal').open) $('modal').close()
        return go('compare/' + id + '/' + data.depth)
      }
      validate(data)
      data.imported = true
      history.push(data)
      compareTo(data)
    } catch (e) {
      $('modal').close()
      toast(e.message)
    }
  }
  f.click()
}
async function control(key) {
  $('modal').close()
  working = true
  sidebar()
  try {
    await api(key, key === 'cancel' ? { id: state?.task?.id } : {})
    toast(
      key === 'stop'
        ? 'Qwen stopped. The weights remain on disk.'
        : key === 'start'
          ? 'Local chat is ready.'
          : 'Cancellation requested.',
    )
  } finally {
    working = false
    await sync()
  }
}
async function action(key, node) {
  const [name, id] = key.split(':')
  switch (name) {
    case 'guide':
      $('modal').close()
      return go('guide')
    case 'times':
    case 'rates':
      rates = name === 'rates'
      for (const b of node.parentNode.children) b.setAttribute('aria-pressed', String(b === node))
      return showTable()
    case 'inspect': {
      const [, i, d, g] = key.split(':')
      return inspect([current, other][i], +d, g === undefined ? gen : +g)
    }
    case 'compare':
      return compare()
    case 'settings':
      return settings()
    case 'import':
      return importFile()
    case 'ask':
      return ask()
    case 'view':
      current = history[id]
      other = null
      return go('overview')
    case 'versus':
      return compareTo(history[id])
    case 'select':
      return compareTo(history[$('pick').value])
    case 'remove':
      other = null
      return route()
    case 'decode':
    case 'prefill':
      gen = key === 'decode' ? 128 : 0
      for (const b of node.parentNode.children) b.setAttribute('aria-pressed', String(b === node))
      return redraw()
    case 'expand': {
      const row = node.closest('tr').nextElementSibling
      row.hidden = !row.hidden
      node.setAttribute('aria-expanded', String(!row.hidden))
      node.querySelector('svg').outerHTML = icon(row.hidden ? 'chevron-right' : 'chevron-down')
      return
    }
    case 'export': {
      const link = document.createElement('a')
      link.href = URL.createObjectURL(
        new Blob([JSON.stringify(current, null, 2)], { type: 'application/json' }),
      )
      link.download = 'gauge-result.json'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
      return
    }
    case 'close':
      return $('modal').close()
    case 'new':
      return newRun()
    case 'run': {
      if (!$('layers').value || !$('layers').reportValidity()) return
      const opts = {
        scenario: $('scenario').value,
        suite: $('suite').value,
        layers: +$('layers').value,
        model: $('model').value,
      }
      $('modal').close()
      state.task = await api('run', opts)
      go('benchmarks')
      await sync()
      return
    }
    case 'stop':
      return dialog(
        'Stop local Qwen?',
        `<p>This interrupts any active generation and releases model memory. The weights stay installed. Restart anytime from the top bar.</p>${btn('confirm', 'Stop Qwen', 'power', 'danger')}${btn('close', 'Keep running')}`,
      )
    case 'confirm':
      return control('stop')
    case 'start':
      return dialog(
        'Start local chat?',
        '<p>The optional chat preset loads Qwen3.5-9B Q4_K_M in llama.cpp. It uses GPU memory until you stop the server. It is independent of the selected benchmark model.</p>' +
          btn('launch-chat', 'Start 9B chat', 'play', 'primary') +
          btn('close', 'Cancel'),
      )
    case 'launch-chat':
      return control('start')
    case 'cancel':
      return control(name)
  }
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-tip]:not([data-do])')) return showTip(e.target.closest('[data-tip]'))
  $('tip').hidden = true
  const node = e.target.closest('[data-do]')
  if (node)
    action(node.dataset.do, node).catch((err) => {
      $('modal').close()
      toast(err.message)
    })
})

try {
  if (snapshot) {
    delete tabs.research
    $('live').textContent = document.body.dataset.initial === 'home' ? 'Offline viewer' : 'Saved report'
    $('server').innerHTML = launch
  }
  const [saved] = snapshot
    ? [document.body.dataset.initial === 'home' ? [] : [JSON.parse(snapshot.textContent)].flat()]
    : await Promise.all([api('history'), sync()])
  history = saved.map(validate)
  current = history[0]
  route()
  window.addEventListener('hashchange', route)
  if (!snapshot) {
    let checking = false
    setInterval(async () => {
      if (checking || document.hidden || state?.task?.state !== 'running' || tab !== 'benchmarks')
        return
      checking = true
      try {
        const progress = await api('progress')
        if (progress.running && tab === 'benchmarks' && state?.task.state === 'running') {
          state.progress = progress
          livePage?.(state)
        } else if (!progress.running) await sync()
      } catch {
      } finally {
        checking = false
      }
    }, 500)
  }
  if (!snapshot)
    setInterval(() => {
      if (!document.hidden) sync().catch((err) => toast(err.message))
    }, 3200)
} catch (e) {
  $('page').textContent = 'Cannot load the workspace. ' + e.message
}
