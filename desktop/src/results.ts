import type { Grade, Run, Task } from './types.js'
import { duration, esc, rate, size, time, writing } from './format.js'
import { isChat, question, testName, tests, sampleWarning } from './prediction.js'
import { prompt } from './questions.js'
import { icon } from './icons.js'
import { logo } from './logos.js'
import { speedStrip } from './strip.js'

export const grades: Record<Grade, string> = {
  cooking: 'Cooking',
  simmering: 'Simmering',
  cooked: 'Cooked',
  ungraded: 'No verdict',
}

/** The names are a joke. This says what they mean. */
function plainly(r: Run): string {
  const v = r.verdict
  if (v?.grade === 'cooking') return 'Works well'
  if (v?.grade === 'simmering') return 'Right, but slow'
  if (v?.grade === 'cooked') return v.reason === 'failed' ? 'Got answers wrong' : 'Too slow'
  return ''
}

export function tryLabel(task: Exclude<Task,'tools'>): string {
  return {json:'Try JSON in chat', math:'Try arithmetic in chat', recall:'Try lookup in chat'}[task]
}

export function totals(r: Run): string {
  if (r.verdict?.reason === 'incomplete') return 'Incomplete record'
  const {expected = 0, passed = 0} = r.verdict ?? {}
  const failed = r.checks.filter(c => !c.passed).length
  const skipped = Math.max(0, expected - r.checks.length)
  if (!skipped) return `${passed} of ${expected} passed`
  return `${passed} passed, ${failed} failed, ${skipped} skipped`
}

function missedNames(r: Run) {
  return new Intl.ListFormat('en').format(r.checks.filter(c=>!c.passed).map(c=>`“${question(c.name)}”`))
}

export function chatFailure(r: Run, fromResult = false) {
  if (!r.checkLevel) return ''
  const missed = missedNames(r)
  const label = fromResult ? 'See the chat result' : testName(r.checkLevel)
  return `<button class="link missed-record" data-action="record" data-id="${esc(r.id)}">
    <span>${label} · <time>${time(r.at)}</time>${missed ? `<span>Missed ${esc(missed)}.</span>` : ''}</span>${icon('next')}</button>`
}

export function summary(r: Run): string {
  const v = r.verdict
  if (v?.reason === 'incomplete') return 'The record is incomplete. Run a fresh test for a verdict.'
  if (!v || !v.expected) return 'Answer quality wasn’t tested.'
  const count = totals(r)
  const missed = missedNames(r)
  if (missed) return `${count}. Missed ${missed}.`
  return v.passed === v.expected
    ? `All ${v.expected} ${r.checkLevel && isChat(r.checkLevel) ? tests[r.checkLevel].title + ' ' : ''}checks passed.`
    : `${count}. The check was incomplete.`
}

function explanation(r: Run): string {
  const warning = sampleWarning(r)
  if (warning) return r.verdict?.reason === 'failed' || (r.environment?.status === 'device' && r.checkLevel) ? `${summary(r)} ${warning}` : warning
  const pace = `At this speed a 500-token reply would take about ${writing(r)} after startup.`
  switch (r.verdict?.reason) {
    case 'failed': return summary(r)
    case 'passed': case 'late': case 'firstUnknown': {
      const start = r.firstMs == null ? 'When the reply started wasn’t recorded.' : `The reply started after ${duration(r.firstMs)}.`
      return `All ${r.verdict.expected} checks passed. ${start}`
    }
    case 'slow': return `The answers passed. ${pace}`
    case 'verySlow': return `${pace} Try a smaller model.`
    case 'incomplete': return 'The test record is incomplete. Check the details before testing again.'
    case 'placement': return 'The model loaded differently from the plan. Check the recorded setup before trying again.'
    default: return `${pace} This test only measured speed.`
  }
}

export function checkList(r: Run): string {
  if (r.verdict?.reason === 'incomplete') return '<p>Gauge couldn’t verify the full test. These answers don’t count toward a recommendation.</p>'
  if (!r.checks.length) return '<p>This test only measured speed. Answer quality is unknown.</p>'
  const remaining = Math.max(0,(r.verdict?.expected ?? 0)-r.checks.length)
  return `<div class="checks">${r.checks.map(c => `
    <details ${c.passed ? '' : 'class="missed" open'}>
      <summary><span>${esc(question(c.name))}</span><b>${icon(c.passed ? 'check' : 'close')}${c.passed ? 'Passed' : 'Failed'}</b>${icon('down')}</summary>
      ${prompt(c.name) ? `<p class="asked">“${esc(prompt(c.name))}”</p>` : ''}<p>${esc(c.detail)}</p>
    </details>`).join('')}</div>
    ${remaining && r.verdict?.reason === 'failed' ? `<p class="note">${remaining} more ${remaining === 1 ? 'check was' : 'checks were'} skipped after ${r.checks.length - r.verdict.passed} misses.</p>` : ''}`
}

function recordedTime(at: number) {
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return 'Date missing'
  const stamp = date.toISOString()
  return `<time datetime="${stamp}">${stamp.slice(0,-1).replace('T',' ')} UTC</time>`
}

