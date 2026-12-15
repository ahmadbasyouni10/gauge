import type { Home, Run } from './types.js'
import type { Status } from './bridge.js'
import { blocked, esc, number, reason, time, transfer, writing } from './format.js'
import { icon } from './icons.js'
import { changes, estimate, loadWarning, sampleWarning } from './prediction.js'
import { instrument } from './instrument.js'

export function header(light: boolean, busy: boolean): string {
  const title = light ? 'Use dark theme' : 'Use light theme'
  return `<div class="brand">${icon('gauge')}Gauge</div><nav aria-label="Tools">
    <button class="link" data-action="history" ${busy ? 'disabled' : ''}>${icon('clock')}Test history</button>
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

function evidence(r: Run | null, h: Home): string {
  if (!r) return `<div class="unmeasured"><h2>What the test does</h2>
    <p>Gauge checks the files, loads the model and times a short reply. It frees the memory afterward.</p></div>`
  const ix = h.history.findIndex(v => v.id === r.id)
  return `<button class="evidence" data-action="record" data-index="${ix}">
    <span>${changes(h.setup, r).length ? 'Same file, different settings' : 'Last speed test'} · ${time(r.at, true)}</span>
    <strong>${number(r.decode)} tokens/s</strong>
    <span>${sampleWarning(r) ?? `About ${writing(r)} to write 500 tokens after startup.`}</span>
    ${r.checks.length ? '' : '<span>Answer quality wasn’t tested.</span>'}
    ${icon('next')}</button>`
}

export function recommendation(h: Home): string {
  const s = h.setup
  const error = blocked(h)
  const warning = loadWarning(h)
  const download = s.modelBytes + s.runtimeBytes > 0
  const canChat = !error && !download && s.last && !changes(s, s.last).length
  const cost = download
    ? `${transfer(s)}<br>${estimate(s).short} for the test after download`
    : `${transfer(s)} · ${estimate(s).short} for the test`
  const title = error && s.blocked ? 'No safe fit' : s.failedChecks ? 'Failed a check' : h.choices.selected ? 'Your selection' : 'Recommended for chat'
  return `<section class="hero">
    <article class="decision">
      <p class="kicker">${title}</p>
      <h1>${esc(s.model.title)}</h1>
      <p class="reason">${esc(error || (s.failedChecks ? 'This setup failed an answer check. Review the result before relying on it.' : warning || reason(h)))}</p>
      <div class="test">
        ${error ? '' : `<p>${cost}</p>`}
        <div class="actions${canChat ? ' has-chat' : ''}">
          <button class="primary" data-action="${error ? 'refresh' : 'test'}">${error ? 'Check again' : download ? 'Download &amp; test' : 'Test this model'}</button>
          ${canChat ? '<button class="link" data-action="chat">Open chat</button>' : ''}
          <button class="link" data-action="setup">Setup details ${icon('next')}</button>
        </div>
      </div>
    </article>
    ${instrument(h)}
  </section>
  <section class="support">
    <div>${evidence(s.last, h)}</div>
    ${preferences(h)}
  </section>`
}

export function working(h: Home, job: Status, xray = false): string {
  const stage = xray && job.stage === 'load' ? 'Recording a forward pass' : ({
    idle: 'Preparing the test', preflight: 'Checking available memory', runtime: 'Preparing llama.cpp',
    file: 'Downloading the model', verify: 'Checking file integrity', load: 'Loading the model',
    prompt: 'Reading the prompt', generate: 'Measuring writing speed', saving: 'Saving the result',
    complete: 'Test saved', ready: 'Ready to chat', reply: 'Writing a reply', cancelled: 'Stopped',
    failed: 'Test stopped', stopping: 'Releasing memory',
  })[job.stage]
  const timed = job.stage === 'prompt' || job.stage === 'generate'
  return `<section class="focus"><p class="kicker">${esc(h.setup.model.title)}${xray ? ' · Untimed X-ray' : ''}</p><h1 class="stage">${stage}</h1>
    <progress aria-label="${stage}" max="1" ${job.fraction === null ? '' : `value="${job.fraction}"`}></progress>
    <p class="reason">${timed ? 'Graphics pause during timing to keep the measurement clean.' :
    job.fraction === null ? 'This can take a moment.' : `${Math.floor(100*job.fraction)}% complete`}</p>
    <button class="secondary" data-action="cancel" ${job.stage === 'stopping' ? 'disabled' : ''}>Cancel</button></section>`
}

export function result(r: Run): string {
  return `<section class="focus"><p class="kicker">${esc(r.title)} · Measured here</p>
    <h1>${number(r.decode)} tokens/s</h1>
    <p class="reason">${sampleWarning(r) ?? `About ${writing(r)} to write 500 tokens after startup.`} This speed test did not check the answers.</p>
    <p class="note">The model has been unloaded. Your result is saved.</p>
    <div class="actions"><button class="primary" data-action="chat">Use this model</button>
    ${r.hasTrace ? '<button class="link" data-action="replay">Replay test</button>' : ''}
    <button class="link" data-action="record">Test details ${icon('next')}</button>
    <button class="link" data-action="home">Home</button></div></section>`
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
