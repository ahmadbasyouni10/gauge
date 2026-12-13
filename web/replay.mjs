import { comparablePair } from './replay-data.mjs'
import { num } from './data.mjs'

export function median(xs) {
  if (!xs.length) return null
  const sorted = xs.toSorted((a, b) => a - b)
  const i = Math.floor(xs.length / 2)
  return xs.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2
}

export function groupTrials(report) {
  const rows = report?.rows
  const invalid = () => {
    throw Error('Choose an unmodified Gauge replay JSON from runs/replays.')
  }
  if (
    report?.schema !== 'gauge.replay.v1' ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 2048 ||
    typeof report.model !== 'string'
  )
    invalid()
  const groups = new Map()
  for (const row of rows) {
    const { system, depth, tool, repeat, cache } = row ?? {}
    if (
      !['stable', 'changed'].includes(system) ||
      ![0, 4096].includes(depth) ||
      !['compact', 'long'].includes(tool) ||
      !Number.isSafeInteger(repeat) ||
      repeat < 1 ||
      typeof cache !== 'boolean' ||
      typeof row.answer !== 'string'
    )
      invalid()
    const id = [system, depth, tool].join('-')
    if (!groups.has(id)) groups.set(id, { system, depth, tool, trials: new Map() })
    const group = groups.get(id)
    if (!group.trials.has(repeat)) group.trials.set(repeat, { repeat })
    const pair = group.trials.get(repeat)
    const key = cache ? 'on' : 'off'
    if (pair[key]) invalid()
    pair[key] = row
  }
  return Array.from(groups.values(), (group) => {
    const pairs = Array.from(group.trials.values())
    for (const pair of pairs) {
      const { on, off } = pair
      if (!on || !off) invalid()
      pair.ok = comparablePair(on, off)
      pair.correct = on.answer === '45' && off.answer === '45'
    }
    const valid = pairs.filter((p) => p.ok && p.correct)
    return { ...group, pairs, valid }
  })
}

const time = (ms) => (ms === null ? '—' : ms < 1000 ? num(ms, 0) + ' ms' : num(ms / 1000, 2) + ' s')
const description = (g) =>
  [
    g.depth ? '4K padding' : 'No padding',
    g.system === 'stable' ? 'Same prompt' : 'Changed prompt',
    g.tool === 'long' ? 'Long log' : 'Short log',
  ].join(' · ')
const delta = (g, key) => median(g.valid.map((p) => p.off[key] - p.on[key]))
const noHits = (g) => g.valid.length > 0 && g.valid.every((p) => p.on.cacheTokens === 0)
const saved = (x) =>
  x === null
    ? 'No valid pair'
    : x === 0
      ? 'No change'
      : time(Math.abs(x)) + (x > 0 ? ' saved' : ' slower')

