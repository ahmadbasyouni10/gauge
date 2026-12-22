import { answerCells, checkList, grades, totals } from './results.js'
import { logo } from './logos.js'
import { changes, chatLevels, estimate, importedSettings, isChat, memoryObservation, sampleWarning, tests } from './prediction.js'
import { icon } from './icons.js'
import { allowance, blocked, device, duration, esc, expertRequest, fileSize, graphicsDetail, number, placementNote, rate, size, testDevice, time, writing } from './format.js'
import type { Home, Run, Variant } from './types.js'
import { checkedRun, writingComparison } from './choice.js'
import { importedSpeed, publisherTime } from './explore-data.js'
import { localTestId } from './local-identities.js'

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
  return files.map((f,i)=>{
    const source = esc(f.source)
    const size = number(f.bytes)+' bytes'
    if (!reviewed || (files.length===1 && f.name===f.source)) return `<p class="hash">${source}<br>${size}<br>${esc(f.sha256)}</p>`
    const part = files.length===1 ? 'File' : 'Part '+number(i+1)
    const loader = f.name===f.source ? '' : `<br><strong>${part} when loaded</strong><br><span class="hash">${esc(f.name)}</span>`
    // Let the hash wrap in two halves without adding a character to a selection.
    const hash = `${esc(f.sha256.slice(0,32))}<wbr>${esc(f.sha256.slice(32))}`
    return `<p><strong>${part} on Hugging Face</strong><br><span class="hash">${source}</span>${loader}<br>${size} · SHA-256<br><span class="hash">${hash}</span></p>`
  }).join('')
}

