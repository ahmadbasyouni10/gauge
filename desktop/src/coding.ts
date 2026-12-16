import type { Attempt, Comparison, Pairing, Repair } from './coding-types.js'
import type { Machine } from './types.js'
import { duration, esc, number, time } from './format.js'
import { icon } from './icons.js'
import { rows, sheet } from './panels.js'
import { grades } from './results.js'

export const pick = (c: Comparison): Pairing | undefined =>
  c.advice.pick === null ? undefined : c.report.study.rows[c.advice.pick]

const phrases: Record<string, string> = {
  intervals: 'overlapping times', lru: 'cache expiry', pages: 'pagination',
  pool: 'queue cancellation', csv: 'streamed CSV',
}

function outcome(o: Attempt): string {
  switch (o.status) {
    case 'timeout': return 'Time limit'
    case 'budget': return 'Output or call limit'
    case 'truncated': return 'Cut off'
    case 'out of scope': return 'Other files changed'
    case 'incomplete tests': return 'Couldn’t run the checks'
    case 'missing file': return 'Missing file'
    case 'complete': return !o.edited ? 'No change' : o.solved ? 'Solved' : 'Missed'
    default: return 'No result'
  }
}

function reason(c: Comparison): string {
  const {study} = c.report
  const best = pick(c)
  if (!best) {
    if (!c.advice.sameDriver) return 'The graphics driver changed or could not be verified. Repeat the comparison before choosing a setup.'
    if (study.rows.every(r => r.solved === 0)) return 'No pairing solved a repair. Select a pair to see which checks it missed.'
    const [first,second] = c.advice.order.map(i => study.rows[i])
    if (first && second && first.reliable === second.reliable && first.solved === second.solved) {
      if (!c.advice.sameApps) return 'The top two pairs tied on repairs and attempts solved. The time comparison needs the same app groups.'
      if (first.wallMs === second.wallMs) return 'The top two pairs tied on repairs, attempts solved and total time.'
    }
    return 'Gauge can’t confirm this comparison still applies here. Select a pair to review the recorded setup.'
  }
  const missed = study.tasks.filter(t => !best.outcomes.some(o => o.taskId === t.id && o.solved))
  if (best.solved === best.attempts) return 'Every repair passed every time. Check the proposed change in your own project before keeping it.'
  if (missed.length > 0 && missed.length <= 2) {
    const names = new Intl.ListFormat('en').format(missed.map(t => phrases[t.id] ?? t.title))
    return `It missed ${names} every time. Review each change.`
  }
  return 'Some attempts failed. Review each change and run your own tests.'
}

function linkToRuns(row: Pairing, index: number, tasks: Repair[], selected: boolean): string {
  // Each mark is an actual attempt. Group by task so mixed outcomes are visible.
  const trace = tasks.map(task =>
    `<span>${row.outcomes.filter(o => o.taskId === task.id)
      .map(o => `<i class="${o.solved ? 'solved' : 'miss'}"></i>`).join('')}</span>`
  ).join('')
  return `<button class="pair-line" data-action="attempts" data-value="${index}" ${selected ? 'aria-current="true"' : ''}>
    <strong>${esc(row.title)} <small>${esc(row.quant)}</small></strong>
    <span class="client">${esc(row.client.title)}</span>
    <span class="tally">${row.attempts / tasks.length <= 4 ? `<span class="attempt-marks" aria-hidden="true">${trace}</span>` : ''}
      <span class="sr">Solved every round </span>${row.reliable}/${tasks.length}</span>
    <span class="solves"><span class="sr">Attempts solved </span>${row.solved}/${row.attempts}</span>
    <span class="typical"><span class="sr">Median time </span>${duration(row.medianMs)}</span>
    ${icon('next')}</button>`
}

function next(c: Comparison) {
  if (!pick(c)) return '<button class="primary" data-action="method">How it was tested</button>'
  return `${c.clients && !c.blocked
      ? '<button class="primary" data-action="edit">Try one repair</button>'
      : `<button class="primary" data-action="attempts" data-value="${c.advice.pick}">Review the repairs</button>`}
    <button class="link" data-action="method">How it was tested ${icon('next')}</button>`
}

