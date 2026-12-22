import type { Home, Run } from './types.js'
import type { Job, Status } from './bridge.js'
import { allowance, blocked, device, esc, fileSize, findGpu, graphicsBlocked, number, rate, reason, shortfall, size, testDevice, time, transfer, writing } from './format.js'
import { icon } from './icons.js'
import { liveView } from './live.js'
import { chatFailure, grades, summary, tryLabel } from './results.js'
import { changes, estimate, isChat, loadWarning, sampleWarning, tasks, testName, tests } from './prediction.js'
import { instrument } from './instrument.js'
import { day, importedSpeed, olderIndex } from './explore-data.js'
import { checkedRun, comparison, condition, localReview, otherSetup, smallerChoice } from './choice.js'

export function header(light: boolean, busy: boolean, coding = false, view = 'home'): string {
  const title = light ? 'Use dark theme' : 'Use light theme'
  return `<div class="brand">${icon('gauge')}<span>Gauge</span></div><nav aria-label="Tools">
    ${view==='explore' || view==='board' ? `<button class="link" data-action="home">${icon('back')} Home</button>` :
      view==='home' ? `<button class="link" data-action="explore">Explore</button>
        <button class="link" data-action="board" ${busy ? 'disabled' : ''}>Results</button>` : ''}
    ${coding ? `<button class="link" data-action="coding" ${busy ? 'disabled' : ''}>Coding</button>` : ''}
    <button class="icon-only" data-action="history" aria-label="Test history" title="Test history" ${busy ? 'disabled' : ''}>${icon('clock')}</button>
    <button class="icon-only" aria-label="${title}" title="${title}" data-action="theme">${icon(light ? 'moon' : 'sun')}</button>
  </nav>`
}

function preferences(h: Home, offerAlternatives: boolean): string {
  const c = h.choices
  return `<div class="preferences">
    <h2 id="priority-label">How should Gauge choose?</h2>
    <div class="segments" role="group" aria-labelledby="priority-label" aria-describedby="priority-note">
      ${Object.entries({balanced:'Balanced', speed:'Speed', quality:'Quality', quiet:'Quiet'}).map(([value,label]) =>
        `<button data-action="priority" data-value="${value}" aria-pressed="${c.priority === value}">${label}</button>`
      ).join('')}
    </div>
    <p id="priority-note">${({
      balanced: 'Prefers models on disk, a quick start and fast replies.',
      speed: 'Prefers faster replies. Without a speed test, Gauge tries a small file.',
      quality: isChat(c.level) ? 'Favors files that passed more chat checks. Ties favor larger files.' :
        'Tries a larger file if checks tie. Size alone can’t prove quality.',
      quiet: `Uses up to ${h.setup.threads} processor ${h.setup.threads === 1 ? 'thread' : 'threads'}. Fan noise can still vary.`,
    })[c.priority]}</p>
    <div class="app-space">
      <label class="check"><input type="checkbox" data-action="reserve" ${c.reserve ? 'checked' : ''}><span>Reserve more memory for apps</span></label>
      <button class="link" data-action="open-apps" aria-haspopup="dialog">Compare open apps ${icon('next')}</button>
    </div>
    ${c.selected && !offerAlternatives ? '<button class="link" data-action="reset">Let Gauge choose</button>' : ''}
  </div>`
}

function purpose(h: Home) {
  const level = h.choices.level
  return `<div class="job">
    <label for="task">What should the model do?</label>
    <div class="select-control">
      <select id="task">
        <option value="chat" ${isChat(level) ? 'selected' : ''}>Chat</option>
        ${tasks.map(t => `<option value="${t}" ${level === t ? 'selected' : ''}>${tests[t].title}</option>`).join('')}
      </select>${icon('down')}
    </div>
  </div>`
}

export function installedLabel(h: Home) {
  const {last, checkRunId} = h.setup
  return last && importedSpeed(last) && !checkRunId && !h.otherSetupId
    ? 'On disk · Imported speed test' : transfer(h.setup)
}