export function levels(h: Home) {
  const transfer = h.setup.modelBytes + h.setup.runtimeBytes > 0
  const list = chatLevels
  const previous = checkedRun(h)
  sheet('Choose a test', `<p>Each test times a short reply before checking the answers. Home updates the time estimate when you choose.</p>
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

function placementPlan({setup:s,machine:m}: Home) {
  if (!s.layers) return m.unified ? 'The processor uses shared memory for the whole model.' : 'The estimate uses RAM only.'
  const count = s.layers - 1
  const blocks = count === s.model.layers ? `all ${count} blocks` :
    count === 1 ? 'the last block' : `the last ${count} of ${s.model.layers} blocks`
  const request = count ? 'the output layer and '+blocks : 'only the output layer'
  const target = m.unified ? 'the graphics chip using shared memory' : 'the GPU'
  return `Gauge requests ${request} on ${target}.`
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
  const destination = !s.layers ? 'Processor' : s.gpu ? device(s.gpu) + (h.machine.unified ? ' · GPU' : '') : 'GPU unavailable'
  // Only NVIDIA cards have run a real model in Gauge. Say so until someone reports another.
  const maker = !s.layers || s.backend === 'cuda' ? '' : h.machine.unified ? 'Apple' : /AMD|Radeon/i.test(s.gpu ?? '') ? 'AMD' : /Intel|Arc/i.test(s.gpu ?? '') ? 'Intel' : ''
  sheet('Setup details', `<h3>${esc(model.title)}</h3>
    ${model.id.startsWith('hub-') ? `<p>This file comes from ${esc(model.repo)}. Gauge uses its size and the model settings from a reviewed copy at the same revision. It checks the bytes and layout before loading.</p>` : ''}
    <p id="setup-reason" aria-live="polite">${esc(blocked(h) ?? placementPlan(h) + ' Gauge checks free memory again before loading.')}</p>
    ${driver ? `<p>${driver}</p>` : ''}
    ${maker ? `<p>This version hasn’t run a model on a real ${maker} GPU, so treat this plan as a best guess. Your report would help.</p>` : ''}
    ${writingComparison(h)}
    ${rows([
      ['Planned device', destination], ['Model file', model.quant + ' · ' + fileSize(model.files.reduce((n, f) => n + f.bytes, 0))],
      ['Engine', 'llama.cpp · ' + engine], ['Chat', 'Built into Gauge'],
      ['Conversation limit', number(s.context) + ' tokens'], ['Cache format', s.cache.toUpperCase()],
      ['Processor threads', String(s.threads)],
    ])}
    <h3>${tests[h.choices.level].title} test</h3><p>${esc(duration.short)}${transfer ? ' after the download' : ''}</p>
    ${isChat(h.choices.level) ? '' : `<p>${tests[h.choices.level].detail}</p>`}
    <details><summary id="setup-estimate">How we estimated this</summary><p>${esc(duration.basis)}${transfer ? ' Download time depends on your connection.' : ''}</p></details>
    <h3>Memory and disk space</h3><p>Estimated for ${number(s.context)} tokens. ${s.gpuNeeded?esc(placementNote(s)):''} ${s.loadingRam ? 'Windows can also keep a copy of the file in memory while loading it.' : 'Actual use varies as the model loads.'}</p>
    ${rows([
      ...(s.gpuNeeded ? [['GPU memory', size(s.gpuNeeded)] as [string,string]] : []),
      [h.machine.unified ? 'Shared memory' : 'RAM while running', size(s.ramNeeded)],
      ...(s.loadingRam ? [['RAM with the file loaded', size(s.loadingRam)+' total']] as [string,string][] : []),
      ['Additional disk space', space], ['Maximum download', !s.runtimeId ? 'Unknown' : transfer ? allowance(transfer) : 'None'],
      ...(s.localCopyBytes ? [['Temporary local copy',fileSize(s.localCopyBytes)]] as [string,string][] : []),
    ])}
    ${s.resumableBytes && !s.blocked ? `<p>${size(s.resumableBytes)} of model data is already on disk. Gauge tries to resume. The server may still send the whole file.</p>` : ''}
    ${s.localCopyBytes ? '<p>The loader needs the parts together under different names. Gauge copies them from your cache for each session and clears the copy when it stops.</p>' : ''}
    ${observed ? `<p>${esc(observed)}</p>` : ''}
    ${s.bundledCpu && s.runtimeId ? `<details><summary id="setup-runtime">CPU engine fingerprint</summary><p class="hash">${esc(s.runtimeId)}</p></details>` : ''}
    ${s.installed && !s.bundledCpu && !s.runtimeBytes && !s.blocked && !h.machine.busy ? `<h3>See the model work, step by step</h3>
      <p id="xray-note">Reload the model to trace a short prompt and one token. X-ray doesn’t time or save the run.</p>
      <button class="link" data-action="xray" aria-describedby="xray-note">Run X-ray ${icon('next')}</button>` : ''}
    <h3>Already have model files?</h3>
    <p>Gauge checks common Ollama, LM Studio and Hugging Face folders. Choose the folder with your GGUF files to check it first.</p>
    <button class="link" data-action="models">Choose model folder ${icon('next')}</button>
    <p role="status" class="folder-status"></p>
    <h3>Where it comes from</h3>
    <p>${transfer ? 'When you start the test, Gauge downloads ' + [s.modelBytes && 'model files from Hugging Face', s.runtimeBytes && 'llama.cpp from GitHub'].filter(Boolean).join(' and ') + '. ' : ''}Each file is checked against a pinned SHA-256 hash. Chat stays on this computer.</p>
    ${rows([['Original model', model.source], ['File publisher', model.repo], ['License', model.license],
      h.publisherCheckedAt ? ['Publisher checked',publisherTime(h.publisherCheckedAt)] : ['File index dated',publisherTime(h.catalogDate)]])}
    <details><summary id="setup-files">File identifiers</summary>${fileIdentifiers(model.files)}</details>`)
}

export function measuredDevices(r: Run): [string,string][] {
  return [
    ['Processor', r.cpu || 'Not recorded'], ['Graphics', r.backend === 'cpu' ? 'CPU only' : r.gpu || 'Not recorded'],
    ...(r.backend === 'cpu' && r.gpu ? [['Detected card',r.gpu] as [string,string]] : []),
  ]
}

export function importedTest(r: Run, source = '') {
  return `<h3>Imported speed test</h3>
    <p>Measured <time>${time(r.at)}</time> with llama-bench.${source ? '<br>'+esc(source) : ''}</p>
    <p>This test didn’t check answers.</p>`
}

function headline(r: Run) {
  return `<div class="record-head">${logo(r.title,'l')}
    <div><strong>${rate(r.decode)}</strong> tokens/s<p>${r.verdict ? grades[r.verdict.grade]+' · '+totals(r) : 'Speed only'}</p></div>${answerCells(r)}</div>`
}

export function record(r: Run, comparison?: Home, canReview = false, onHome = false) {
  const compare = comparison?.setup.runtimeId ? changes(comparison.setup, r, comparison.machine) : []
  const observed = memoryObservation(r)
  const current = onHome && comparison && (!r.checkLevel || comparison.choices.level === r.checkLevel)
  const source = testDevice(r)
  const imported = importedSpeed(r)
  const id = localTestId(r)
  sheet(r.title, `<div class="record-actions">
      <button class="back link" data-action="history" data-id="${esc(r.id)}">${icon('back')}All tests</button>
      ${r.hasTrace ? `<button class="link" data-action="replay" data-id="${esc(r.id)}">${icon('play')}Replay test</button>` : ''}
    </div>
    ${headline(r)}
    ${canReview ? `<button class="secondary" data-action="review" data-id="${esc(r.id)}">${current ? 'Recheck fit on Home' : 'Choose this file on Home'} ${icon('next')}</button>
      ${current ? '' : '<p>Gauge will check the fit and download size again before you decide.</p>'}` : ''}
    ${imported ? importedTest(r,source) : `<p>Measured <time>${time(r.at)}</time>${source ? (r.backend === 'cpu' ? '<br>' : ' · ')+esc(source) : ''}</p>
    <h3>${r.checkLevel ? tests[r.checkLevel].title+' answer checks' : 'Correctness'}</h3>
    ${r.verdict ? `<p>${grades[r.verdict.grade]} · ${totals(r)}${r.checkMs == null ? '' : ' in '+duration(r.checkMs)}.</p>` : ''}
    ${checkList(r)}`}
    ${r.checkLevel ? `<details><summary>How the verdict works</summary>
      <p>Cooking requires every check in this test, at least 15 tokens/s and a reply that starts within two seconds.</p>
      <p>Simmering means the answers passed but the reply was slower or startup timing is missing. A failed check or a speed below 3 tokens/s means Cooked. A short writing sample or an unexpected layer split can leave the test ungraded.</p>
      <p>The test uses temperature 0, seed 123 and no prompt reuse. Chat uses temperature 0.3, reuses the conversation and writes up to 768 tokens per reply.</p>
      <p>${isChat(r.checkLevel) ? 'These are small chat tasks. They don’t measure coding skill.' :
        `${tests[r.checkLevel].detail} The result covers these three examples only.`} A token is a piece of text, sometimes part of a word.</p>
      </details>` : ''}
    <div class="record-actions timing">
      <h3>Timing</h3>
      ${r.checkLevel && r.environment ? `<button class="link" data-action="conditions" data-id="${esc(r.id)}">How open apps affect speed ${icon('next')}</button>` : ''}
    </div>
    <p>${sampleWarning(r) ?? `At the measured rate, writing 500 tokens would take about ${writing(r)} after startup.`}</p>
    ${rows([
      ...(imported ? [] : [['Method', r.method] as [string,string]]),
      ['Writing', rate(r.decode) + ' tokens/s'], ['Reading', number(r.prefill) + ' tokens/s'],
      ['Reply starts after', duration(r.firstMs)], ['Model load', duration(r.loadMs)],
      ['Prior tokens', number(r.depth)], ['Input / output', number(r.prompt) + ' / ' + number(r.output) + ' tokens'],
      ['Repetitions', String(r.repeats)], ...(r.elapsedMs ? [['Total without download', duration(r.elapsedMs)] as [string,string]] : []), [r.method === 'llama-server · writing v1' ? 'GPU after writing' : 'GPU temperature', r.temperature === null ? 'Not recorded' : number(r.temperature) + ' °C'],
    ])}
    ${observed ? `<p>${esc(observed)}</p>` : ''}
    <div class="record-actions timing">
      <h3>Measured setup</h3>
      <button class="link" data-action="ticket" data-id="${esc(r.id)}">Kitchen ticket ${icon('next')}</button>
    </div>
    ${compare.length ? `<p>${imported ? esc(importedSettings(compare)) : 'Different from the setup on Home — '+esc(compare.join(', '))+'.'}</p>` : ''}
    ${rows([
      ...measuredDevices(r),
      ['Runtime', r.backend + ' · ' + r.build],
      ['File format', r.quant], ['GPU layers requested', r.layers === 99 ? 'All (legacy request)' : String(r.layers)],
      ...(r.reportedLayers == null ? [] : [['GPU layers reported', String(r.reportedLayers)] as [string,string]]),
      ['CPU expert request', expertRequest(r.cpuExperts)],
      ['Threads', String(r.threads)], ['Cache', r.cache], ['Conversation limit', r.context ? number(r.context) : 'Not recorded'],
    ])}
    <details><summary>${id ? 'Local test ID and file hashes' : 'SHA-256 by file'}</summary>
      ${id ? `<label>Test ID for the Gauge CLI<input class="test-id" readonly spellcheck="false" value="${esc(id)}"></label>
        <p>SHA-256 by file</p>` : ''}
      <p class="hash">${esc(r.identity).split('.').join('<br>')}</p></details>`,r.quant)
}