function conditions(c: Comparison, now: Machine): string {
  const saved = c.report.local.machine
  if (c.blocked) return c.blocked
  if (c.advice.sameApps) return ''
  if (now.unavailable || !now.appsKnown) return 'Couldn’t check which apps are open now. Times may differ.'
  if (saved.unavailable || !saved.appsKnown) return 'No reliable app reading for this study. Times may differ.'
  return 'Open apps changed since this study. Times may differ.'
}

export function coding(c: Comparison, now: Machine): string {
  const {study} = c.report
  const {pick: index, order, grades: verdicts} = c.advice
  const best = pick(c)
  const attempts = study.rows.reduce((n, row) => n + row.attempts, 0)
  const size = study.tasks.length
  const times = study.rounds === 2 ? 'twice' : `all ${study.rounds} times`
  const repeats = study.rounds === 2 ? 'Solved twice' : 'Every round'
  const solved = best && index !== null ? `<strong>${best.reliable} of ${size} repairs solved ${times}</strong>
    <p>${esc(reason(c))}</p>
    <p class="note unattended">${grades[verdicts[index]!]} for unattended work. ${best.solved} of ${best.attempts} attempts passed.</p>`
    : `<p>${esc(reason(c))}</p>`
  const message = conditions(c,now)
  return `<section class="coding">
    <div class="return">
      <button class="link" data-action="home">${icon('back')}Home</button>
      <span>Measured here<span class="stamp-dot"> · </span><time>${time(study.at)}</time></span>
    </div>
    <div class="pick">
      <div>
        <p id="repair-scope" class="kicker">Small JavaScript repairs${best ? ` · ${esc(best.quant)}` : ''}</p>
        <h1 aria-describedby="repair-scope">${best ? `${esc(best.title)}<br><span>with ${esc(best.client.title)}</span>` : 'No clear pick'}</h1>
      </div>
      <div class="trade">${solved}${message ? `<p class="note">${esc(message)}</p>` : ''}</div>
      <div class="actions">${next(c)}</div>
    </div>
    <section class="ranking" aria-label="Results by model and coding tool">
      <div class="pair-line" aria-hidden="true">
        <span>Model<span class="column-wide"> file</span><span class="column-small"> &amp; tool</span></span><span class="client">Coding tool</span>
        <span class="tally">${repeats}</span><span class="solves">Passes</span><span class="typical">Median time</span>
      </div>
      ${order.map(i => linkToRuns(study.rows[i]!, i, study.tasks, i === index)).join('')}
    </section>
    <p class="note comparison-foot">${attempts} attempts. <span class="column-wide">${study.rounds <= 4 ? '<span class="mark-key">Filled marks are solved attempts. </span>' : ''}Times include misses. </span>Select a pair for the checks.</p>
  </section>`
}

function detail(task: Repair, attempt: Attempt): string {
  const graded = attempt.status === 'complete'
  const interrupted = attempt.interruptedMs
  const requests = interrupted == null
    ? `${attempt.calls} ${attempt.calls === 1 ? 'call' : 'calls'} · ${number(attempt.output)} output tokens`
    : (attempt.calls
      ? `${attempt.calls} completed ${attempt.calls === 1 ? 'call' : 'calls'} · ${number(attempt.output)} output tokens before interruption. `
      : '') + `One call interrupted after ${duration(interrupted)}. Its token count is unknown.`
  return `<div class="attempt"><span>Try ${attempt.round} · <span${attempt.solved ? '' : ' class="loss"'}>${outcome(attempt)}</span></span><span>${duration(attempt.wallMs)}${interrupted == null ? '' : ' total'}</span></div>
    ${graded ? `<p>${attempt.publicPassed}/${task.publicTotal} visible checks · ${attempt.hiddenPassed}/${task.hiddenTotal} hidden</p>` : ''}
    <p>${time(attempt.at)} · ${requests}</p>`
}

