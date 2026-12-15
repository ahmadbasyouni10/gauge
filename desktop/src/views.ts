import type { Home, Run } from './types.js'
import type { Status } from './bridge.js'
import { blocked, esc, rate, reason, time, transfer, writing } from './format.js'
import { icon } from './icons.js'
import { grades, summary } from './results.js'
import { changes, estimate, loadWarning, sampleWarning, tests } from './prediction.js'
import { instrument } from './instrument.js'

export function header(light: boolean, busy: boolean, coding = false): string {
  const title = light ? 'Use dark theme' : 'Use light theme'
  return `<div class="brand">${icon('gauge')}Gauge</div><nav aria-label="Tools">
    ${coding ? `<button class="link" data-action="coding" ${busy ? 'disabled' : ''}>Coding</button>` : ''}
    <button class="link" data-action="history" aria-label="Test history" ${busy ? 'disabled' : ''}>${icon('clock')}<span>Test history</span></button>
    <button class="icon-only" aria-label="${title}" title="${title}" data-action="theme">${icon(light ? 'moon' : 'sun')}</button>
  </nav>`
}

function preferences(h: Home): string {
  const c = h.choices
  return `<div class="preferences">
    <div><h2>What matters most?</h2>
    ${c.selected ? '<button class="link" data-action="reset">Return to automatic choice</button>' : ''}
    <p id="priority-note">${({
      balanced: 'Favors models that already run well on this computer.',
      speed: 'Prefers measured speed, then smaller files.',
      quality: 'Tries a larger file. Size alone cannot prove answer quality.',
      quiet: 'Uses fewer processor threads. Fan noise may still vary.',
    })[c.priority]}</p></div>
    <div class="segments" role="group" aria-label="What matters most" aria-describedby="priority-note">
      ${Object.entries({balanced:'Balanced', speed:'Speed', quality:'Larger', quiet:'Quiet'}).map(([value,label]) =>
        `<button data-action="priority" data-value="${value}" aria-pressed="${c.priority === value}">${label}</button>`
      ).join('')}
    </div>
    <label class="check"><input type="checkbox" data-action="reserve" ${c.reserve ? 'checked' : ''}><span>Leave extra room for other apps</span></label>
  </div>`
}

function checkedRun(h: Home): Run | undefined {
  const {checkRunId, last} = h.setup
  if (!checkRunId) return
  return last?.id === checkRunId ? last : h.history.find(row => row.id === checkRunId)
}

function evidence(h: Home): string {
  const r = checkedRun(h) ?? h.setup.last
  if (!r) return `<div class="unmeasured"><h2>What the test does</h2>
    <p>Gauge times a short reply and checks ${tests[h.choices.level].count} answers. It unloads the model afterward.</p></div>`
  const changed = changes(h.setup,r).length
  const label = changed ? 'Same file, different settings' : r.verdict ? 'Chat test' : 'Last speed test'
  const apps = r.apps.length !== h.machine.apps.length || r.apps.some(app => !h.machine.apps.includes(app))
  const conditions = !changed && apps ? ' · Different apps open' : ''
  const verdict = r.verdict && !changed ? grades[r.verdict.grade] + ' · ' : ''
  return `<button class="evidence" data-action="record" data-id="${esc(r.id)}">
    <span>${label} · ${time(r.at, true)}${conditions}</span>
    <strong>${verdict}${rate(r.decode)} tokens/s</strong>
    <span>${sampleWarning(r) ?? `About ${writing(r)} to write 500 tokens after startup.`}</span>
    <span>${esc(summary(r))}</span>
    ${icon('next')}</button>`
}