export function evidence(h: Home, next: boolean, describedRun?: string): string {
  const proof = checkedRun(h)
  const latest = h.setup.last
  const r = proof ?? latest
  const level = h.choices.level
  const detail = !isChat(level) && !h.setup.checkRunId ? `<p class="job-note">${tests[level].detail}</p>` : ''
  if (!r && next) return `${detail}<div class="unmeasured">
    <button class="link" data-action="history">Review past tests ${icon('next')}</button></div>`
  if (!r) {
    return detail || `<div class="unmeasured"><p>Gauge times a short reply and checks ${tests[level].count} answers. It unloads the model afterward.</p></div>`
  }
  const differences = changes(h.setup,r,h.machine)
  const changed = differences.length
  const moved = differences.includes('device') || differences.includes('processor')
  const split = h.setup.timing && proof && latest && proof.id !== latest.id
  const earlier = !split && h.setup.last && h.setup.last.at > r.at ? 'Earlier ' : ''
  const imported = importedSpeed(r)
  const source = (imported || moved) && testDevice(r)
  const label = imported ? 'Imported speed test' : !h.setup.runtimeId
    ? r.checkLevel ? `Earlier ${testName(r.checkLevel)}` : 'Earlier speed test'
    : changed ? (r.checkLevel ? `${testName(r.checkLevel)} · Same file, different settings` : 'Same file, different settings')
    : r.checkLevel ? `${earlier}${testName(r.checkLevel)}` : 'Last speed test'
  const context = !changed && r.environment && condition(h,r)
  const conditions = context ? ' · ' + context : ''
  const record = h.noGoodChat ? `${esc(r.title)} · ${esc(r.quant)} · ${label}` : label
  const verdict = r.verdict && !changed && r.id === h.setup.checkRunId && !(h.chatFailureId && r.verdict.grade === 'cooking')
    ? grades[r.verdict.grade] + '<span class="separator"> · </span>' : ''
  const stamp = `${record}${source ? ' · '+esc(source) : ''}<span class="separator"> · </span><time>${time(r.at, !r.checkLevel && !imported)}</time>${conditions}`
  const pace = `${rate(r.decode)} tokens/s`
  const warning = sampleWarning(r)
  if (split) {
    const source = latest.checkLevel ? `Writing sample from ${tests[latest.checkLevel].title}` : 'Writing sample'
    return `<button class="evidence brief" data-action="record" data-id="${esc(proof.id)}">
      <span><span>${stamp}</span><span>${esc(summary(proof))}</span></span>${icon('next')}</button>
      <button class="evidence brief" data-action="record" data-id="${esc(latest.id)}">
        <span><span>${source}<span class="separator"> · </span><time>${time(latest.at)}</time></span>
        <span><b>${rate(latest.decode)} tokens/s</b> · About ${writing(latest)} for 500 tokens</span></span>${icon('next')}</button>`
  }
  const other = !proof && r.checkLevel && !(isChat(level) && isChat(r.checkLevel)) && r.checkLevel !== level
  const finding = imported ? 'This test didn’t check answers.' :
    !other || r.id === h.chatFailureId ? summary(r) :
    changed ? 'The selected task hasn’t been checked with these settings.' :
    `${isChat(level)?'Chat':tests[level].title} answers haven’t been checked for this setup.`
  if (detail && !h.noGoodChat && !warning) {
    return `${detail}<button class="evidence brief" data-action="record" data-id="${esc(r.id)}">
      <span><span>${stamp}</span><span><b>${pace}</b> · ${esc(finding)}</span></span>
      ${icon('next')}</button>`
  }
  const described = r.id === describedRun || (!isChat(level) && r.checkLevel === level &&
    !h.noGoodChat && r.id === h.setup.checkRunId && (r.verdict?.grade === 'cooking' || r.verdict?.grade === 'simmering'))
  return `${detail}<button class="evidence" data-action="record" data-id="${esc(r.id)}">
    <span>
      <span>${stamp}</span>
      <strong>${verdict}<span>${pace}</span></strong>
      ${imported || (moved && !warning) ? '' : `<span>${warning ?? `About ${writing(r)} to write 500 tokens after startup.`}</span>`}
      ${described ? '' : `<span>${esc(finding)}</span>`}
    </span>
    ${icon('next')}</button>`
}

function existingCopy(r: Run) {
  if (!r.checkLevel) return ''
  return `<button class="evidence brief" data-action="record" data-id="${esc(r.id)}">
    <span>
      <b>${esc(r.title)} · ${esc(r.quant)}</b>
      <span class="saved-test">Already downloaded<span class="separator"> · </span><span>${esc(testName(r.checkLevel))}</span><span class="separator"> · </span><time>${time(r.at)}</time></span>
      <span>${esc(summary(r))}</span>
    </span>${icon('next')}</button>`
}