/** One cell for every question the test planned to ask. */
export function answerCells(r: Run) {
  const asked = r.verdict?.reason === 'incomplete' ? 0 : r.verdict?.expected ?? 0
  if (!asked) return ''
  return `<span class="answer-cells" aria-hidden="true">${Array.from({length:asked},(_,i) => `<i ${r.checks[i]?.passed ? 'data-on' : ''}></i>`).join('')}</span>`
}

export function result(r: Run, previousFailure?: Run, localCopyBytes = 0, history: Run[] = []): string {
  const verdict = r.verdict
  const passed = verdict?.grade === 'cooking' || verdict?.grade === 'simmering'
  const task = r.checkLevel && !isChat(r.checkLevel) ? r.checkLevel : undefined
  const tools = task === 'tools'
  const negative = verdict?.grade === 'cooked'
  const earlier = previousFailure?.checkLevel
  const chatMiss = task && earlier && isChat(earlier) ? tests[earlier].title : undefined
  const missedLevel = passed && earlier && !chatMiss ? earlier : undefined
  const clockConflict = missedLevel && previousFailure && previousFailure.at >= r.at
  const retest = missedLevel ?? (verdict?.grade === 'ungraded' ? r.checkLevel : undefined)
  const chatLabel = task && !tools && passed ? tryLabel(task)
    : passed && !missedLevel ? 'Open chat' : 'Try it in chat'
  const speedOnly = !r.checks.length && !r.checkLevel
  const title = speedOnly ? rate(r.decode) + ' tokens/s'
    : chatMiss && passed && task ? `${tests[task].title} passed`
    : clockConflict ? 'Check the test dates'
    : missedLevel ? `${tests[missedLevel].title} needs a retest`
    : grades[verdict?.grade ?? 'ungraded']
  const label = r.checkLevel ? testName(r.checkLevel) : 'Writing speed'
  const reply = rate(r.decode) + ' tokens/s'
  return `<section class="result">
    <div class="result-body">
      <div class="panel verdict">
        <div class="verdict-head">${logo(r.title,'l')}<div><p class="kicker">${esc(r.title)} · ${esc(r.quant)} · ${label}</p>
        <h1>${title}</h1>${r.verdict && title === grades[r.verdict.grade] && plainly(r) ? `<p class="plainly">${plainly(r)}</p>` : ''}</div>
          ${answerCells(r)}</div>
        <p class="reason">${chatMiss && task
          ? `${esc(explanation(r))} The ${chatMiss} chat test failed.`
          : missedLevel
          ? (clockConflict
            ? (previousFailure.at === r.at ? 'The pass and failure have the same time.' : 'The failure is dated later than this pass.') + ' Check the computer clock before retesting.'
            : `This test passed, but the earlier ${tests[missedLevel].title} test failed. Repeat it to check the missed answers.`)
          : esc(explanation(r))}</p>
        ${previousFailure && chatMiss ? chatFailure(previousFailure,true) : previousFailure && missedLevel
          ? `<button class="link" data-action="record" data-id="${esc(previousFailure.id)}">${clockConflict ? 'See the failed test' : 'See the earlier failure'} ${icon('next')}</button>` : ''}
        ${tools ? '<p class="note">No tools ran. The built-in chat only returns text.</p>' : ''}
        <p class="note">${clockConflict
          ? `<span class="test-times"><span>Pass</span>${recordedTime(r.at)}<span>Fail</span>${recordedTime(previousFailure.at)}</span>`
          : `Measured ${time(r.at)}. `}The model has stopped.</p>
        ${localCopyBytes && !tools ? `<p class="note">Opening chat uses a new ${size(localCopyBytes)} temporary local copy.</p>` : ''}
        <div class="actions">
          ${negative ? '<button class="primary" data-action="reset">Check alternatives</button>' : ''}
          ${retest ? `<button class="primary" data-action="retest" data-value="${retest}">Set up the ${tests[retest].title} test again</button>` : ''}
          ${tools
            ? (passed && !retest ? '<button class="primary" data-action="harnesses">Browse coding tools</button>' : '')
            : `<button class="${negative || retest ? 'link' : 'primary'}" data-action="chat">${chatLabel}</button>`}
          <button class="link" data-action="record">Test details ${icon('next')}</button>
        </div>
      </div>
      <div class="panel reading">
        <div class="pace">
          <div><span>Reply starts after</span><strong>${duration(r.firstMs)}</strong></div>
          <div><span>Writing</span><strong>${reply}</strong></div>
        </div>
        ${sampleWarning(r) || speedOnly || ['slow','verySlow'].includes(verdict?.reason ?? '') ? '' :
          `<p class="note">A long answer (500 tokens) takes about ${writing(r)} to write.</p>`}
        ${speedStrip(r,history)}
        <div class="app-space">
          ${r.hasTrace ? `<button class="link" data-action="replay">${icon('play')}Replay writing test</button>` : ''}
          ${r.checkLevel && r.environment ? `<button class="link" data-action="conditions" data-id="${esc(r.id)}" aria-haspopup="dialog">How open apps affect speed ${icon('next')}</button>` : ''}
        </div>
      </div>
        ${r.checks.length ? `<div class="panel answers"><div class="checks-label">
          <h2>Answer checks</h2><span>${duration(r.checkMs ?? null)}</span></div>${checkList(r)}</div>` : ''}
    </div>
  </section>`
}
