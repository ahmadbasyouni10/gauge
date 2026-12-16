import { checkList, grades, totals } from './results.js'
import { changes, chatLevels, estimate, isChat, memoryObservation, sampleWarning, tests } from './prediction.js'
import { icon } from './icons.js'
import { allowance, blocked, device, duration, esc, fileSize, graphicsDetail, number, placementNote, rate, size, time, writing } from './format.js'
import type { Home, Run, Variant } from './types.js'
import { checkedRun, writingComparison } from './choice.js'

export function sheet(title: string, body: string, format?: string) {
  const dialog = document.querySelector<HTMLDialogElement>('#sheet')!
  dialog.innerHTML = `<div class="sheet-head"><h2 id="heading" tabindex="-1">${esc(title)}${format ? ` <small>${esc(format)}</small>` : ''}</h2>
    <button class="icon-only" data-action="close" aria-label="Close">${icon('close')}</button></div>
    <div class="sheet-body">${body}</div>`
  if (!dialog.open) dialog.showModal()
  dialog.querySelector<HTMLHeadingElement>('h2')!.focus()
  dialog.scrollTop = 0
}
export function rows(entries: [string, string][]) {
  return `<dl>${entries.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`
}

export function fileIdentifiers(files: Variant['files'], reviewed = true) {
  return files.map(f=>`<p class="hash">${reviewed && f.name!==f.source
    ? `Publisher · ${esc(f.source)}<br>Loader · ${esc(f.name)}`
    : esc(f.source)}<br>${number(f.bytes)} bytes<br>${esc(f.sha256)}</p>`).join('')
}

export function levels(h: Home) {
  const transfer = h.setup.modelBytes + h.setup.runtimeBytes > 0
  const list = chatLevels
  const previous = checkedRun(h)
  sheet('Choose a test', `<p>Each test times a short reply, then checks the tasks below. Choosing one updates the estimate on Home.</p>
    <div class="levels">${list.map(level => {
      const t = tests[level]
      const selected = level === h.choices.level
      return `<button class="depth" data-action="level" data-value="${level}" aria-pressed="${selected}">
        <strong>${t.title} · ${t.count} checks${selected ? icon('check') : ''}</strong><span>${estimate(h.setup,level,h.machine,previous).short}</span>
        <span>${t.detail}</span>
      </button>`
    }).join('')}</div>
    <p>Times are estimates${transfer ? ' after download' : ''}. Gauge checks at least three answers, then stops if two or more are wrong.</p>
    <details><summary>How the time is estimated</summary>
      ${list.map(level => `<p><b>${tests[level].title}</b> · ${esc(estimate(h.setup,level,h.machine,previous).basis)}</p>`).join('')}
    </details>`)
}