function priorAnswers(r: Run, split: string) {
  if (!r.checkLevel) return ''
  const on = testDevice(r)
  return `<button class="evidence brief" data-action="record" data-id="${esc(r.id)}">
    <span>
      <b>Same file, different setup${on ? ' · '+esc(on) : ''}${split ? ' · '+split : ''}</b>
      <span>${testName(r.checkLevel)}<span class="separator"> · </span><time>${time(r.at)}</time></span>
      <span>${esc(summary(r))}</span>
    </span>${icon('next')}</button>`
}

function earlierChoice(r: Run, title: string) {
  const file = r.title === title ? `Your saved copy (${r.quant})` : r.title
  const missed = r.checks.filter(c=>!c.passed).length
  return `${file} missed ${missed} ${missed === 1 ? 'check' : 'checks'}.`
}

function reviewLink(local: Run, title: string) {
  const label = local.title === title ? `${local.title} · ${local.quant}` : local.title
  return `<button class="link on-disk" data-action="local-review" data-id="${esc(local.id)}">Review ${esc(label)} on disk ${icon('next')}</button>`
}

function capacityReason({setup, machine}: Home) {
  const budget = setup.ramNeeded + setup.reserveRam
  const needed = size(budget)
  const total = size(machine.ramTotal)
  const system = machine.platform==='linux' ? 'Linux' : machine.platform==='windows' ? 'Windows' :
    machine.platform==='macos' ? 'macOS' : 'Your system'
  return needed === total ? `With room for other apps, this setup exceeds the ${total} total by ${shortfall(budget-machine.ramTotal)}.`
    : `This setup needs about ${needed} with room for other apps. ${system} reports ${total} in total.`
}

function unavailable(h: Home): string {
  switch (h.setup.blocked) {
    case 'disk': return 'Disk space was low'
    case 'diskUnknown': return 'Free disk space was unknown'
    case 'gpu': {
      const total = findGpu(h.machine,h.setup)?.total
      return total && h.setup.gpuNeeded + h.setup.reserveGpu > total ? 'Exceeds graphics memory' : 'Graphics memory was low'
    }
    case 'memory':
      if (h.machine.ramTotal>0 && h.setup.ramNeeded + h.setup.reserveRam>h.machine.ramTotal)
        return h.machine.unified ? 'Exceeds shared memory' : 'Exceeds system memory'
      return h.machine.unified ? 'Shared memory was low' : 'System memory was low'
    case 'memoryUnknown': return 'Free memory was unknown'
    case 'apps': return 'Open apps changed'
    case 'appsUnknown': return 'App check unavailable'
    case 'appsRestored': return 'App check restored'
    case 'placement': return 'Hardware changed'
    case 'sensor': return 'Hardware reading lost'
    case 'cpuPackage': case 'runtimeUnavailable': case 'repairBlocked': return 'Engine unavailable'
    default: return 'Can’t test this setup'
  }
}

