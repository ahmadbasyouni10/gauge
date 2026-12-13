import { icons } from './icons.mjs'
import { plan, searchHub } from './planner.mjs'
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
const tabs = {
  overview: ['layout-dashboard', 'Overview'],
  history: ['history', 'Run history'],
  models: ['boxes', 'Model finder'],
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
const label = (run) => esc(run.rows[0].model_filename.replace(/\.gguf$/i, ''))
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
async function api(path, payload) {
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
  const response = await fetch('/api/' + path, config)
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
  const canStart = state.chat === 'stopped'
  const control =
    state.task.state === 'running'
      ? btn('cancel', 'Cancel test', 'square')
      : working || state.busy
        ? 'Working…'
        : on
          ? chatLink +
            `<button aria-label="Stop Qwen" data-do="stop" data-tip="Stop Qwen and release its GPU memory.">${icon('power')}</button>`
          : canStart
            ? btn('start', 'Start Qwen', 'play')
            : esc(state.chat)
  const markup = `<div class="row">${control}</div>`
  if ($('server').dataset.last !== markup) {
    $('server').innerHTML = markup
    $('server').dataset.last = markup
  }
  $('live').innerHTML =
    `${statusDot(true)} ${state.task.state === 'running' ? esc(state.progress.message) : 'Local runtime connected'}`
  if ($('rig')) $('rig').innerHTML = rig()
}
async function sync() {
  const before = state?.task.state
  try {
    state = await api('state')
  } catch {
    $('live').textContent = 'Disconnected · reopen Gauge.cmd'
    if ($('rig')) $('rig').textContent = 'Live readings unavailable'
    return
  }
  sidebar()
  if (before === 'running' && state.task.state !== 'running') {
    if (state.task.state === 'done') {
      const fresh = await api('history')
      history = [...fresh.map(validate), ...history.filter((r) => r.imported)]
      current = history[1] || history[0]
      other = null
      go('overview')
      toast('Benchmark complete')
    } else toast(state.task.message)
  }
}

function overview() {
  const r = current,
    ds = stages(r),
    f = r.rows[0]
  const controls =
    btn('compare', 'Compare', 'git-compare-arrows') +
    (snapshot ? launch : btn('new', 'New benchmark', 'plus', 'primary'))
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
  <section class="panel results">
    <div class="between wrap"><h2>Measurements ${tip('Trials', spread + ' Click a time or speed to see how it was measured.')}</h2>
      <div class="row">${btn('settings', 'Run details', 'sliders-horizontal', 'plain')}${btn('export', 'Export JSON', 'download', 'plain')}</div></div>
    <div class="between wrap tools"><p id="table-note"></p><div class="segment"><button data-do="times" aria-pressed="${!rates}">Time</button><button data-do="rates" aria-pressed="${rates}">Tokens/s</button></div></div>
    <div class="tablewrap" id="numbers"></div>
  </section>
  <a href="#guide" class="readmore">${icon('book-open')} How to read these results ${icon('arrow-right')}</a>`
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
      `At ${num(shared, 0)} prior tokens, B ran at ${num(b)} versus A’s ${num(a)} tokens/s (${gap > 0 ? '+' : ''}${num(gap)}%). Check that the hardware and workload match before interpreting the difference.`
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
  $('page').innerHTML =
    title(
      'Run history',
      'Compare recorded measurements. Imported runs stay in this tab.',
      btn('import', 'Import JSON', 'upload') + btn('new', 'New benchmark', 'plus', 'primary'),
    ) +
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
function newRun() {
  if (snapshot)
    return dialog(
      'Run a benchmark',
      '<p>Start Gauge.cmd from the Bench folder to connect the local runner.</p>' + launch,
    )
  if (!state) return toast('Waiting for the local runtime.')
  if (state.task.state === 'running')
    return dialog(
      'Benchmark running',
      '<p>' + esc(state.progress.message) + '</p>' + btn('cancel', 'Cancel benchmark'),
    )
  const ready = state.chat === 'stopped' && state.models.length > 0
  dialog(
    'New benchmark',
    `${field('Local weights', 'model', state.models.map((m) => opt(m, m)).join(''))}
    <div class="split">${field('Desktop profile', 'scenario', ['Desktop', 'Quiet', 'Busy'].map((n) => opt(n, n)).join(''))}
    ${field('Test suite', 'suite', opt('Full', 'Full · 4 depths') + opt('Quick', 'Quick · 1 depth'))}</div>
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
function modelFinder() {
  const available = state?.gpu ? (state.gpu.totalMiB - state.gpu.usedMiB) / 1024 : 0
  const priorUse = Number(current?.meta.gpu?.[0]?.split(',')[1])
  const limit = state?.gpu?.totalMiB / 1024 || 0
  const estimate = state?.chat === 'running' && Number.isFinite(priorUse) && priorUse < limit * 1024
  const budget = estimate ? limit - priorUse / 1024 : available
  $('page').innerHTML =
    title(
      'Model finder',
      'Choose a workload and memory budget to shortlist local trials.',
      btn('new', 'New benchmark', 'plus', 'primary'),
    ) +
    `<section class="panel"><h2>Trial preferences ${tip('Memory estimates', 'Model file + estimated FP16 cache for one sequence + 1 GiB runtime allowance. Actual allocations vary by engine, hardware and offload strategy.')}</h2>
    <div class="stack" id="prefs"><div class="stats">
    ${field('Workload', 'use', opt('code', 'Coding') + opt('agent', 'Coding agent') + opt('chat', 'Chat') + opt('math', 'Math'))}
    ${field('Optimize for', 'priority', opt('balanced', 'Balanced') + opt('speed', 'Small footprint') + opt('quality', 'Task suitability'))}
    ${field('Context window', 'context', [4096, 8192, 16384, 32768, 65536, 131072].map((n) => opt(n, depth(n), n === 16384)).join(''))}</div>
    <div class="stats"><label>Available VRAM · GiB<input id="budget" type="number" step=".1" min="0" value="${budget.toFixed(1)}"></label>
    <label>Keep free · GiB<input type="number" id="reserve" min="0" step=".5" value="1"></label>
    <label>Max download · GB<input type="number" id="max" min="0" value="20"></label></div>
    <p>${estimate ? 'VRAM starts from the selected run’s pre-test snapshot. Qwen is loaded now.' : 'VRAM starts from the live reading.'} Using ${num(state?.ram.freeGiB || 0)} GiB of available system memory as an upper bound. Adjust the budget for apps you want to keep open.</p></div></section>
    <section class="panel stack"><h2 id="count"></h2><p>Trial order is a heuristic. These six configurations have size estimates, not measured accuracy scores. Links open file details on Hugging Face.</p><div id="matches"></div></section>`
  const ramGiB = state?.ram.freeGiB || 0
  function update() {
    if ([...$('prefs').querySelectorAll('input')].some((n) => !n.value || !n.validity.valid)) {
      $('matches').textContent = 'Enter nonnegative budgets.'
      $('count').textContent = 'Check inputs'
      return
    }
    const results = plan({
      gpuGiB: +$('budget').value,
      ramGiB,
      reserveGiB: +$('reserve').value,
      downloadGB: +$('max').value,
      context: +$('context').value,
      priority: $('priority').value,
      workload: $('use').value,
      models: state?.models || [],
    })
    $('count').textContent =
      results.filter((r) => r.eligible).length + ' of ' + results.length + ' within budget'
    $('matches').innerHTML = results
      .map(
        (
          r,
        ) => `<div class="model"><div><a href="${esc(r.url)}" target="_blank" rel="noreferrer">${esc(r.name)} ${icon('arrow-up-right')}</a><p>${esc(r.reason)}</p></div>
      <div><b>${esc(r.quant)}</b><small>${r.installed ? 'Installed' : num(r.downloadGB, 2) + ' GB download'}</small></div>
      <div><b>${num(r.estimatedGiB)} GiB</b><small>Est. total</small></div>
      <span class="badge ${r.eligible ? 'good' : ''}">${r.eligible ? r.placement : 'Excluded'}</span></div>`,
      )
      .join('')
  }
  $('prefs').oninput = update
  update()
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
      ask.hidden = !rows.length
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
  const entries = [
    [
      'Why is decode retained 92.1%?',
      'On the first desktop run, Qwen generated 54.80 tokens/sec with no history and 50.48 at 16,384 prior tokens. Dividing the second speed by the first gives 92.1%. Speed fell 7.9%. This tells you nothing about recall or coding accuracy.',
    ],
    [
      'How do I stop Qwen?',
      'Select the power icon next to Open chat and confirm. Closing a chat tab leaves the process running. Stopping the model frees its GPU allocation and leaves the GGUF file on disk. Gauge runs separately.',
    ],
    [
      'How do I measure the cost of my apps?',
      'Run Full with Desktop selected. Save your work, close optional apps, then repeat Full as Quiet. Open Run history, view one as A and compare the other as B. Reverse the order once to check ordinary variation. Profiles are labels. Gauge never closes other apps for you.',
    ],
    ['What are the timed tests?', pre + ' ' + dec + ' ' + prior + ' ' + spread],
    [
      'Does 16K measure the maximum context?',
      'No. A 16K-depth test starts with 16,384 existing tokens and then processes more tokens. The benchmark allocates a separate cache. The chat server instead has a 16,384 token total budget.',
    ],
    [
      'How does the model finder work?',
      'It filters by total memory estimate, download budget and native context. Balanced prioritizes GPU placement and installed files. Small footprint prefers lower memory. Task suitability follows a curated order, with no accuracy claims.',
    ],
    [
      'Can local Qwen go online?',
      'Inference runs on the PC. An application has to retrieve outside information and include it in the prompt. Web tools lets you explicitly search public GitHub or Hugging Face metadata. The direct chat is a separate app with its own tool settings.',
    ],
  ]
  $('page').innerHTML =
    title('Field guide', 'How to read your results and control the runtime.') +
    '<section class="panel">' +
    entries
      .map(
        ([q, a], i) => `<details ${i === 0 ? 'open' : ''}><summary>${q}</summary><p>${a}</p></details>`,
      )
      .join('') +
    '</section>'
}
function go(name) {
  if (location.hash !== '#' + name) location.hash = name
  else route()
}
function route() {
  observer?.disconnect()
  $('tip').hidden = true
  const hash = location.hash.slice(1)
  tab = Object.hasOwn(tabs, hash) ? hash : 'overview'
  $('nav').innerHTML = Object.entries(tabs)
    .map(
      ([key, [image, text]]) =>
        `<a href="#${key}" class="${tab === key ? 'selected' : ''}" ${tab === key ? 'aria-current="page"' : ''}>${text}</a>`,
    )
    .join('')
  document.title = tabs[tab][1] + ' · Gauge'
  if (!current && ['overview', 'history'].includes(tab)) {
    $('page').innerHTML = title(
      'No measurements yet',
      'Run a local benchmark to get started.',
      btn('new', 'New benchmark', 'plus', 'primary') + btn('import', 'Import', 'upload'),
    )
  } else ({ overview, history: listRuns, models: modelFinder, research, guide })[tab]()
  window.scrollTo(0, 0)
}
function compareTo(run) {
  if (current) other = run
  else current = run
  if ($('modal').open) $('modal').close()
  go('overview')
}
function importFile() {
  const f = document.createElement('input')
  f.type = 'file'
  f.accept = '.json'
  f.onchange = async () => {
    try {
      const file = f.files[0]
      if (file.size > 2e6) throw Error('Max file size is 2 MB.')
      const data = validate(JSON.parse(await file.text()))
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
    await api(key, {})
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
      await api('run', opts)
      state.task.state = 'running'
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
    delete tabs.models
    delete tabs.research
    $('live').textContent = 'Saved report'
    $('server').innerHTML = launch
  }
  const [saved] = snapshot
    ? [[JSON.parse(snapshot.textContent)]]
    : await Promise.all([api('history'), sync()])
  history = saved.map(validate)
  current = history[0]
  route()
  window.addEventListener('hashchange', route)
  if (!snapshot)
    setInterval(() => {
      if (!document.hidden) sync().catch((err) => toast(err.message))
    }, 4500)
} catch (e) {
  $('page').textContent = 'Cannot load the workspace. ' + e.message
}