export function details(h: Home) {
  const s = h.setup
  const model = s.model
  const transfer = s.modelBytes + s.runtimeBytes
  const engine = !s.runtimeId ? 'Unavailable' : s.bundledCpu ? 'Included CPU engine' : s.runtimeId
  const driver = graphicsDetail(s.graphicsIssue ?? (s.blocked === 'vcRuntime' ? null : s.blocked))
  const space = s.runtimeId ? allowance(s.diskNeeded) : 'Unknown'
  const observed = s.last && !changes(s,s.last).length && memoryObservation(s.last)
  const duration = estimate(s,h.choices.level,h.machine,checkedRun(h))
  const destination = h.machine.unified ? 'Shared memory' : s.gpu && s.layers ? device(s.gpu) : 'Processor'
  const explanation = s.gpu && s.layers === model.layers + 1
    ? `Gauge estimates that all ${model.layers} blocks and the output layer fit on the graphics card.`
    : s.gpu && s.layers ? `${s.layers} of ${model.layers+1} layers go on the graphics card, including the output. The rest use your processor.`
      : 'The estimate uses system memory only.'
  sheet('Setup details', `<h3>${esc(model.title)}</h3>
    ${model.id.startsWith('hub-') ? `<p>This precision comes directly from ${esc(model.repo)}. Its layout estimate uses another file at the same revision. Gauge checks the exact bytes before loading.</p>` : ''}
    <p>${esc(blocked(h) ?? explanation + ' Gauge checks free memory again before loading.')}</p>
    ${driver ? `<p>${driver}</p>` : ''}
    ${writingComparison(h)}
    ${rows([
      ['Planned device', destination], ['Model file', model.quant + ' · ' + fileSize(model.files.reduce((n, f) => n + f.bytes, 0))],
      ['Runtime', 'llama.cpp · ' + engine], ['Chat', 'Built into Gauge'],
      ['Conversation limit', number(s.context) + ' tokens'], ['Cache format', s.cache.toUpperCase()],
      ['Processor threads', String(s.threads)],
    ])}
    <h3>${tests[h.choices.level].title} test</h3><p>${esc(duration.short)}${transfer ? ' after the download' : ''}</p>
    ${isChat(h.choices.level) ? '' : `<p>${tests[h.choices.level].detail}</p>`}
    <details><summary>How we estimated this</summary><p>${esc(duration.basis)}${transfer ? ' Download time depends on your connection.' : ''}</p></details>
    <h3>Space to run</h3><p>Estimated for ${number(s.context)} tokens. ${s.gpuNeeded?esc(placementNote(s)):''} ${s.loadingRam ? 'Windows can also keep a copy of the file in memory while loading it.' : 'Actual use varies as the model loads.'}</p>
    ${rows([
      ...(s.gpuNeeded ? [['Graphics memory', size(s.gpuNeeded)] as [string,string]] : []),
      [h.machine.unified ? 'Shared memory' : 'System memory for processing', size(s.ramNeeded)],
      ...(s.loadingRam ? [['System memory with file cached', size(s.loadingRam)+' total']] as [string,string][] : []),
      ['Additional disk space', space], ['Maximum download', !s.runtimeId ? 'Unknown' : transfer ? allowance(transfer) : 'None'],
      ...(s.localCopyBytes ? [['Temporary local copy',fileSize(s.localCopyBytes)]] as [string,string][] : []),
    ])}
    ${s.resumableBytes && !s.blocked ? `<p>${size(s.resumableBytes)} of model data is already on disk. Gauge tries to resume. The server may still send the whole file.</p>` : ''}
    ${s.localCopyBytes ? '<p>The loader needs the parts together under different names. Gauge copies them from your cache for each session and clears the copy when it stops.</p>' : ''}
    ${observed ? `<p>${esc(observed)}</p>` : ''}
    ${s.bundledCpu && s.runtimeId ? `<details><summary>CPU engine fingerprint</summary><p class="hash">${esc(s.runtimeId)}</p></details>` : ''}
    ${s.installed && !s.bundledCpu && !s.runtimeBytes && !s.blocked && !h.machine.busy ? `<h3>Inside a forward pass</h3>
      <p>Run a short prompt, then one more token. X-ray captures the operations without timing or saving them. This uses the model’s memory again.</p>
      <button class="link" data-action="xray">Run X-ray ${icon('next')}</button>` : ''}
    <h3>Already have model files?</h3>
    <p>Gauge looks in your most recently chosen folder first. It checks each matching GGUF file before running it.</p>
    <button class="link" data-action="models">Choose model folder ${icon('next')}</button>
    <p role="status" class="folder-status"></p>
    <h3>Where it comes from</h3>
    <p>${transfer ? 'Testing downloads ' + [s.modelBytes && 'model files from Hugging Face', s.runtimeBytes && 'llama.cpp from GitHub'].filter(Boolean).join(' and ') + '. ' : ''}Each file is checked against a pinned SHA-256 hash. Chat stays on this computer.</p>
    ${rows([['Original model', model.source], ['File publisher', model.repo], ['License', model.license],
      h.publisherCheckedAt ? ['Publisher checked',time(h.publisherCheckedAt)] : ['Catalog checked', time(h.catalogDate)]])}
    <details><summary>File identifiers</summary>${fileIdentifiers(model.files)}</details>
    <p>${h.indexed} files in the reviewed index · ${h.fits} estimated fits · ${h.measured} with a speed test on this computer.</p>`)
}

function scope(r: Run) {
  if (r.verdict && r.checkLevel) return grades[r.verdict.grade] + ' · ' + tests[r.checkLevel].title
  return r.depth ? `Speed only · ${number(r.depth)} prior tokens` : 'Speed only'
}

export function history(h: Home) {
  const results = h.history.length ? `<p>Open a row to check its hardware, file, settings and date.</p>
    <div class="history">${h.history.map(r => `<button data-action="record" data-id="${esc(r.id)}">
      <span><b>${esc(r.title)}</b><small>${time(r.at)} · ${esc(r.quant)} · ${scope(r)}</small></span>
      <strong>${rate(r.decode)}<small>tokens/s</small></strong>${icon('next')}</button>`).join('')}</div>`
    : '<h3>Nothing on the stove.</h3><p>Your first completed test will appear here. Results stay on this computer.</p>'
  sheet('Test history', `<button class="link" data-action="results">Import earlier Gauge results ${icon('next')}</button>
    <p role="status" class="folder-status"></p>${results}`)
}