export function recommendation(h: Home, repeat?:string): string {
  const s = h.setup
  const smaller = smallerChoice(h)
  const error = blocked(h)
  const warning = loadWarning(h)
  const modelConflict = s.blocked === 'modelCopy'
  const engineConflict = s.blocked === 'runtimeCopy'
  const canSwitch = !h.machine.busy && (graphicsBlocked(s.blocked) || (s.blocked === 'vcRuntime' && s.graphicsIssue === 'vcRuntime'))
  const repair = h.choices.repairEngine && s.alternateEngine && s.runtimeBytes > 0
  const download = s.modelBytes + s.runtimeBytes > 0
  const engineOnly = !s.modelBytes && s.runtimeBytes > 0
  const downloadAction = engineOnly ? 'Download engine &amp; test' : 'Download &amp; test'
  const proof = checkedRun(h)
  const prior = proof ?? s.last
  const different = otherSetup(h)
  const missedElsewhere = different?.verdict?.reason === 'failed'
  const showSample = different ? !!s.timing && s.last?.id !== different.id : true
  const faster = comparison(h)
  const tooSlow = s.timing === 'tooSlow'
  const checkSpeed = !s.timing && proof?.verdict?.reason === 'verySlow'
  const exhausted = !error && h.noGoodChat
  const watchLoading = !error && !exhausted && s.loadingRam
  const ruledOut = h.ruledOutChat ?? 0
  const next = !error && !exhausted && !proof && !h.choices.selected && ruledOut > 0
  const local = next && localReview(h)
  const canChat = !error && !download && !exhausted && !tooSlow && !checkSpeed && prior && !changes(s, prior).length
  const level = h.choices.level
  const chat = isChat(level)
  const job = chat ? 'chat' : tests[level].title
  const otherFailure = h.chatFailureId && h.history.find(r=>r.id===h.chatFailureId)
  const tested = !repeat && canChat && !s.failedChecks && proof?.verdict && proof.checkLevel &&
    (chat ? isChat(proof.checkLevel) : proof.checkLevel === level) &&
    (proof.verdict.grade === 'cooking' || proof.verdict.grade === 'simmering' ||
      (proof.verdict.reason === 'verySlow' && !!s.timing)) &&
    proof.verdict.expected >= tests[level].count
  const deeper = chat && s.failedChecks && proof?.checkLevel && tests[proof.checkLevel].count > tests[level].count
    ? proof.checkLevel : undefined
  const engineCost = engineOnly && !s.localCopyBytes ?
    `Model already on disk. Download up to ${allowance(s.runtimeBytes)} for llama.cpp.` : ''
  const duration = estimate(s,level,h.machine,proof).short + (download ? ' after download' : '')
  const fileCost = transfer(s)
  // Keep the price of a test separate from opening a conversation. A temporary
  // copy applies to both actions, but only the test has a time estimate.
  const testDetail = `${testName(level)}, ${tests[level].count} checks. ${engineCost || fileCost + '.'} ${duration}.`
  const answer = proof?.checkLevel && (chat ? isChat(proof.checkLevel) : proof.checkLevel === level)
    ? `${testName(proof.checkLevel)}${s.failedChecks ? ' failed' : ''}. ${summary(proof)}`
    : s.failedChecks ? 'This setup failed an answer check.' : `No matching answer checks for ${job}.`
  const chatMiss = otherFailure && otherFailure.checkLevel && otherFailure.id !== proof?.id
    ? ` The ${testName(otherFailure.checkLevel)} failed. ${summary(otherFailure)}` : ''
  const answerDetail = answer + chatMiss + (s.localCopyBytes && level !== 'tools' ? ` ${fileCost}.` : '')
  const describe = (detail: 'test' | 'answers' | 'reason') => {
    const loads = detail === 'test' || (detail === 'answers' && level !== 'tools')
    const caution = detail === 'test' && (missedElsewhere || tooSlow || checkSpeed) ? ' offer-reason' : ''
    return `aria-describedby="offer-file offer-precision offer-${detail}${caution}${loads && watchLoading ? ' offer-load' : ''}"`
  }
  const depth = `<button data-action="levels" aria-haspopup="dialog" class="link">${tests[level].title} ${tested ? `· ${tests[level].count} checks` : 'test'} ${icon('down')}</button>`
  const cost = `<span hidden id="offer-test">${esc(testDetail)}</span>
    ${engineCost ? `<p class="engine-cost">${engineCost}</p>` : ''}<div class="test-cost${tested ? ' retest' : ''}">
    ${tested ? `<button class="link" data-action="test" ${describe('test')}>${chat ? 'Retest' : 'Retest · 3 checks'}</button>` : engineCost ? '' :
      download || s.localCopyBytes ? `<span>${fileCost}</span>` : `<span id="offer-disk">${installedLabel(h)}</span>`}
    ${chat ? depth : tested ? '' : '<span>3 checks</span>'}
    <span>${duration}${s.failedChecks && h.choices.selected && !deeper && !download && !repeat ? ' to retest' : ''}</span>
  </div>`
  const repeated = h.projection?.files?.some(f => f.title === s.model.title && f.quant !== s.model.quant) ||
    h.history.some(r => r.title === s.model.title && r.quant !== s.model.quant)
  const missed = proof?.checks.filter(c=>!c.passed).length ?? 0
  const failedHere = !error && !repair && !exhausted && !repeat && s.failedChecks && missed
    ? proof : undefined
  const offerAlternatives = !!failedHere && !!h.choices.selected && !deeper && !download
  const title = s.blocked === 'busy' || h.machine.busy ? 'Computer busy'
    : modelConflict ? 'Check model files'
    : engineConflict ? 'Check local engine'
    : s.blocked === 'gpuUnknown' ? 'Graphics check failed'
    : canSwitch ? 'Can’t test on this GPU'
    : error ? unavailable(h)
    : repair ? 'Review engine repair'
    : exhausted ? `Local ${job}`
    : repeat ? 'Repeat test' : s.failedChecks ? missed > 1 ? `Missed ${missed} checks` : 'Failed a check'
    : tooSlow ? 'Slow replies' : checkSpeed ? 'Check writing speed again'
    : (h.choices.layers === 0 || s.graphicsIssue) && !next ? `${job} on your processor`
    : h.choices.selected ? s.model.id.startsWith('hub-') ? 'From Hugging Face' : `Your pick for ${job}`
    : next ? `Next to test for ${job}` :
      missedElsewhere || (!chat && !proof) ? `Try for ${job}` : `Recommended for ${job}`
  const scope = !chat && !title.includes(job) ? job : ''
  const precision = !exhausted && (proof || different || next || modelConflict || repeated || h.choices.selected) ? s.model.quant : ''
  const labels = [title,scope,precision].filter(Boolean).map(label=>`<span>${esc(label)}</span>`).join(' ')
  const earlier = ruledOut === 1 ? 'One other setup' : `${number(ruledOut)} other setups`
  const nextReason = local && ruledOut === 1 ? earlierChoice(local,s.model.title)
    : `${earlier} missed a check or wrote too slowly.`
  const measuredChat = chat && tested && proof?.checkLevel && proof.verdict &&
    `It passed all ${proof.verdict.expected} ${tests[proof.checkLevel].title} chat checks.` +
    (s.timing && s.last && proof.id !== s.last.id ? ` A separate writing test measured ${rate(s.last.decode)} tokens/s.` : '')
  const priorGpu = different?.gpu && different.backend !== 'cpu' && !s.layers && !s.graphicsIssue && !s.bundledCpu && !h.machine.unified
  const split = different?.gpu && different.gpu === s.gpu && different.backend === s.backend &&
    different.reportedLayers && different.reportedLayers !== s.layers
    ? different.reportedLayers + (different.reportedLayers === 1 ? ' layer' : ' layers') : ''
  const detail = split ? split + ' on the GPU' : 'a different setup'
  const fit = missedElsewhere && priorGpu
    ? `It should fit on your processor using about ${size(s.ramNeeded)} of memory. It missed a check with the ${device(different.gpu)}.`
    : reason(h) + (missedElsewhere ? ` This file missed a check with ${detail}.` : '')
  const explanation = smaller ? capacityReason(h) : error || (repair
    ? 'Gauge will install a separate copy of the engine and keep the original.' + (s.failedChecks ? ' This setup missed an answer last time.' : '')
    : exhausted ? 'Each local setup tested here missed a check or wrote under 3 tokens/s. For non-private questions, try ChatGPT. Gauge won’t send your work.'
    : repeat ? repeat + (s.failedChecks ? ' This setup missed an answer.' : '')
    : failedHere ? summary(failedHere)
    : s.failedChecks ? 'This setup failed an answer check. Review the result before relying on it.'
    : checkSpeed ? 'It passed the checks but wrote under 3 tokens/s. Test again to see how it runs with your current settings.'
    : tooSlow && s.last ? `It wrote ${rate(s.last.decode)} tokens/s. A 500-token reply would take about ${writing(s.last)} after startup.`
    : tested && faster && !otherFailure && !warning ?
      `It wrote faster than ${faster.name}. Both passed all ${tests[level].count} checks.${level==='tools' ? ' Local chat can’t run tools.' : ''}`
    : !chat && tested ? `It passed all 3 checks for this task.${otherFailure ? ' It failed the separate chat test.' : ''}${level==='tools' ? ' Local chat can’t run tools.' : ''}`
    : measuredChat || (next && !missedElsewhere ? `${nextReason} ${reason(h,true)}` : fit))
  const testAction = download ? downloadAction : proof?.checkLevel === level ? 'Test again' : 'Test this model'
  const main = modelConflict ? ['replace-copy','Choose another folder'] :
    engineConflict ? ['repair-engine','Review repair'] :
    canSwitch ? ['processor','Check processor instead'] :
    smaller ? ['smaller',`Check ${esc(smaller.title===s.model.title ? smaller.quant : smaller.title)}`] :
    error ? ['refresh','Check again'] : exhausted ? ['history','Review tests'] :
    offerAlternatives ? ['reset','Check alternatives'] :
    tested ? level === 'tools' ? ['harnesses','Browse harnesses'] : ['chat',chat ? 'Open chat' : tryLabel(level)] :
    ['test',testAction]
  const retest = deeper && !repeat
    ? `<button class="link" data-action="retest" data-value="${deeper}" aria-describedby="offer-file offer-precision">Review ${tests[deeper].title} retest</button>`
    : ''
  const chatLink = !tested && canChat && level !== 'tools'
    ? `<button class="link" data-action="chat" ${describe('answers')}>${s.failedChecks ? 'Try it in chat' : 'Open chat'}</button>` : ''
  const secondary = !error && retest ? retest : exhausted || offerAlternatives ?
    `<button class="link" data-action="test" ${describe('test')}>${testAction}</button>` : chatLink
  return `<section class="hero">
    <article class="decision">
      <p class="kicker">${labels}</p>
      ${exhausted ? `<h1>Don’t bother</h1><span hidden id="offer-file">${esc(s.model.title)}</span>` :
        `<h1 id="offer-file" aria-describedby="offer-precision">${esc(s.model.title)}</h1>`}
      <span hidden id="offer-precision">${esc(s.model.quant)}</span>
      ${canChat ? `<span hidden id="offer-answers">${esc(answerDetail)}</span>` : ''}
      <p class="reason" id="offer-reason">${esc(explanation)}${smaller ?
        ` <span>${esc(smaller.title)} (${esc(smaller.quant)}) should fit${h.choices.layers ? ' with automatic placement' : ''}.</span>` : ''}</p>
      ${watchLoading ? `<p class="note load-note" id="offer-load" ${warning ? '' : 'hidden'}>${esc(warning ?? '')}</p>` : ''}
      <div class="test">
        ${exhausted ? `<p class="note">Retest · ${esc(s.model.title)} · ${esc(s.model.quant)}</p>` : ''}
        ${error || (exhausted && deeper) ? '' : !tested ? cost : s.localCopyBytes ? `<p>${fileCost}</p>` : ''}
        <div class="actions${canChat && !tested ? ' has-chat' : ''}">
          <button class="primary" data-action="${main[0]}" ${describe(tested ? 'answers' : main[0] === 'test' ? 'test' : 'reason')}>${main[1]}</button>
          ${canSwitch ? '<button class="link" data-action="refresh">Retry graphics</button>' : ''}
          ${secondary}
          <button class="link" data-action="setup" aria-haspopup="dialog" aria-describedby="offer-file offer-precision">Setup details ${icon('next')}</button>
        </div>
        ${local ? reviewLink(local,s.model.title) : ''}
        ${tested ? cost : ''}
        ${watchLoading ? '<span class="load-cue" aria-hidden="true"></span>' : ''}
        ${modelConflict ? '<p class="folder-status" role="status"></p>' : ''}
      </div>
      ${!repeat && !h.publisherCheckedAt && olderIndex(h.catalogDate) ? `<div class="review-age">
        <span id="file-list-date">List last reviewed ${day(h.catalogDate)}</span>
        <button class="link" data-action="new-listings" aria-describedby="file-list-date" aria-haspopup="dialog">New listings on Hugging Face ${icon('next')}</button>
      </div>` : ''}
    </article>
    ${instrument(h)}
  </section>
  <section class="support">
    <div>
      ${purpose(h)}
      ${different ? priorAnswers(different,split) : ''}
      <div id="file-sample">${!showSample || (local && !s.last) ? '' : evidence(h,next && download && !local && Object.keys(h.reviewable ?? {}).length > 0,
        failedHere?.id ?? (measuredChat && explanation === measuredChat && proof?.id === s.last?.id ? proof?.id : undefined))}</div>
      ${local ? existingCopy(local) : ''}
      ${offerAlternatives ? chatLink : ''}
      ${otherFailure && (proof ?? s.last)?.id !== otherFailure.id ? chatFailure(otherFailure) : ''}
    </div>
    ${preferences(h,offerAlternatives)}
  </section>`
}

