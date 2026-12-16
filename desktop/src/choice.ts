import type { Home, Run } from './types.js'
import { esc, rate, time } from './format.js'
import { isChat, testName, tests } from './prediction.js'
import { appStatus, fileKey, matchesFile } from './matching.js'
import { icon } from './icons.js'

export function checkedRun(h: Home): Run | undefined {
  const {checkRunId, last} = h.setup
  if (!checkRunId) return
  return last?.id === checkRunId ? last : h.history.find(row => row.id === checkRunId)
}

// Only a shortfall against installed capacity warrants switching files.
// For a temporary shortage the next step is a fresh reading of this one.
export function smallerChoice({setup:s, choices, machine:m, smaller}: Home) {
  if (!smaller || choices.selected !== s.model.id || choices.repairEngine || m.busy || m.unavailable || !m.appsKnown ||
      s.blocked !== 'memory' || !(m.ramTotal > 0 && s.ramNeeded + s.reserveRam > m.ramTotal) ||
      m.ramAvailable == null || !(m.ramAvailable > 0 && m.ramAvailable <= m.ramTotal)) return
  if (!smaller.id || smaller.id === s.model.id || !smaller.title || !smaller.quant ||
      !/^[a-f0-9]{64}(?:\.[a-f0-9]{64})*$/.test(smaller.identity) ||
      smaller.identity === fileKey(s.model).identity) return
  return smaller
}

export function otherSetup(h: Home) {
  if (!h.otherSetupId || h.setup.checkRunId) return
  const r = h.history.find(row => row.id === h.otherSetupId)
  if (!r?.verdict || !r.checkLevel || !matchesFile(r,h.setup.model)) return
  if (r.checkLevel === h.choices.level || (isChat(r.checkLevel) && isChat(h.choices.level))) return r
}

// The planner found a tested setup with both files already present. Keep the
// failed answers in view, even if the file on offer has a prior speed sample.
export function localReview(h: Home) {
  const id = h.localReviewId
  if (!id || !h.reviewable || !Object.hasOwn(h.reviewable,id) || h.choices.selected ||
      h.choices.layers != null || h.choices.repairEngine || h.noGoodChat || h.machine.busy ||
      h.setup.blocked || h.setup.checkRunId || !(h.setup.modelBytes || h.setup.runtimeBytes)) return
  const r = h.history.find(run=>run.id===id)
  if (!r?.checkLevel || r.verdict?.reason !== 'failed' || !r.checks.some(c=>!c.passed)) return
  if (r.checkLevel !== h.choices.level && !(isChat(r.checkLevel) && isChat(h.choices.level))) return
  return r
}

export function condition(h: Home, r: Run): string {
  if (h.machine.appsKnown && r.environment?.status === 'stable' &&
      (r.apps.length !== h.machine.apps.length || r.apps.some(app => !h.machine.apps.includes(app)))) {
    return 'Different apps open'
  }
  return {
    match: '', different: 'Different apps open', changed: 'Apps changed during the test',
    driverUnknown: 'Driver unknown', driverChanged: 'Driver changed', unreported: 'Driver not recorded',
    conflict: 'Another workload detected', host: 'System settings changed', missing: 'No app recording',
    device: 'Graphics device unverified during the test',
    unknown: 'Incomplete app readings', noScan: 'Open apps unknown', legacy: 'Apps weren’t tracked',
  }[appStatus(h,r)]
}

// The planner identifies the comparison. The view never guesses a runner-up
// from display names, rounded numbers or the order of the history page.
export function comparison(h: Home) {
  const ids = h.alternative
  const writing = h.setup.last
  const checks = checkedRun(h)
  if (!ids || !checks || !writing || !h.setup.timing || h.choices.selected || h.machine.busy || h.setup.blocked) return
  const other = h.history.find(r=>r.id===ids.writing)
  const proof = h.history.find(r=>r.id===ids.checks)
  if (!other || !proof || proof.identity !== other.identity || proof.checkLevel !== h.choices.level ||
      checks.checkLevel !== h.choices.level || other.decode >= writing.decode || rate(other.decode)===rate(writing.decode)) return
  const name = other.title === writing.title ? other.title + ' ' + other.quant : other.title
  return {name:name.replaceAll(' ','\u00a0'), pair:[{writing,checks},{writing:other,checks:proof}]}
}

export function writingComparison(h: Home): string {
  const match = comparison(h)
  if (!match) return ''
  const task = tests[h.choices.level]
  const job = isChat(h.choices.level) ? task.title + ' chat' :
    h.choices.level === 'json' ? 'JSON extraction' : task.title.toLowerCase()
  const answers = h.choices.level === 'tools' ? 'Tool request checks' : task.title + ' answers'
  const rows = match.pair.map(({writing:r,checks}) => {
    const label = r.checkLevel ? testName(r.checkLevel) : 'Speed test'
    return `<div>
      <button data-action="record" data-id="${esc(r.id)}">
        <span>${esc(r.title)} · ${esc(r.quant)}<small>${label} · <time>${time(r.at)}</time></small></span>
        <strong>${rate(r.decode)} tokens/s</strong>${icon('next')}
      </button>
      ${r.id===checks.id?'':`<button data-action="record" data-id="${esc(checks.id)}">
        <span>${esc(r.title)} · ${answers}<small>${time(checks.at)}</small></span>${icon('next')}</button>`}
    </div>`
  })
  return `<h3>Why this file?</h3>
    <p>Both passed all ${task.count} checks for ${job}. The latest matching writing sample broke the tie.</p>
    <div class="pace-pair">${rows.join('')}</div>
    <p>Each test starts with the same short writing prompt. Gauge saw the same groups of open apps during both samples.</p>`
}
