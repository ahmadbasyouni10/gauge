import transfer from './transfer-sample.mjs'
import { pareto } from './tournament.mjs'
import {
  withinBudget,
  summarize,
  validateTrials,
  median,
  workload,
  reviewEffects,
} from './coding-data.mjs'
import review from './review-sample.mjs'
import sample from './coding-sample.mjs'

const html = (text) =>
  String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const secs = (ms) => (ms == null ? '—' : (ms / 1000).toFixed(1) + ' s')
const label = (row) => html(row.model.title) + ' + ' + html(row.client.title)
const count = (n) => n.toLocaleString('en-US')
const opt = (value, text) => `<option value="${html(value)}">${html(text)}</option>`
const buttons = (key, items, value) =>
  `<div class="segment">${items.map(([k, name]) => `<button data-${key}="${k}" aria-pressed="${k === value}">${name}</button>`).join('')}</div>`
const taskName = (task) => html(task.kind)

export function lineDiff(original, edited) {
  const split = (src) => src.replaceAll('\r', '').trimEnd().split('\n')
  const a = split(original),
    b = split(edited)
  if (a.length * b.length > 400000 || a.length + b.length > 2500) return [['file', edited]]
  const grid = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      grid[i][j] = a[i] === b[j] ? 1 + grid[i + 1][j + 1] : Math.max(grid[i + 1][j], grid[i][j + 1])
  let i = 0,
    j = 0
  const out = []
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push(['same', a[i++]])
      j++
    } else if (j === b.length || (i < a.length && grid[i + 1][j] >= grid[i][j + 1]))
      out.push(['del', a[i++]])
    else out.push(['add', b[j++]])
  }
  return out
}

function patch(task, row) {
  if (!Object.keys(row.edits).length)
    return `<p class="empty">${row.status === 'complete' ? 'The client returned without changing a target file.' : 'No finished patch was submitted. This attempt counts as unsolved.'}</p>`
  return Object.entries(row.edits)
    .map(([file, source]) => {
      const diff = lineDiff(task.before[file], source)
      return `<div class="filename">${html(file)} <span>+${diff.filter((x) => x[0] === 'add').length} −${diff.filter((x) => x[0] === 'del').length}</span></div>
   <pre class="changes" tabindex="0">${diff.map(([kind, line]) => `<span class="${kind}">${kind === 'add' ? '+' : kind === 'del' ? '−' : ' '}  ${html(line)}</span>`).join('')}</pre>`
    })
    .join('')
}