export function recommendation(h: Home): string {
  const s = h.setup
  const error = blocked(h)
  const warning = loadWarning(h)
  const download = s.modelBytes + s.runtimeBytes > 0
  const proof = checkedRun(h)
  const prior = proof ?? s.last
  const canChat = !error && !download && prior && !changes(s, prior).length
  const level = h.choices.level
  const tested = canChat && !s.failedChecks && proof?.verdict &&
    (proof.verdict.grade === 'cooking' || proof.verdict.grade === 'simmering') &&
    proof.verdict.expected >= tests[level].count
  const cost = `<div class="test-cost">
    <span>${transfer(s)}</span>
    <button data-action="levels" aria-haspopup="dialog" class="link">${tests[level].title} test ${icon('down')}</button>
    <span>${estimate(s,level).short}${download ? ' after download' : ''}</span>
  </div>`
  const title = s.blocked === 'busy' ? 'Computer busy' : error && s.blocked ? 'Setup unavailable' : s.failedChecks ? 'Failed a check' : h.choices.selected ? 'Your selection' : 'Recommended for chat'
  return `<section class="hero">
    <article class="decision">
      <p class="kicker">${title}</p>
      <h1>${esc(s.model.title)}</h1>
      <p class="reason">${esc(error || (s.failedChecks ? 'This setup failed an answer check. Review the result before relying on it.' : warning || reason(h)))}</p>
      <div class="test">
        ${error ? '' : cost}
        <div class="actions${canChat ? ' has-chat' : ''}">
          <button class="primary" data-action="${error ? 'refresh' : tested ? 'chat' : 'test'}">${error ? 'Check again' : tested ? 'Open chat' : download ? 'Download &amp; test' : 'Test this model'}</button>
          ${tested ? '<button class="link" data-action="test">Test again</button>' : canChat ? '<button class="link" data-action="chat">Open chat</button>' : ''}
          <button class="link" data-action="setup">Setup details ${icon('next')}</button>
        </div>
      </div>
    </article>
    ${instrument(h)}
  </section>
  <section class="support">
    <div>${evidence(h)}</div>
    ${preferences(h)}
  </section>`
}

export function working(h: Home, job: Status, xray = false): string {
  const stage = xray && job.stage === 'load' ? 'Recording a forward pass' : ({
    idle: 'Preparing the test', preflight: 'Checking available memory', runtime: 'Preparing llama.cpp',
    file: 'Downloading the model', verify: 'Checking file integrity', load: 'Loading the model',
    prompt: 'Reading the prompt', generate: 'Measuring writing speed', check: 'Checking answers', saving: 'Saving the result',
    complete: 'Test saved', ready: 'Ready to chat', reply: 'Writing a reply', cancelled: 'Stopped',
    failed: 'Test stopped', stopping: 'Releasing memory',
  })[job.stage]
  const timed = job.stage === 'prompt' || job.stage === 'generate'
  return `<section class="focus"><p class="kicker">${esc(h.setup.model.title)}${xray ? ' · Untimed X-ray' : ''}</p><h1 class="stage">${stage}</h1>
    <progress aria-label="${stage}" max="1" ${job.fraction === null ? '' : `value="${job.fraction}"`}></progress>
    <p class="reason">${timed ? 'Graphics pause during timing to keep the measurement clean.' :
    job.fraction === null ? 'This can take a moment.' : progress(h,job)}</p>
    <button class="secondary" data-action="cancel" ${job.stage === 'stopping' ? 'disabled' : ''}>Cancel</button></section>`
}

export function progress(h: Home, job: Status): string {
  const fraction = job.fraction ?? 0
  const count = tests[h.choices.level].count
  if (job.stage === 'check') return `${Math.round(fraction * count)} of ${count} answers checked`
  return `${Math.floor(100 * fraction)}% complete`
}

export function disconnected() {
  return `<section class="focus"><h1 class="stage">Checking the active session</h1>
    <p class="reason" role="status">The window lost contact with the worker. The model may still be using memory.</p>
    <button class="primary" data-action="end-session">Stop &amp; free memory</button>
    <p class="note">Gauge will check again until the worker stops.</p></section>`
}

export function notice(title: string, message: string, retry = false) {
  return `<section class="focus"><h1>${esc(title)}</h1><p class="reason" role="alert">${esc(message)}</p>
    <button class="primary" data-action="${retry ? 'refresh' : 'home'}">${retry ? 'Try again' : 'Back to Home'}</button></section>`
}

export function chat(h: Home) {
  return `<section class="chat">
    <div class="chat-bar"><div><h1>${esc(h.setup.model.title)}</h1><p>Local chat · Clears on stop or after 10 minutes idle.</p></div>
    <button class="secondary" data-action="cancel">Stop &amp; free memory</button></div>
    <div id="messages" role="log" aria-label="Conversation"><p class="waiting">This model can read what you type here. It has no web or file access.</p></div>
    <form id="compose"><textarea rows="2" maxlength="4000" aria-label="Message" placeholder="Message this model"></textarea>
    <button class="primary" aria-label="Send message" type="submit">${icon('arrow')}</button></form>
  </section>`
}