export function record(r: Run, comparison?: Home, canReview = false) {
  const compare = comparison?.setup.runtimeId ? changes(comparison.setup, r) : []
  const observed = memoryObservation(r)
  sheet(r.title, `<div class="record-actions">
      <button class="back link" data-action="history">${icon('back')}All tests</button>
      ${r.hasTrace ? `<button class="link" data-action="replay" data-id="${esc(r.id)}">${icon('play')}Replay test</button>` : ''}
    </div>
    ${canReview ? `<button class="link" data-action="review" data-id="${esc(r.id)}">Choose this file on Home ${icon('next')}</button>
      <p>Gauge will check the fit and download size again before you decide.</p>` : ''}
    ${compare.length ? `<p>Different from the setup on Home — ${esc(compare.join(', '))}.</p>` : ''}
    <p>Measured ${time(r.at)} with ${esc(r.method)}. ${sampleWarning(r) ?? `At that speed, writing 500 tokens would take about ${writing(r)}, after loading and reading the prompt.`}</p>
    <h3>${r.checkLevel ? tests[r.checkLevel].title+' answer checks' : 'Correctness'}</h3>
    ${r.verdict ? `<p>${grades[r.verdict.grade]} · ${totals(r)}${r.checkMs == null ? '' : ' in '+duration(r.checkMs)}.</p>` : ''}
    ${checkList(r)}
    ${r.checkLevel ? `<details><summary>How the verdict works</summary>
      <p>Cooking requires every check in this test, at least 15 tokens/s and a first token within two seconds.</p>
      <p>Simmering means the answers passed but the reply was slower or startup timing is missing. A failed check or a speed below 3 tokens/s means Cooked. A short writing sample or an unexpected layer split can leave the test ungraded.</p>
      <p>The test uses temperature 0, seed 123 and no prompt reuse. Chat uses temperature 0.3, reuses the conversation and writes up to 768 tokens per reply.</p>
      <p>${isChat(r.checkLevel) ? 'These are small chat tasks. They don’t measure coding skill.' :
        `${tests[r.checkLevel].detail} The result covers these three examples only.`} A token is a piece of text, sometimes part of a word.</p>
      </details>` : ''}
    <div class="record-actions timing">
      <h3>Timing</h3>
      ${r.checkLevel && r.environment ? `<button class="link" data-action="conditions" data-id="${esc(r.id)}">Compare open apps ${icon('next')}</button>` : ''}
    </div>
    ${rows([
      ['Writing', rate(r.decode) + ' tokens/s'], ['Reading', number(r.prefill) + ' tokens/s'],
      ['First token', duration(r.firstMs)], ['Model load', duration(r.loadMs)],
      ['Prior tokens', number(r.depth)], ['Input / output', number(r.prompt) + ' / ' + number(r.output) + ' tokens'],
      ['Repetitions', String(r.repeats)], ...(r.elapsedMs ? [['Total without download', duration(r.elapsedMs)] as [string,string]] : []), [r.method === 'llama-server · writing v1' ? 'GPU after writing' : 'GPU temperature', r.temperature === null ? 'Not recorded' : number(r.temperature) + ' °C'],
    ])}
    ${observed ? `<p>${esc(observed)}</p>` : ''}
    <div class="record-actions timing">
      <h3>Measured setup</h3>
      <button class="link" data-action="ticket" data-id="${esc(r.id)}">Kitchen ticket ${icon('next')}</button>
    </div>
    ${rows([
      ['Processor', r.cpu], ['Graphics', r.gpu || 'CPU only'], ['Runtime', r.backend + ' · ' + r.build],
      ['File format', r.quant], ['GPU layers requested', r.layers === 99 ? 'All (legacy request)' : String(r.layers)],
      ...(r.reportedLayers == null ? [] : [['GPU layers confirmed', String(r.reportedLayers)] as [string,string]]),
      ['Expert layers on CPU', r.cpuExperts === null ? 'Not recorded' : String(r.cpuExperts)],
      ['Threads', String(r.threads)], ['Cache', r.cache], ['Conversation limit', r.context ? number(r.context) : 'Not recorded'],
    ])}
    <details><summary>SHA-256 by file</summary><p class="hash">${esc(r.identity).split('.').join('<br>')}</p></details>`,r.quant)
}