function stageName(job: Status, xray: boolean, copy: boolean) {
  return xray && job.stage === 'load' ? 'Recording a forward pass' : ({
    idle: 'Preparing the test', preflight: 'Checking available memory', runtime: 'Preparing the local engine',
    device: 'Checking the engine',
    file: 'Downloading the model', verify: copy && job.fraction != null ? 'Copying and checking files' : 'Checking the model file', load: 'Loading the model',
    prompt: 'Reading the prompt', generate: 'Measuring writing speed', check: 'Checking answers', saving: 'Saving the result',
    complete: 'Test saved', ready: 'Ready to chat', reply: 'Writing a reply', cancelled: 'Stopped',
    failed: 'Test stopped', stopping: 'Releasing memory',
  })[job.stage]
}

export function jobStep(h: Home, job: Status, kind: Job) {
  return {
    title: stageName(job,kind === 'xray',!!h.setup.localCopyBytes),
    detail: progress(h,job,kind),
    cancellable: job.stage !== 'saving' && job.stage !== 'stopping',
  }
}

export function working(h: Home, job: Status, kind: Job): string {
  const label = kind === 'xray' ? 'Untimed X-ray' : kind === 'test' ? testName(h.choices.level) : 'Chat'
  const {title,detail,cancellable} = jobStep(h,job,kind)
  return `<section class="focus working"><p class="kicker">${esc(h.setup.model.title)} · ${esc(h.setup.model.quant)} · ${label}</p>
    <h1 id="job-stage" class="stage">${title}</h1>
    <progress aria-labelledby="job-stage" aria-describedby="job-detail" max="1" ${job.fraction == null ? '' : `value="${job.fraction}"`}></progress>
    <p id="job-detail" class="reason">${detail}</p>
    ${cancellable ? '<button class="secondary" data-action="cancel">Cancel</button>' : ''}
    ${kind === 'test' ? liveView(h.machine,findGpu(h.machine,h.setup)) : ''}</section>`
}