export function attempts(c: Comparison, index: number) {
  const {study} = c.report
  const row = study.rows[index]
  if (!row) return
  const checks = study.tasks.map(t => {
    const runs = row.outcomes.filter(o => o.taskId === t.id)
    const n = runs.filter(o => o.solved).length
    return `<details${n < runs.length ? ' class="missed"' : ''}>
      <summary><span>${esc(t.title)}</span><b>${n}/${runs.length}</b>${icon('down')}</summary>
      ${runs.map(o => detail(t,o)).join('')}
      </details>`
  }).join('')
  sheet(row.client.title + ' · ' + row.title + ' ' + row.quant, `
    <p>${row.solved} of ${row.attempts} attempts solved. ${row.reliable} of ${study.tasks.length} repairs passed in every round.</p>
    <div class="checks repairs">${checks}</div>
    <p>Each tool can see the starter files and some tests. The grader runs more tests after it submits. One miss or an unchanged file costs the attempt.</p>
    <div class="record-actions timing">
      <h3>Measured setup</h3>
      <button class="link" data-action="ticket" data-value="${index}">Kitchen ticket ${icon('next')}</button>
    </div>
    ${rows([
      ['Measured', time(study.at)], ['File', row.quant], [row.client.title, row.client.version],
      ['Mode', row.client.mode], ['Runtime', study.engine], ['GPU layers', String(row.layers)],
      ...(row.cpuExperts ? [['Layers with CPU experts', String(row.cpuExperts)] as [string,string]] : []),
      ['All attempts', duration(row.wallMs)], ['Time spent on misses', duration(row.outcomes.reduce((ms,o) => ms + (o.solved ? 0 : o.wallMs), 0))],
    ])}
    <details><summary>Model file SHA-256</summary><p class="hash">${esc(row.identity).split('.').join('<br>')}</p></details>`)
}

export function method(c: Comparison) {
  const {study, local} = c.report
  const {policy} = study
  sheet('How it was tested', `<p>${study.tasks.length} JavaScript repairs, ${study.rounds} rounds. Each tool got the same starting files and limits. The order reversed between rounds.</p>
    <p>First compare repairs that passed every round. Then count all solved attempts. If those tie, shorter total time wins only when the same kinds of apps are open.</p>
    <p>Median time includes mistakes, retries and tool use. Loading the model and grading the change happen outside that clock.</p>
    <h3>Unattended use</h3>
    <p>One failed attempt means Cooked. Perfect runs earn Cooking up to 60 seconds median time and Simmering above that. These results apply to this small set of tasks.</p>
    <h3>Test conditions</h3>
    <p>${esc(study.hardware)}</p>
    ${rows([
      ['Measured here', time(study.at)], ['System', study.environment], ['Runtime', local.build],
      ['Open apps', local.machine.apps.join(', ') || (local.machine.appsKnown ? 'None recognized' : 'Not confirmed')],
      ['CPU threads', String(local.threads)], ['Context', number(study.context) + ' tokens'], ['Cache', study.cache],
      ...(local.workingSetMiB == null ? [] : [['Server memory limit', number(local.workingSetMiB / 1024) + ' GiB'] as [string,string]]),
      ['Per attempt', `${policy.calls} calls · ${policy.seconds} s`], ['Output limit', number(policy.tokens) + ' tokens'],
      ['Sampling', `Temperature ${policy.temperature} · Seed ${policy.seed}`],
    ])}
    <details><summary>Report and protocol SHA-256</summary><p class="hash">${esc(local.sha256)}</p><p class="hash">${esc(local.protocol)}</p></details>
    <h3>Try an edit</h3>
    <p>${c.clients ? 'Use Try one repair when the setup is available. Review the suggestion before using it.' :
      'This window can review results. To suggest a change, open Gauge with the isolated clients from your study. See coding/INSTALL.md in the Gauge repository.'}</p>`)
}