export function replay(root, report) {
  const groups = groupTrials(report)
  let active = groups.find((g) => g.depth && g.system === 'stable' && g.tool === 'compact') || groups[0]
  let key = 'prefillMs'
  root.innerHTML = `<div class="between heading"><div><div class="eyebrow">Prefix caching / Scripted experiment</div>
    <h1>What did the model reread?</h1><p id="source"></p></div>
    <div class="row"><button id="loadtrial">Import replay</button><button id="rawtrial" class="primary">Export JSON</button></div></div>
    <section class="panel replay"><div class="between wrap"><h2>Prefix reuse off vs. on</h2>
      <div class="segment"><button data-clock="prefillMs">Reading time</button><button data-clock="wallMs">Whole request</button></div></div>
      <p id="explain"></p>
      <div class="replaygrid"><div><div class="eyebrow">Choose a condition</div><div id="options"></div></div>
        <div id="trace" aria-live="polite"></div></div>
      <div class="tablewrap" id="trials"></div>
      <p>Each trial starts with a fresh seed before both requests. Only pairs with matching input sizes, verified counters and two exact answers of 45 enter the medians. We exclude reuse beyond the seed or more than 32 shared header tokens after an early prompt change. Older files without seed lengths cannot verify these checks. Each bar shows a median time. Savings use the median of paired differences, so they can differ from the gap between bars.</p>
    </section>
    <section class="panel replay"><h2>Why change one word?</h2>
    <p>The seed starts with “Alpha session.” The changed prompt starts with “Beta session.” Prefix matching can only reuse the identical beginning. A long log adds around 1,024 tokens after the shared text. The 4K option puts about 4,096 extra tokens before the log.</p>
    <p>This fixture asks for the result of <code>6 × 7 + 3</code> after a simulated failed test. A pass confirms the answer to this one question. Run <code>lab/Replay.cmd</code> and import the saved file here to try another model. <a href="#guide/agents">Read the testing guide ↗</a></p></section>`
  const el = (id) => root.querySelector('#' + id)
  const validCount = groups.reduce((sum, g) => sum + g.valid.length, 0)
  el('source').textContent =
    report.model +
    ' · ' +
    validCount +
    ' of ' +
    report.rows.length / 2 +
    ' pairs eligible · ' +
    report.rows.length +
    ' graded replies'
  function draw() {
    root
      .querySelectorAll('[data-clock]')
      .forEach((b) => b.setAttribute('aria-pressed', String(key === b.dataset.clock)))
    el('explain').textContent =
      key === 'prefillMs'
        ? 'Server time spent processing the input. Shorter is better.'
        : 'Time from sending the replay until receiving the full answer. Excludes the seed.'
    el('options').innerHTML = groups
      .map(
        (g, i) =>
          `<button data-condition="${i}" aria-pressed="${g === active}">${description(g)}<span>${noHits(g) ? 'No hits' : saved(delta(g, key))}</span></button>`,
      )
      .join('')
    const { pairs, valid } = active
    const mid = (mode, name) => median(valid.map((p) => p[mode][name]))
    const max = Math.max(1, mid('off', key), mid('on', key))
    const bar = (mode, title) => {
      const x = mid(mode, key)
      return `<div class="between"><b>${title}</b>${time(x)}</div><div class="bar"><div style="width:${(100 * x) / max}%"></div></div>`
    }
    el('trace').innerHTML = `<div class="eyebrow">${description(active)}</div>
      <h2>${noHits(active) ? 'No cache hits' : saved(delta(active, key))}</h2>
      ${
        valid.length
          ? `<p>${noHits(active) ? 'No tokens were reused. Timing differences here reflect other variation.' : 'Median paired change across ' + valid.length + ' valid ' + (valid.length === 1 ? 'trial' : 'trials') + '.'}</p>
        ${bar('off', 'Reuse off')}${bar('on', 'Reuse on')}
        <p>With reuse enabled, the median request reused <b>${num(mid('on', 'cacheTokens'), 0)}</b> tokens and read <b>${num(mid('on', 'promptTokens'), 0)}</b> new tokens.</p>`
          : '<p>Check the answers and server counters below.</p>'
      }`
    el('trials').innerHTML =
      `<table><thead><tr><th>Trial</th><th>Reuse off</th><th>Reuse on</th><th>Reused / input</th><th>Answers correct</th><th>Paired result</th></tr></thead>
      <tbody>${pairs
        .map(
          ({
            repeat,
            on,
            off,
            ok,
            correct,
          }) => `<tr><td>${repeat}</td><td>${ok ? time(off[key]) : '—'}</td><td>${ok ? time(on[key]) : '—'}</td>
      <td>${ok ? num(on.cacheTokens, 0) + ' / ' + num(off.promptTokens, 0) : 'Unverified'}</td><td>${Number(on.answer === '45') + Number(off.answer === '45')} / 2</td>
      <td>${!ok || !correct ? 'Excluded' : on.cacheTokens ? saved(off[key] - on[key]) : 'No hit'}</td></tr>`,
        )
        .join('')}</tbody></table>`
  }
  el('options').onclick = (e) => {
    const b = e.target.closest('button')
    if (!b) return
    active = groups[+b.dataset.condition]
    draw()
    el('options').querySelector('[aria-pressed=true]').focus({ preventScroll: true })
  }
  root.querySelectorAll('[data-clock]').forEach(
    (b) =>
      (b.onclick = () => {
        key = b.dataset.clock
        draw()
      }),
  )
  root.querySelector('#rawtrial').onclick = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
    )
    a.download = 'gauge-replay.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }
  draw()
}