function waitReason(stage: Status['stage'], layers?: number): string {
  switch (stage) {
    case 'preflight': return 'Checking the space left by other apps before loading the model.'
    case 'runtime': return 'Gauge is getting llama.cpp ready to load the model.'
    case 'device': return layers ? 'Gauge checks that the engine can see the selected graphics card.'
      : 'Gauge checks that the engine starts without loading the model.'
    case 'file': return 'If the connection drops, Gauge will try to resume.'
    case 'verify': return 'Checking the file against its published fingerprint.'
    case 'prompt': case 'generate': return 'Gauge pauses animation while it times the reply.'
    case 'check': return 'The model is answering short questions on this computer.'
    case 'saving': return 'The model is unloaded. History keeps the results without the replies.'
    case 'stopping': return 'Waiting for the local engine to stop.'
    default: return ''
  }
}

export function progress(h: Home, job: Status, kind: Job = 'test'): string {
  const {fraction} = job
  if (fraction == null) {
    if (job.stage === 'load') {
      if (kind === 'chat') return 'Chat opens when the model is ready.'
      if (kind === 'xray') return 'Gauge traces a short prompt and the next token.'
      return 'The writing test starts when the model is ready.'
    }
    return waitReason(job.stage,h.setup.layers)
  }
  if (job.stage === 'check') {
    const count = tests[h.choices.level].count
    return `${Math.round(fraction * count)} of ${count} answers checked`
  }
  const percent = Math.floor(100 * fraction) + '%'
  if (job.stage === 'file') {
    const bytes = h.setup.model.files.reduce((n,file)=>n+file.bytes,0)
    return `${percent} of the ${fileSize(bytes)} model`
  }
  if (job.stage === 'verify') return h.setup.localCopyBytes
    ? `${percent} through the temporary copy and file check`
    : `${percent} checked against the published fingerprint`
  return `${percent} complete`
}