function reviewDiff(task, draft, current) {
  if (current.status !== 'complete') return '<p>No completed review.</p>'
  const before = { ...task.before, ...draft.edits }
  const after = { ...task.before, ...current.edits }
  const edits = Object.fromEntries(Object.entries(after).filter(([key, text]) => before[key] !== text))
  if (!Object.keys(edits).length) return '<p>The reviewer kept the draft unchanged.</p>'
  return patch({ before }, { edits })
}
function checks(task, row) {
  if (row.status !== 'complete')
    return `<p class="empty">${html(row.status)}. No test credit. The attempt remains in the denominator.</p>`
  return (
    (row.error ? `<p class="failure">${html(row.error)}</p>` : '') +
    ['public', 'hidden']
      .map(
        (k) =>
          `<h3>${k === 'public' ? 'Visible tests' : 'Held-out tests'}</h3><ul class="checks">${task.tests[
            k
          ]
            .map((test, i) => {
              const flag = row[k][i]
              return `<li><b class="${flag ? 'ok' : 'fail'}" aria-label="${flag ? 'Pass' : flag === null ? 'Not run' : 'Fail'}">${flag ? '✓' : flag === null ? '–' : '×'}</b>${html(test)}</li>`
            })
            .join('')}</ul>`,
      )
      .join('')
  )
}
function timeline(row) {
  const total = Math.max(1, ...row.calls.map((c) => c.ms))
  return `<p>Model requests in order. The bars show input processing and token generation. Total elapsed time also includes client startup, file tools and transport.</p>${row.calls
    .map(
      (c, i) => `<div class="request">
  <div class="between"><b>${i + 1} · ${row.reviewAt ? (i >= row.reviewAt ? 'Review · ' : 'Draft · ') : ''}${html(c.tools.join(' + ') || c.finish || 'Response')}</b>${secs(c.ms)}</div>
  <div><span style="width:${Math.min(100, (c.readMs / total) * 100)}%"></span><i style="width:${Math.min(100, (c.writeMs / total) * 100)}%"></i></div>
  <small>${count(c.input)} in · ${count(c.cached)} reused · ${count(c.output)} out</small>
 </div>`,
    )
    .join('')}<div class="key"><b>■</b> Reading <strong>■</strong> Writing</div>`
}
function costs(rows) {
  const ceiling = Math.max(1, ...rows.map((r) => r.wall))
  return rows
    .map((r) => {
      const w = workload(r)
      const parts = w.timed ? [w.timed.read, w.timed.write, w.timed.other] : []
      const timing = parts.length ? parts.map(secs).join(' / ') : 'Timing split unavailable'
      return `<div class="costrow">
      <div><b>${label(r)}</b><small>${w.requests} calls · ${w.limits} attempts at limit</small></div>
      <div class="durations" aria-label="Read, write, other">
        <div class="strip">${parts.map((ms) => `<i style="width:${(ms * 100) / ceiling}%"></i>`).join('')}</div>
        <small>${timing}</small>
      </div>
      <div>${count(w.fresh)} fresh<small>${count(w.cached)} reused</small></div>
      <div>${secs(r.wall)} total<small>${w.perSolve == null ? 'No solves' : secs(w.perSolve) + ' per solve'}</small></div>
    </div>`
    })
    .join('')
}
function conclusion(rows, taskCount, { frontier, reason }) {
  if (!frontier.length) return html(reason)
  const first = frontier[0]
  const solves = first.expected === 1 ? 'the task' : `${first.solved} of ${first.expected} attempts`
  const totals = (row) => {
    const consistency =
      taskCount > 1 && row.expected > taskCount
        ? `${row.reliable}/${taskCount} tasks every round · `
        : ''
    return `${consistency}${secs(row.wall)} total · ${count(row.output)} output tokens`
  }
  if (frontier.length > 1) {
    const choices = frontier
      .map((row) => `<div class="between wrap"><b>${label(row)}</b><span>${totals(row)}</span></div>`)
      .join('')
    return `${frontier.length} pairings share the shortlist. Each solved ${solves}.${choices}`
  }
  const tied = rows.filter((r) => r.solved === first.solved).length
  const summary =
    tied > 1
      ? `${tied} pairings solved ${solves}. <b>${label(first)}</b> matched or beat the rest on consistency, total time and output tokens.`
      : `<b>${label(first)}</b> solved ${solves}.`
  return `${summary}<div>${totals(first)}</div>`
}

function download(data) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  )
  link.download = 'gauge-coding.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
