import { changes, estimate, memoryObservation, sampleWarning } from './prediction.js'
import { icon } from './icons.js'
import { blocked, device, duration, esc, number, size, time, writing } from './format.js'
import type { Home, Run } from './types.js'

export function sheet(title: string, body: string) {
  const dialog = document.querySelector<HTMLDialogElement>('#sheet')!
  dialog.innerHTML = `<div class="sheet-head"><h2 id="heading" tabindex="-1">${esc(title)}</h2>
    <button class="icon-only" data-action="close" aria-label="Close">${icon('close')}</button></div>
    <div class="sheet-body">${body}</div>`
  if (!dialog.open) dialog.showModal()
  dialog.querySelector<HTMLHeadingElement>('h2')!.focus()
  dialog.scrollTop = 0
}
export function rows(entries: [string, string][]) {
  return `<dl>${entries.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`
}

export function details(h: Home) {
  const s = h.setup
  const model = s.model
  const transfer = s.modelBytes + s.runtimeBytes
  const observed = s.last && !changes(s,s.last).length && memoryObservation(s.last)
  const destination = h.machine.unified ? 'Shared memory' : s.gpu && s.layers ? device(s.gpu) : 'Processor'
  const explanation = s.gpu && s.layers === model.layers + 1
    ? `All ${model.layers} transformer blocks and the output layer fit on the graphics processor by estimate.`
    : s.gpu && s.layers ? `${s.layers} of ${model.layers} transformer blocks go on the graphics card. The rest use your processor.`
      : 'Your processor will run the model using system memory.'
  sheet('Setup details', `<h3>${esc(model.title)}</h3>
    <p>${esc(blocked(h) ?? explanation + ' Gauge leaves room for your system and checks again before starting.')}</p>
    ${rows([
      ['Runs on', destination], ['Model file', model.quant + ' · ' + size(model.files.reduce((n, f) => n + f.bytes, 0))],
      ['Runtime', 'llama.cpp · ' + s.runtimeId], ['Chat', 'Built into Gauge'],
      ['Conversation limit', number(s.context) + ' tokens'], ['Cache format', s.cache.toUpperCase()],
      ['Processor threads', String(s.threads)],
    ])}
    <h3>Time to test</h3><p>${esc(estimate(s).short)}${transfer ? ' after the download' : ''}</p>
    <details><summary>How we estimated this</summary><p>${esc(estimate(s).basis)}${transfer ? ' Download time depends on your connection.' : ''}</p></details>
    <h3>Space to run</h3><p>Estimated from file size and conversation length. ${s.loadingRam ? 'Windows can also keep a copy of the file in memory while loading it.' : 'Actual use varies as the model loads.'}</p>
    ${rows([
      ...(s.gpuNeeded ? [['Graphics memory', size(s.gpuNeeded)] as [string,string]] : []),
      [h.machine.unified ? 'Shared memory' : 'System memory for processing', size(s.ramNeeded)],
      ...(s.loadingRam ? [['System memory with file cached', size(s.loadingRam)+' total']] as [string,string][] : []),
      ['Free disk needed', size(s.diskNeeded)], ['Download', transfer ? size(transfer) : 'None'],
    ])}
    ${observed ? `<p>${esc(observed)}</p>` : ''}
    ${s.installed && !s.runtimeBytes && !s.blocked && !h.machine.busy ? `<h3>Inside a forward pass</h3>
      <p>Run a short prompt, then one more token. X-ray captures the operations without timing or saving them. This uses the model’s memory again.</p>
      <button class="link" data-action="xray">Run X-ray ${icon('next')}</button>` : ''}
    <h3>Already have model files?</h3>
    <p>Choose a folder with GGUF files. Gauge remembers folders that match the catalog and checks each file before running it.</p>
    <button class="link" data-action="models">Choose model folder ${icon('next')}</button>
    <p role="status" class="folder-status"></p>
    <h3>Where it comes from</h3>
    <p>${transfer ? 'Testing downloads ' + [s.modelBytes && 'model files from Hugging Face', s.runtimeBytes && 'llama.cpp from GitHub'].filter(Boolean).join(' and ') + '. ' : ''}Each file is checked against a pinned SHA-256 hash. Chat stays on this computer.</p>
    ${rows([['Original model', model.source], ['File publisher', model.repo], ['License', model.license], ['Catalog checked', time(h.catalogDate)]])}
    <details><summary>File identifiers</summary><p class="hash">${model.files.map(f => esc(f.name) + '<br>' + esc(f.sha256)).join('<br>')}</p></details>
    <p>${h.indexed} files indexed · ${h.fits} estimated fits · ${h.measured} with a speed test on this computer.</p>`)
}