export function sessionCopy(status?: Status): [title: string, reason: string, action: string] {
  if (!status) return ['Checking whether the model is running', 'Gauge lost contact with the local engine. The model may still be using memory.', 'Stop']
  const {job,stage} = status
  if (stage === 'saving' || stage === 'stopping') return [stageName(status,false,false),waitReason(stage),'']
  if (stage === 'ready' || stage === 'reply') {
    return ['Local chat is still running', 'The model is using memory. Stop it before starting another session.','Stop & free memory']
  }
  if (job === 'xray' && stage === 'load') return ['X-ray is still running', 'Stopping the untimed run discards this trace.','Stop']
  if (job === 'test' && ['prompt','generate','check'].includes(stage)) {
    return ['A test is still running', 'Wait for it to finish or stop it. Completed tests appear in Test history.','Stop']
  }
  return [stageName(status,false,false), waitReason(stage),'Cancel']
}

export function disconnected(status?: Status) {
  const [title,reason,action] = sessionCopy(status)
  return `<section class="focus"><h1 class="stage">${title}</h1>
    <p class="reason" role="status">${reason}</p>
    <button class="primary" data-action="end-session" ${action ? '' : 'hidden'}>${esc(action)}</button></section>`
}

export function wrongCopy(h: Home): string {
  const {title,quant} = h.setup.model
  return `<section class="focus"><p class="kicker">${esc(title)} · ${esc(quant)}</p>
    <h1>Couldn’t verify this copy</h1>
    <p class="reason" role="alert">Gauge couldn’t match this file to the publisher’s record. It left the file untouched.</p>
    <div id="copy-guidance">
      <p role="status" class="folder-status note"></p>
      <p class="note">The folder needs another copy of the model, including every part. Gauge will check it before use.</p>
    </div>
    <div class="actions">
      <button class="primary" data-action="replace-copy" aria-describedby="copy-guidance">Choose another folder</button>
      <button class="link" data-action="home">Back to Home</button>
    </div></section>`
}

