import type { Grade, Run } from './types.js'
import { duration, esc, rate, time, writing } from './format.js'
import { tests, sampleWarning } from './prediction.js'
import { icon } from './icons.js'

export const grades: Record<Grade, string> = {
  cooking: 'Cooking',
  simmering: 'Simmering',
  cooked: 'Cooked',
  ungraded: 'No verdict',
}

export function totals(r: Run): string {
  if (r.verdict?.reason === 'incomplete') return 'Incomplete record'
  const {expected = 0, passed = 0} = r.verdict ?? {}
  const failed = r.checks.filter(c => !c.passed).length
  const skipped = Math.max(0, expected - r.checks.length)
  if (!skipped) return `${passed} of ${expected} passed`
  return `${passed} passed, ${failed} failed, ${skipped} skipped`
}

export function summary(r: Run): string {
  const v = r.verdict
  if (v?.reason === 'incomplete') return 'The record is incomplete. Run a fresh test for a verdict.'
  if (!v || !v.expected) return 'Answer quality wasn’t tested.'
  const count = totals(r)
  const missed = r.checks.filter(c => !c.passed)
  if (missed.length) {
    const list = new Intl.ListFormat('en').format(missed.map(c => `“${c.name}”`))
    return `${count}. Missed ${list}.`
  }
  return v.passed === v.expected
    ? `All ${v.expected} ${r.checkLevel ? tests[r.checkLevel].title + ' ' : ''}checks passed.`
    : `${count}. The check was incomplete.`
}

function explanation(r: Run): string {
  const warning = sampleWarning(r)
  if (warning) return warning
  const pace = `At this speed a 500-token reply would take about ${writing(r)} after startup.`
  switch (r.verdict?.reason) {
    case 'failed': return summary(r)
    case 'passed': return `It passed all ${r.verdict.expected} checks and started replying within two seconds.`
    case 'late': return `The answers passed. It took ${duration(r.firstMs)} to start replying.`
    case 'firstUnknown': return 'All answers passed. The time to start replying wasn’t recorded.'
    case 'slow': return `The answers passed. ${pace}`
    case 'verySlow': return `${pace} Try a smaller model for conversation.`
    case 'incomplete': return 'There wasn’t enough evidence to judge this reply. Review the details before trying again.'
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
      <summary><span>${esc(c.name)}</span><b>${icon(c.passed ? 'check' : 'close')}${c.passed ? 'Passed' : 'Failed'}</b>${icon('down')}</summary>
      <p>${esc(c.detail)}</p>
    </details>`).join('')}</div>
    ${remaining && r.verdict?.reason === 'failed' ? `<p class="note">${remaining} more ${remaining === 1 ? 'check was' : 'checks were'} skipped after two misses.</p>` : ''}`
}

export function result(r: Run, previousFailure?: Run): string {
  const verdict = r.verdict
  const unresolved = previousFailure?.checkLevel && verdict &&
    (previousFailure.verdict?.expected ?? 0) > verdict.expected &&
    (verdict.grade === 'cooking' || verdict.grade === 'simmering') ? previousFailure : undefined
  const negative = verdict?.grade === 'cooked' || !!unresolved
  const speedOnly = !r.checks.length && !r.checkLevel
  const title = speedOnly ? rate(r.decode) + ' tokens/s' : grades[verdict?.grade ?? 'ungraded']
  const label = r.checkLevel ? tests[r.checkLevel].title + ' chat test' : 'Writing speed'
  const reply = rate(r.decode) + ' tokens/s'
  return `<section class="result">
    <button class="link" data-action="home">${icon('back')}Home</button>
    <div class="result-body">
      <div>
        <p class="kicker">${esc(r.title)} · ${label}</p>
        <h1>${unresolved ? 'More to check' : title}</h1>
        <p class="reason">${unresolved
          ? `This test passed. A previous ${tests[unresolved.checkLevel!].title} test failed. Run it again to check the missing answers.`
          : esc(explanation(r))}</p>
        ${unresolved ? `<button class="link" data-action="record" data-id="${esc(unresolved.id)}">See the earlier failure ${icon('next')}</button>` : ''}
        <p class="note">Saved ${time(r.at)}. The model is unloaded.</p>
        <div class="actions">
          ${negative ? '<button class="primary" data-action="reset">Check alternatives</button>' : ''}
          <button class="${negative ? 'link' : 'primary'}" data-action="chat">${negative ? 'Try it in chat' : 'Use this model'}</button>
          <button class="link" data-action="record">Test details ${icon('next')}</button>
        </div>
      </div>
      <div>
        <div class="pace">
          <div><span>First token</span><strong>${duration(r.firstMs)}</strong></div>
          <div><span>Writing</span><strong>${reply}</strong></div>
        </div>
        ${sampleWarning(r) || speedOnly || ['slow','verySlow'].includes(verdict?.reason ?? '') ? '' :
          `<p class="note">About ${writing(r)} to write 500 tokens after startup.</p>`}
        ${r.hasTrace ? `<button class="link" data-action="replay">${icon('play')}Replay writing test</button>` : ''}
        ${r.checks.length ? `<div class="checks-label">
          <h2>Answer checks</h2><span>${duration(r.checkMs ?? null)}</span></div>${checkList(r)}` : ''}
      </div>
    </div>
  </section>`
}