export function history(h: Home) {
  const results = h.history.length ? `<p>Completed tests saved here. Open a row to check its hardware, file, settings and date.</p>
    <div class="history">${h.history.map(r => `<button data-action="record" data-id="${esc(r.id)}">
      <span><b>${esc(r.title)}</b><small>${time(r.at)} · ${esc(r.quant)} · ${number(r.depth)} prior tokens</small></span>
      <strong>${number(r.decode)}<small>tokens/s</small></strong>${icon('next')}</button>`).join('')}</div>`
    : '<h3>Nothing on the stove.</h3><p>Your first completed test will appear here. Results stay on this computer.</p>'
  sheet('Test history', `<button class="link" data-action="results">Import earlier Gauge results ${icon('next')}</button>
    <p role="status" class="folder-status"></p>${results}`)
}

export function record(r: Run, comparison?: Home) {
  const compare = comparison ? changes(comparison.setup, r) : []
  const observed = memoryObservation(r)
  sheet(r.title, `<div class="record-actions">
      <button class="back link" data-action="history">${icon('back')}All tests</button>
      ${r.hasTrace ? `<button class="link" data-action="replay" data-id="${esc(r.id)}">${icon('play')}Replay test</button>` : ''}
    </div>
    ${compare.length ? `<p>Different from the setup on Home — ${esc(compare.join(', '))}.</p>` : ''}
    <p>Measured ${time(r.at)} with ${esc(r.method)}. ${sampleWarning(r) ?? `At that speed, writing 500 tokens would take about ${writing(r)}, after loading and reading the prompt.`}</p>
    ${rows([
      ['Writing', number(r.decode) + ' tokens/s'], ['Reading', number(r.prefill) + ' tokens/s'],
      ['First token', duration(r.firstMs)], ['Model load', duration(r.loadMs)],
      ['Prior tokens', number(r.depth)], ['Input / output', number(r.prompt) + ' / ' + number(r.output) + ' tokens'],
      ['Repetitions', String(r.repeats)], ...(r.elapsedMs ? [['Total without download', duration(r.elapsedMs)] as [string,string]] : []), [r.method === 'llama-server · writing v1' ? 'GPU temperature at finish' : 'GPU temperature', r.temperature === null ? 'Not recorded' : number(r.temperature) + ' °C'],
    ])}
    ${observed ? `<p>${esc(observed)}</p>` : ''}
    <h3>Correctness</h3>
    ${r.checks.length ? rows(r.checks.map(c => [c.name, c.passed ? 'Passed' : 'Failed · ' + c.detail]))
       : '<p>This test only measured speed. It tells you how quickly the model writes. Answer quality is unknown.</p>'}
    <h3>Measured setup</h3>
    ${rows([
      ['Processor', r.cpu], ['Graphics', r.gpu || 'CPU only'], ['Runtime', r.backend + ' · ' + r.build],
      ['File format', r.quant], ['GPU layers requested', r.layers === 99 ? 'All (legacy request)' : String(r.layers)],
      ...(r.reportedLayers == null ? [] : [['GPU layers confirmed', String(r.reportedLayers)] as [string,string]]),
      ['Expert layers on CPU', r.cpuExperts === null ? 'Not recorded' : String(r.cpuExperts)],
      ['Threads', String(r.threads)], ['Cache', r.cache], ['Conversation limit', r.context ? number(r.context) : 'Not recorded'],
    ])}
    <details><summary>SHA-256 by file</summary><p class="hash">${esc(r.identity).split('.').join('<br>')}</p></details>`)
}