export function graphicsFailure(h: Home, reason: string | null): string {
  return `<section class="focus"><p class="kicker">${esc(h.setup.model.title)} · ${esc(h.setup.model.quant)}</p>
    <h1>Can’t test on this GPU</h1>
    <p class="reason" role="alert">${esc(reason || 'The engine couldn’t use the selected graphics card.')}</p>
    <p class="note">Check the same model on your processor. Replies may be slower.</p>
    <div class="actions">
      <button class="primary" data-action="processor">Check processor instead</button>
      <button class="link" data-action="home">Back to Home</button>
    </div></section>`
}

export function wrongEngine(h: Home): string {
  if (h.setup.alternateEngine || h.choices.repairEngine) {
    return notice('Couldn’t verify the second copy', 'Gauge stopped before loading the model. Check the engine files in the Gauge data folder. Gauge won’t create a third copy.')
  }
  return `<section class="focus"><p class="kicker">${esc(h.setup.model.title)} · llama.cpp</p>
    <h1>Couldn’t verify the engine</h1>
    <p class="reason" role="alert">Gauge stopped before loading the model. You can check the cost of a separate copy without changing the original.</p>
    <div class="actions">
      <button class="primary" data-action="repair-engine">Review repair</button>
      <button class="link" data-action="home">Back to Home</button>
    </div></section>`
}

export function interrupted(h: Home, error: string): string {
  const saved = localReview(h)
  const duration = estimate(h.setup,h.choices.level,h.machine,checkedRun(h)).short
  return `<section class="focus"><p class="kicker">${esc(h.setup.model.title)} · ${esc(h.setup.model.quant)} · ${testName(h.choices.level)}</p>
    <h1>Download stopped</h1>
    <p class="reason" role="alert">${esc(error)}</p>
    <p class="note">Up to ${allowance(h.setup.modelBytes + h.setup.runtimeBytes)} to download. ${esc(duration)} after download. Gauge checks the file before testing.</p>
    <div class="actions">
      <button class="primary" data-action="test">Retry download &amp; test</button>
      <button class="link" data-action="home">Back to Home</button>
    </div>
    ${saved ? reviewLink(saved,h.setup.model.title) : '<button class="link" data-action="files" data-on-disk>Check for models on disk</button>'}</section>`
}

const recovery = {
  home: ['home','Back to Home'],
  retry: ['refresh','Try again'],
  check: ['refresh','Check again'],
  files: ['files','Browse files'],
  publisher: ['publisher','Review publisher files'],
} as const

export function notice(title: string, message: string, next: keyof typeof recovery = 'home', canReset = false) {
  const [action,label] = recovery[next]
  return `<section class="focus"><h1>${esc(title)}</h1><p class="reason" role="alert">${esc(message)}</p>
    <div class="actions"><button class="primary" data-action="${action}">${label}</button>
      ${canReset ? '<button class="link" data-action="reset">Let Gauge choose</button>' : ''}</div></section>`
}

export function chat(h: Home) {
  const level = h.choices.level
  const title = esc(h.setup.model.title)
  const hint = isChat(level) ? `Ask about text you paste here. ${title} can’t open files or browse the web.` : ({
    json: 'Paste a note and name the fields you want back as JSON. Check the values against your note.',
    math: 'Type a calculation here. Check important totals with a calculator.',
    recall: 'Paste a short list and ask for a specific record. This chat can’t open files.',
    tools: 'The test checked requests to use a tool. This chat can only return text. No tools are connected.',
  })[level]
  return `<section class="chat">
    <div class="chat-bar"><div><h1>${title}</h1><p id="chat-retention">Local chat · ${esc(h.setup.model.quant)} · Stop clears messages and drafts. They also clear 10 minutes after opening or the last reply, even while typing.</p></div>
    <button class="secondary" data-action="cancel" aria-describedby="chat-retention">Stop &amp; free memory</button></div>
    <div id="messages" role="log" tabindex="0" aria-relevant="additions" aria-label="Conversation"><p class="waiting">${hint}</p></div>
    <p class="chat-status note" role="status" id="chat-status" hidden></p>
    <form id="compose"><span id="draft-warning" class="note" hidden></span>
    <textarea rows="2" aria-label="Message ${title} on this computer" aria-describedby="chat-retention" placeholder="Ask ${title}"></textarea>
    <button class="primary" aria-label="Send message" type="submit" disabled>${icon('arrow')}</button></form>
  </section>`
}