let imported, embedded
export function coding(root) {
  const source = location.hash.split('/')[1]
  const study = document.getElementById('study')
  if (study && !embedded) embedded = validateTrials(JSON.parse(study.textContent))
  let report = validateTrials(
      embedded && (source === 'study' || !location.hash)
        ? embedded
        : source === 'review' && review
          ? review
          : source === 'transfer' && transfer
            ? transfer
            : source === 'import' && imported
              ? imported
              : sample,
    ),
    mode = 'quality',
    pane = 'checks',
    filter = 'all',
    round = 0,
    chosen = null,
    attempt = 1
  const el = (id) => root.querySelector('#' + id)
  function layout() {
    root.innerHTML = `<div class="coding">
   <div class="between heading"><div><div class="eyebrow">${html(report.hardware)} / ${report.reviewPrompt ? report.attempts.filter((a) => a.reviewAt).length + ' paired reviews' : report.attempts.length + ' attempts'}</div>
   <h1>Coding trials</h1><p>Same tasks, fresh workspaces and a separate test runner. Every failed attempt counts.</p></div>
   <div class="row"><button id="loadcoding">Import JSON</button><button class="primary" id="savecoding">Export results ↗</button></div></div>
   <div class="between wrap studybar"><div class="segment">
    ${embedded ? `<a href="#coding/study" aria-current="${report === embedded}">Saved study</a>` : ''}
    <a href="#coding" aria-current="${report === sample}">Five coding tasks</a>
    ${transfer ? `<a href="#coding/transfer" aria-current="${report === transfer}">Gauge regression</a>` : ''}
    ${review ? `<a href="#coding/review" aria-current="${report === review}">Second pass</a>` : ''}
    ${imported ? `<a href="#coding/import" aria-current="${report === imported}">Imported</a>` : ''}
   </div><a href="#guide/evaluate" class="howto">How to use these results ↗</a></div>
   ${report === transfer ? '<p class="transfernote">A separate test on the cache validator from this project. The starting code accepts impossible cache hits. Both clients must repair it without breaking valid reuse.</p>' : ''}
   ${report.reviewPrompt ? '<p class="transfernote">OpenCode reviewed saved Aider drafts without seeing grades. Both stages share a single budget for generated tokens, requests and elapsed time. The two-stage workflow includes the original draft time and the new review time.</p>' : ''}
   <div id="fileerror" role="alert"></div>
   <section class="panel scorecard">
   <div class="between wrap"><div class="wrap selectors"><select aria-label="Filter tasks" id="taskFilter">${opt('all', 'All tasks') + report.tasks.map((t) => opt(t.id, t.title)).join('')}</select>
   <select id="roundFilter" aria-label="Filter attempts">${opt('0', 'All rounds') + Array.from({ length: report.rounds }, (_, i) => opt(i + 1, 'Round ' + (i + 1))).join('')}</select></div>
   <div id="metrics"></div></div>
   <div id="board"></div>
   <div id="finding" aria-live="polite"></div>
   <div id="effects"></div>
   </section>
   <section class="panel patience">
   <div class="limit">
    <div class="between"><label for="deadline">Replay a per-attempt deadline</label><output id="seconds" for="deadline"></output></div>
    <input id="deadline" type="range" min="1" max="${report.policy.seconds}" value="${Math.min(20, report.policy.seconds)}" step="1">
    <div class="between"><small>1 s</small><small>${report.policy.seconds} s</small></div>
    <p id="decision" aria-live="polite"></p>
   </div>
   <div id="deadlines"></div>
   </section>
   <details class="panel protocol costview">
     <summary>Where did the time go?</summary>
     <p>Total client time across the selected attempts. The bars share one scale. The input counts cover every request, including repeated prompts.</p>
     <div class="costkey"><span>Reading input</span><span>Writing output</span><span>Other time</span></div>
     <div id="costs"></div>
     <p>Other time includes startup, tools and transport. Fresh tokens were processed by the model. Reused tokens came from the cache. Time per solve divides all client time, including failed attempts, by the number of correct edits. A high reuse count alone cannot tell you how many seconds you saved. For that, <a href="#lab">compare paired requests</a>.</p>
   </details>
   <div id="case"></div>
   <details class="panel protocol"><summary>How the comparison works</summary>
   <p>${html(report.environment)} · ${html(report.engine)}. Each pairing had a limit of ${count(report.policy.tokens)} generated tokens across ${report.policy.calls} requests and ${report.policy.seconds} seconds per attempt. The clock starts when the CLI launches and ends when it exits. Loading weights and running the grader are outside the clock.</p>
   <p>Each task starts fresh. The first call uses no cached input. Later calls can reuse the same slot. Clients see the issue and may edit the same source files. The public tests are readable. Held-out tests are mounted afterward. The clients cannot run shell commands. Their native prompting and file workflows differ.</p>
   <p>A solve requires an in-scope edit and every test passing. Timeouts, client errors, unfinished edits and budget failures earn zero. Rows sort by solved attempts, tasks passed in every selected round, held-out checks, then median time including failures. Repeated runs with fixed sampling settings measure consistency on the same tasks. They do not expand the set of problems.</p>
   <p>The shortlist starts with the most solves. Among ties, one pairing can rule out another by improving at least one measure without losing ground on any other. We favor more tasks passed every round, less total time and fewer generated tokens. This is the Pareto frontier. Totals include failures. Token counts depend on the tokenizer.</p>
   <ul>${report.clients.map((c) => `<li>${html(c.title)} ${html(c.version)} · ${html(c.mode)}</li>`).join('')}${report.models.map((m) => `<li>${html(m.title)} · ${html(m.variant)}</li>`).join('')}</ul>
   <p>Use the exported JSON for exact prompts, hashes, token counts and candidate files. <a href="#guide/agents">Study harnesses and run a practice task ↗</a></p></details></div>`
    el('savecoding').onclick = () => download(report)
    el('loadcoding').onclick = () => {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = '.json'
      input.onchange = async () => {
        try {
          const f = input.files[0]
          if (!f) return
          if (f.size > 8000000) throw Error('File exceeds 8 MB.')
          const next = validateTrials(JSON.parse((await f.text()).replace(/^\uFEFF/, '')))
          imported = next
          if (location.hash === '#coding/import') coding(root)
          else location.hash = 'coding/import'
        } catch (err) {
          el('fileerror').textContent = err.message
        }
      }
      input.click()
    }
    el('taskFilter').onchange = (e) => {
      filter = e.target.value
      chosen = null
      draw()
    }
    el('roundFilter').onchange = (e) => {
      round = Number(e.target.value)
      chosen = null
      attempt = round || 1
      draw()
    }
    draw()
  }
  function draw() {
    const rows = summarize(report, filter, round)
    const tasks = report.tasks.filter((t) => filter === 'all' || t.id === filter)
    el('metrics').innerHTML = buttons(
      'metric',
      [
        ['quality', 'Checks'],
        ['time', 'Time'],
        ['tokens', 'Output tokens'],
      ],
      mode,
    )
    el('finding').innerHTML = conclusion(rows, tasks.length, pareto(report, filter, round))
    if (report.reviewPrompt) {
      const { pairs, repaired, lost, extraMs } = reviewEffects(rows)
      el('effects').innerHTML = pairs.length
        ? `<p>Of ${pairs.length} matched drafts, <b>${repaired} became correct</b> and <b>${lost} lost a full pass</b>. Review added a median ${secs(extraMs)}. Select a reviewed result to inspect the second edit.</p>`
        : ''
    }
    el('costs').innerHTML = costs(rows)
    function applyDeadline() {
      const seconds = Number(el('deadline').value)
      const values = withinBudget(rows, seconds)
      const high = Math.max(...values.map((v) => v.onTime))
      const top = values.filter((v) => v.onTime === high)
      el('seconds').value = seconds + ' s'
      el('decision').innerHTML = !rows.every((r) => r.complete)
        ? 'Waiting for matched results.'
        : !high
          ? 'No correct edit finished in time.'
          : (top.length > 1
              ? 'Tie between ' + top.length + ' setups.'
              : label(top[0]) + ' finished the most correct edits in time.') +
            ' This replays measured times. It does not rerun the models.'
      el('deadlines').innerHTML =
        `<div class="eyebrow">Complete solutions within budget</div>` +
        values
          .map(
            (v) =>
              `<div class="race"><div>${label(v)}</div><div class="track"><i style="width:${(100 * v.onTime) / v.expected}%"></i></div><b>${v.onTime} / ${v.expected}</b></div>`,
          )
          .join('')
    }
    el('deadline').oninput = applyDeadline
    applyDeadline()
    const grid = rows.map((row, i) =>
      tasks.map((task, j) => {
        const group = row.attempts.filter((a) => a.taskId === task.id)
        const total = group.reduce((n, r) => n + r.total, 0)
        const earned = group.reduce((n, r) => n + r.earned, 0)
        const pct = total ? earned / total : 0
        const value =
          mode === 'quality'
            ? earned + ' / ' + total
            : mode === 'time'
              ? secs(median(group.map((r) => r.wallMs)))
              : count(median(group.map((r) => r.output)) ?? 0)
        return { i, j, row, task, group, pct, value }
      }),
    )
    const cells = grid.flat()
    const ceiling = Math.max(
      1,
      ...cells.map(
        (c) =>
          Number(
            mode === 'time'
              ? median(c.group.map((a) => a.wallMs))
              : median(c.group.map((a) => a.output)),
          ) || 0,
      ),
    )
    if (mode !== 'quality')
      for (const c of cells)
        c.pct = median(c.group.map((a) => (mode === 'time' ? a.wallMs : a.output))) / ceiling
    const selected =
      cells.find((c) => c.group.length && c.i === chosen?.i && c.j === chosen?.j) ||
      cells.find((c) => c.group.length)
    const header =
      mode === 'quality'
        ? 'Tests passed across the selected attempts. Only perfect edits count as solves.'
        : mode === 'time'
          ? 'Median client time including unsuccessful attempts. Lower is faster.'
          : 'Median generated tokens per attempt. All model calls count.'
    el('board').innerHTML =
      `<p>${header} Select any score for evidence.</p><div class="tablewrap"><table class="scoretable"><thead><tr><th>Model / harness</th>${tasks.map((t) => `<th>${taskName(t)}</th>`).join('')}<th>Solved</th><th>Median</th></tr></thead>
   <tbody>${rows
     .map(
       (row, i) => `<tr><td><b>${html(row.model.title)}</b><small>${html(row.client.title)}</small></td>
    ${grid[i].map((c) => `<td>${c.group.length ? `<button data-score="${i}-${c.j}" aria-pressed="${c === selected}" data-tip="${html(c.task.title)} · ${c.group.filter((a) => a.solved).length} solved of ${c.group.length} attempts · Inspect code and tests" class="heat" style="--fill:${Math.round(100 * c.pct)}%">${c.value}</button>` : '—'}</td>`).join('')}
    <td class="solves">${row.solved} / ${row.attempts.length}</td><td>${secs(row.medianMs)}</td></tr>`,
     )
     .join('')}</tbody></table></div>`
    if (selected) {
      chosen = selected
      inspect(selected)
    } else el('case').textContent = 'No recorded attempts for this selection.'
    el('board')
      .querySelectorAll('[data-score]')
      .forEach(
        (b) =>
          (b.onclick = () => {
            const [i, j] = b.dataset.score.split('-').map(Number)
            chosen = grid[i][j]
            attempt = round || 1
            el('board')
              .querySelectorAll('[data-score]')
              .forEach((n) => n.setAttribute('aria-pressed', String(n === b)))
            inspect(chosen)
            el('case').scrollIntoView({
              block: 'nearest',
              behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
            })
          }),
      )
    el('metrics')
      .querySelectorAll('button')
      .forEach(
        (b) =>
          (b.onclick = () => {
            mode = b.dataset.metric
            draw()
          }),
      )
  }
  function inspect({ row, task, group }) {
    const current = group.find((a) => a.round === attempt) || group[0]
    const draft =
      current.reviewAt &&
      report.attempts.find(
        (a) =>
          a.client === 'aider' &&
          a.model === current.model &&
          a.round === current.round &&
          a.taskId === current.taskId,
      )
    el('case').innerHTML =
      `<div class="between wrap evidence"><div><div class="eyebrow">${label(row)}</div><h2>${html(task.title)}</h2></div>
    ${
      group.length > 1
        ? buttons(
            'attempt',
            group.map((g) => [g.round, 'Round ' + g.round]),
            current.round,
          )
        : ''
    }</div>
    <div class="trialgrid"><section class="panel filepanel"><div class="between"><h2>Submitted edit</h2><span class="badge">${current.solved ? 'Solved' : current.status === 'complete' ? 'Failed tests' : html(current.status)}</span></div>
    <details><summary>Read the issue</summary><p>${html(task.prompt)}</p></details>
    ${draft ? `<details open><summary>What the reviewer changed · +${secs(current.wallMs - draft.wallMs)}</summary>${reviewDiff(task, draft, current)}</details><details><summary>Full change against original</summary>${patch(task, current)}</details><details><summary>Reviewer instructions</summary><p>${html(report.reviewPrompt)}</p></details>` : patch(task, current)}</section>
    <section class="panel casepanel"><div class="between wrap"><h2>${current.earned} / ${current.total} checks</h2>
    ${buttons(
      'pane',
      [
        ['checks', 'Tests'],
        ['calls', 'Requests'],
      ],
      pane,
    )}</div>
    <p>${secs(current.wallMs)} · ${current.calls.length} calls · ${count(current.output)} output tokens</p>
    ${
      report === review && current.reviewAt && task.id === 'pool'
        ? '<div class="auditnote"><b>Two follow-up checks failed.</b> The worker kept an abort listener and delayed the next job. These checks were added after grading. <a href="#guide/evaluate">Read the code walkthrough ↗</a></div>'
        : ''
    }
    ${pane === 'checks' ? checks(task, current) : timeline(current)}</section></div>`
    el('case')
      .querySelectorAll('[data-attempt]')
      .forEach(
        (b) =>
          (b.onclick = () => {
            attempt = Number(b.dataset.attempt)
            inspect(chosen)
          }),
      )
    el('case')
      .querySelectorAll('[data-pane]')
      .forEach(
        (b) =>
          (b.onclick = () => {
            pane = b.dataset.pane
            inspect(chosen)
          }),
      )
  }
  layout()
}
