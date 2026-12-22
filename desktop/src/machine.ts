import { api } from './bridge.js'
import { estimateTable, showSplit } from './buffers.js'
import { fileKey, matchesFile } from './matching.js'
import { device, esc, fileSize, memorySize, placementNote, rate, time } from './format.js'
import { icon } from './icons.js'
import { logo } from './logos.js'
import { Part, parts, Signal, stamp, telemetry } from './instruments.js'
import { memoryObservation } from './prediction.js'
import { displayGpu, layerNames, memory, memoryBudget, rateAt } from './split.js'
import type { Home, Machine, Variant } from './types.js'
import type { Tuning } from './fluid.js'

function picker(h: Home) {
  const id = h.setup.model.id
  return `<label class="picker" data-tip="File sizes come from Hugging Face. List dated ${time(h.catalogDate,true)}.">
    ${logo(h.setup.model.title,'m')}<span>${esc(h.setup.model.title)}</span><small>${esc(h.setup.model.quant)}</small>${icon('down')}
    <select aria-label="Preview a model" id="preview-file">
      ${h.projection.files.map(f => `<option value="${esc(f.id)}" ${f.id === id ? 'selected' : ''}>
        ${esc(f.title)} · ${esc(f.quant)} · ${fileSize(f.bytes)}</option>`).join('')}
    </select>
  </label>`
}

function matchesPreview(h: Home, id: string, model: Variant) {
  if (model.id !== id) return false
  if (id === h.setup.model.id) return matchesFile(fileKey(h.setup.model),model)
  const file = h.projection.files.find(f=>f.id === id)
  return file && matchesFile(file,model) && file.bytes === model.files.reduce((n,f)=>n+f.bytes,0)
}

function marks(points: Home['projection']['points'], auto: number) {
  const max = points.length-1
  const ticks = points.map((p,i) =>
    `<i style="left:${i*100/max}%" data-ok="${!p.blocked}" data-auto="${i === auto}" data-measured="${!!p.measurement}"></i>`
  )
  // Draw one hatched interval per contiguous group of unavailable positions.
  for (let first = 0; first <= max; first++) {
    if (!points[first]!.blocked) continue
    const left = Math.max(0,first-.5)
    const reason = points[first]!.blocked
    while (points[first+1]?.blocked === reason) first++
    const right = Math.min(max,first+.5)
    ticks.push(`<b data-unknown="${reason === 'memoryUnknown'}" style="left:${left*100/max}%;width:${(right-left)*100/max}%"></b>`)
  }
  return ticks.join('')
}

function lostPlacement(h: Home) {
  return h.setup.layers > 0 && h.projection.points.length === 1
}

function slider(h: Home) {
  const {points, auto} = h.projection
  const max = points.length - 1
  if (lostPlacement(h)) return `<div class="no-split">
    <h2>Graphics card unavailable</h2>
    <p>Your GPU selection can’t run here. This estimate shows the same model on your processor.</p>
  </div>`
  if (!max || h.machine.unified) return `<div class="no-split">
    <h2>${h.machine.unified ? 'One shared pool' : 'Using the processor'}</h2>
    <p>${h.machine.unified ? 'The processor and graphics chip share this memory. Moving work between them won’t add space.'
      : h.setup.graphicsIssue ? 'The graphics card reports its memory, but the engine can’t use it. See Setup details on Home.'
      : h.machine.gpus.length ? 'Gauge couldn’t confirm a usable graphics card and its free memory.'
      : 'The whole model runs in RAM.'}</p>
  </div>`
  return `<div class="split">
    <div><h2><label for="layers">Where the model runs</label></h2>
      <button class="link" id="auto" title="Use the automatic split of ${auto} layers on the GPU">${icon('refresh')}Auto</button>
    </div>
    <div class="rail">
      <div class="marks" aria-hidden="true">${marks(points,auto)}</div>
      <input type="range" id="layers" min="0" max="${max}" step="1" value="${h.setup.layers}" aria-describedby="split-help">
    </div>
    <div class="ends"><span>Processor</span><output for="layers" aria-live="off"></output><span>GPU</span></div>
    <p hidden id="split-help">Move right to put more layers on the GPU. Moving the slider does not run a test.</p>
    <p hidden id="split-deficit"></p>
  </div>`
}

function splitWarning(h: Home, blocked: string | null, {ram,gpu}: ReturnType<typeof memory>, simulated: boolean) {
  if (!blocked) return
  const {points,files} = h.projection
  const fit = points.some(point => !point.blocked)
  const system = memoryBudget(ram)
  const host = h.machine.unified ? 'shared memory' : 'RAM'
  // Every placement needs RAM. A positive remainder alone doesn't
  // mean the planner found any usable file on this computer.
  let recheck = ''
  if (!fit && system && ram.total) {
    const bytes = h.setup.model.files.reduce((sum,file)=>sum+file.bytes,0)
    const smaller = files.some(file=>file.bytes < bytes)
    const total = ram.total
    const overRam = points.every(p=>p.ramNeeded+p.reserveRam>total)
    const exceedsCapacity = overRam || points.every(p=>p.ramNeeded+p.reserveRam>total ||
      (gpu?.total && p.gpuNeeded+p.reserveGpu>gpu.total))
    if (exceedsCapacity && !simulated) {
      const limit = overRam ? `${memorySize(total)} of ${host}` : 'the installed memory at every split'
      const next = !smaller ? 'Try another model.' :
        system.room<=0 ? 'Free memory and try a smaller file.' : 'Try a smaller file.'
      recheck = `With memory kept for other apps, it needs more than ${limit}. ${next}`
    } else if (system.room <= 0 || h.fits === 0 || !smaller) {
      recheck = simulated ? 'No placement fits this simulation.' : 'Close other apps, then check again.'
    }
  }
  if (blocked === h.setup.graphicsIssue || blocked === 'gpuUnknown') {
    const cause = blocked === 'vcRuntime' ? 'Missing Windows runtime.'
      : blocked === 'libcuda.so.1' ? 'NVIDIA library missing.'
      : blocked === 'libvulkan.so.1' ? 'Vulkan library missing.'
      : blocked === 'gpuUnknown' ? 'Graphics card unavailable.' : 'Driver unavailable.'
    return {title:'GPU blocked', note:fit ? `${cause} Choose Auto for the processor.` : `${cause} ${recheck || 'Try a smaller model.'}`}
  }
  const graphics = gpu && memoryBudget(gpu)
  if (blocked === 'memoryUnknown' || (blocked === 'gpu' ? !graphics : !system)) {
    return {title:'Memory unknown', note:`Free ${!system ? host : 'GPU memory'} is unknown.`}
  }
  // The planner returns one reason even when both pools are short.
  const short = []
  if (system?.deficit) short.push({pool:host, detail:system.detail})
  if (graphics?.deficit) short.push({pool:'GPU memory', detail:graphics.detail})
  const note = recheck || (points.length === 1 || h.machine.unified ? 'Close apps or choose a smaller file.'
    : !fit || short.length > 1 ? 'Choose a smaller file.' : blocked === 'gpu' ? 'Drag the slider left.' : 'Drag the slider right.')
  const deficit = short.map(({pool,detail}) => `${pool} ${detail.replace('<','under ')}.`).join(' ')
  const pool = short.length > 1 ? 'RAM or GPU memory' : short[0]?.pool ?? (blocked === 'gpu' ? 'GPU memory' : host)
  const issue = `Not enough ${pool}.`
  return {title:'Doesn’t fit', note, deficit:deficit || issue, alert:`${issue} ${note}`, freeable:!simulated && note.startsWith('Close')}
}

export function machineView(h: Home, live: boolean, profile = '') {
  const {machine: m} = h
  const {model:f,context} = h.setup
  const gpu = displayGpu(h)
  const source = profile ? 'Simulation only' : live || m.unavailable ? 'Memory check' : 'Estimated from the file, not measured'
  const basis = profile ? 'No tests or downloads' : live ? '' : (m.unavailable ? 'Failed at ' : 'Checked at ')+stamp(m.at)
  return `<section class="inspector" data-live="${live}" data-simulated="${!!profile}">
    <div class="toolbar">
      <h1>${live ? (profile ? 'Simulated computer' : 'This computer') : picker(h)}</h1>
      <div class="segments" role="group" aria-label="Memory view">
        <button data-mode="live" aria-pressed="${live}">${profile ? 'Baseline' : 'Live'}</button>
        <button data-mode="preview" aria-pressed="${!live}">With model</button>
      </div>
    </div>
    <div class="origin"><div id="reading-source">${source}</div><span id="monitor-status" role="status"></span><span id="basis">${basis}</span></div>
    ${parts(gpu && device(gpu.name), device(m.cpu), m.unified)}
    ${live ? telemetry(gpu?.vendor === 'nvidia' && gpu.backend === 'cuda',!!profile) : m.unavailable ? '' : `<div class="controls">
      ${slider(h)}
      <p class="sr" id="split-alert" role="status"></p>
      <div class="forecast">
        <div><strong id="speed"></strong><p id="speed-note"></p><button class="link" id="recheck" hidden>${icon('refresh')}Check again</button></div>
        ${profile ? '' : `<button class="primary" id="apply">${lostPlacement(h) ? 'Use the processor' : 'Use this setup'}</button>`}
      </div>
    </div>
    <details class="method"><summary>How this estimate works</summary>
      <div class="method-columns"><div>
        ${estimateTable(h)}
        <p>Model needs include weights, memory for ${context.toLocaleString('en-US')} tokens and runtime buffers. Loading can leave file pages in RAM.</p>
        ${h.projection.points.length > 1 && !m.unified ? `<p>${esc(placementNote(h.setup))}</p>` : ''}
        ${f.experts ? '<p>All experts are included. The actual working set can be smaller.</p>' : ''}
      </div><div>
        <h3>What the colors mean</h3>
        <p>${profile ? 'Simulated' : time(m.at)} · In the bars, grey is memory other apps hold and blue is what this model adds. “Model needs” includes any spill. Each figure rounds separately.</p>
        <p>The dashed line on the drawing marks where usable space ends. Stripes show how much of the reserve fits.</p>
        <p id="reserve-detail" hidden></p>
        ${h.projection.points.length > 1 && !m.unified ? `<p>The slider counts ${f.layers} layers plus the output. The dot above marks Auto. Below, stripes mark unavailable splits and dots mean a missing reading.</p>` : ''}
        <p id="memory-observed" hidden></p>
        <p id="speed-method"></p>
      </div></div>
    </details>`}
  </section>`
}

export type Switch = (h: Home, live: boolean, focus: string) => void

export class Inspector {
  private readonly gpu?: Part
  private readonly ram: Part
  private readonly signal?: Signal
  private readonly range: HTMLInputElement | null
  private readonly status: HTMLElement
  private readonly controller = new AbortController()
  private request = 0
  private current: number
  private hasReading = false
  private warning = ''
  private paused = ''

  constructor(private host: HTMLElement, private h: Home, readonly live: boolean,
              swap: Switch, apply: (n: number | null) => void, tuning?: Tuning, readonly profile = '') {
    this.current = h.setup.layers
    const options = {signal:this.controller.signal}
    const video = host.querySelector<HTMLElement>('#video')
    if (video) this.gpu = new Part(video, tuning)
    this.ram = new Part(host.querySelector<HTMLElement>('#system')!, tuning)
    if (h.machine.unavailable) {
      this.ram.read({total:null,used:null})
      if (!live) host.querySelector('#system .explain')!.textContent = 'Switch to Live to try again.'
    }
    this.status = host.querySelector('#monitor-status')!
    this.range = host.querySelector<HTMLInputElement>('#layers')
    const select = host.querySelector<HTMLSelectElement>('#preview-file')
    const button = host.querySelector<HTMLButtonElement>('#apply')
    const auto = host.querySelector<HTMLButtonElement>('#auto')
    const recheck = host.querySelector<HTMLButtonElement>('#recheck')
    let manual = h.choices.layers != null
    let pendingLive: boolean | undefined
    let fileChanged = false
    const failed = (reason = '') => {
      pendingLive = undefined
      delete this.status.dataset.checking
      if (select) select.value = h.setup.model.id
      this.warning = fileChanged ? 'Catalog file changed. Check it again on Home.' : reason
      this.updateStatus()
      // An unavailable retry cannot confirm a file we already know changed.
      if (fileChanged) return
      if (auto) auto.disabled = false
      if (recheck) recheck.disabled = false
      if (this.range) this.range.disabled = false
      if (!live) this.draw(false)
    }
    const load = async (id: string, mode: boolean, focus: string) => {
      const turn = ++this.request
      const origin = document.activeElement
      pendingLive = mode
      this.status.dataset.checking = 'true'
      if (auto) auto.disabled = true
      if (recheck) recheck.disabled = true
      this.updateStatus()
      if (this.range) this.range.disabled = true
      if (button) button.disabled = true
      try {
        // Processor only is a device choice. A GPU layer count belongs to one file.
        const layers = manual && (this.current === 0 || id === h.setup.model.id) ? this.current : null
        const inputs = {...h.choices, selected:id, layers}
        const next = await (this.profile ? api.simulate(this.profile,inputs) : api.review(inputs,h))
        if (turn !== this.request) return
        if (!matchesPreview(h,id,next.setup.model)) {
          fileChanged = true
          return failed()
        }
        if (layers === 0 && (next.setup.layers !== 0 || next.setup.backend !== 'cpu' || next.setup.gpu != null))
          return failed('Couldn’t confirm a processor-only setup. Try again.')
        // A Tab during the check belongs to the reader. Rebuilding the inspector
        // also replaces the header and returns the viewport to the top.
        const active = document.activeElement
        const history = active?.closest('dialog[open]')
        const moved = active && active !== origin && [
          '.skip', 'header [data-action=history]', 'header [data-action=theme]',
          '[data-mode=live]', '[data-mode=preview]', '#preview-file', '.method summary',
        ].find(selector => active.matches(selector))
        const reading = active?.closest('.method[open]')
        swap(next, mode, moved ? '' : focus)
        if (history) {
          const trigger = document.querySelector<HTMLElement>('header [data-action=history]')
          history.addEventListener('close',()=>{
            if (document.activeElement === document.body || history.contains(document.activeElement)) trigger?.focus()
          },{once:true})
        } else if (moved) {
          if (reading) host.querySelector('.method')?.setAttribute('open','')
          const target = document.querySelector<HTMLElement>(moved) ?? host.querySelector<HTMLElement>(focus)
          target?.focus()
        }
      } catch {
        if (turn !== this.request) return
        failed(live ? 'Couldn’t check this model. Try again.'
          : this.hasReading ? 'Couldn’t refresh memory. Showing the last reading.' : 'Couldn’t refresh memory.')
      }
    }
    for (const mode of host.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
      mode.addEventListener('click', () => {
        const next = mode.dataset.mode === 'live'
        const requested = pendingLive ?? (this.warning ? undefined : live)
        if (next !== requested) void load(select?.value ?? h.setup.model.id, next, `[data-mode="${mode.dataset.mode}"]`)
      }, options)
    }
    if (live) {
      this.signal = new Signal(host.querySelector<HTMLElement>('.telemetry')!,this.profile ? 'Fixed sample' : undefined)
      this.sample(h.machine)
    } else {
      select?.addEventListener('change', () => void load(select.value, false, '#preview-file'), options)
      // Zoom can move the rail between the two diagrams while it still owns
      // the keyboard. Honour its scroll margins without interrupting a drag.
      const revealSplit = () => {
        if (!this.range?.matches(':focus-visible')) return
        const {top} = this.range.getBoundingClientRect()
        const {bottom} = host.querySelector('.ends')!.getBoundingClientRect()
        const bar = document.querySelector('#bar')!.getBoundingClientRect()
        if (top<bar.bottom+4 || bottom>innerHeight) this.range.scrollIntoView({block:'nearest'})
      }
      window.addEventListener('resize',revealSplit,options)
      this.range?.addEventListener('keydown', event => {
        if (['Home','End','PageUp','PageDown','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) revealSplit()
      },options)
      this.range?.addEventListener('input', () => {
        if (this.range?.disabled) return
        manual = true
        this.draw(true)
      }, options)
      auto?.addEventListener('click', () => {
        if (!this.range || this.range.disabled) return
        manual = false
        this.range.value = String(h.projection.auto)
        this.draw(true)
      }, options)
      recheck?.addEventListener('click', () => {
        const preview = '[data-mode="preview"]'
        void load(h.setup.model.id, false, preview).then(() => {
          if (document.activeElement?.matches(preview)) document.querySelector<HTMLElement>('#recheck:not([hidden])')?.focus()
        })
      }, options)
      button?.addEventListener('click', () => {
        if (pendingLive === undefined && !button.disabled) apply(lostPlacement(h) ? 0 : manual ? this.current : null)
      }, options)
      this.draw(false)
    }
  }

  private draw(drag: boolean) {
    const h = this.h
    if (h.machine.unavailable) return
    // A processor preview must not change the requested placement on a trip to Live.
    const n = this.range?.valueAsNumber ?? (lostPlacement(h) ? 0 : h.setup.layers)
    const p = h.projection.points[n]!
    if (p.contextMemory) showSplit(this.host, p.contextMemory)
    const max = h.projection.points.length-1
    const pools = memory(h,p)
    const {ram,gpu} = pools
    const warning = splitWarning(h,p.blocked,pools,!!this.profile)
    const impulse = drag && max ? (n-this.current)/max : 0
    if (this.range) this.current = n
    const video = gpu && this.gpu?.read({...gpu, sensor:null}, impulse, !!h.setup.graphicsIssue)
    this.hasReading = this.ram.read({...ram, sensor:null}, -impulse) || !!video
    if (this.range) {
      const description = layerNames(n,max)
      this.range.setAttribute('aria-valuetext',description)
      // Edge can expose just the native number. Keep the current deficit and
      // visible advice in the description, but speak the advice only on change.
      const deficit = this.host.querySelector('#split-deficit')!
      const amount = warning?.deficit ?? ''
      if (deficit.textContent !== amount) deficit.textContent = amount
      const help = warning ? 'split-deficit speed-note' : 'split-help'
      if (this.range.getAttribute('aria-describedby') !== help) this.range.setAttribute('aria-describedby',help)
      this.host.querySelector('output')!.textContent = description
      this.range.closest<HTMLElement>('.rail')!.style.setProperty('--ratio', String(n/max))
    }
    const alert = this.host.querySelector('#split-alert')!
    const message = warning?.alert ?? warning?.note ?? (alert.textContent ? 'Within budget.' : '')
    if (alert.textContent !== message) alert.textContent = message
    const speed = rateAt(h,n)
    const result = this.host.querySelector<HTMLElement>('#speed')!
    result.textContent = warning?.title ?? (speed ? `${rate(speed.speed)} tokens/s` : 'Speed unknown')
    result.dataset.fault = String(!!p.blocked)
    const note = this.host.querySelector<HTMLElement>('#speed-note')!
    const advice = warning ? warning.note
      : speed ? `${speed.measured ? 'Measured' : 'Estimated'}${lostPlacement(h) ? ' on processor' : ''} · ${time(speed.when, true)}`
      : this.profile ? this.profile === 'offline' ? 'Offline. No files available.' : 'No tests in simulation.'
      : this.range ? 'Test this split on Home.' : 'Test this model on Home.'
    if (note.textContent !== advice) note.textContent = advice
    this.host.querySelector<HTMLElement>('#recheck')!.hidden = !warning?.freeable
    const apply = this.host.querySelector<HTMLButtonElement>('#apply')
    if (apply) apply.disabled = !!p.blocked
    const measured = p.measurement && h.history.find(r=>r.id === p.measurement)
    const actual = measured && memoryObservation(measured)
    const observed = this.host.querySelector<HTMLElement>('#memory-observed')!
    observed.hidden = !actual
    observed.textContent = actual || ''
    const added = measured && (measured.memoryChange?.vramBytes ?? measured.memoryChange?.ramBytes)
    if (!this.profile && !this.h.machine.unavailable) this.host.querySelector('#reading-source')!.textContent = added
      ? `Estimated from the file. Its test added ${memorySize(added)}.` : 'Estimated from the file, not measured'
    const detail = this.host.querySelector<HTMLElement>('#reserve-detail')!
    const held = [
      this.ram.reserveDetail && `${h.machine.unified ? 'Shared memory' : 'RAM'} kept for apps · ${this.ram.reserveDetail}`,
      this.gpu?.reserveDetail && `GPU memory kept for apps · ${this.gpu.reserveDetail}`,
    ].filter(Boolean).join(' ')
    detail.hidden = !held
    detail.textContent = held
    this.host.querySelector('#speed-method')!.textContent = speed?.basis ?? 'Speed needs a matching test or two nearby tests of this file, engine, settings and desktop load.'
  }

  // A sensor poll can clear an outage, but only a new quote can clear a file error.
  private updateStatus() {
    const message = this.status.dataset.checking ? 'Checking memory…' : [this.warning,this.paused].filter(Boolean).join(' ')
    if (this.status.textContent !== message) this.status.textContent = message
  }

  sample(machine: Machine) {
    if (!this.live) return
    if (machine.unavailable) return this.stale()
    if (!this.hasReading && machine.cpu) this.host.querySelector('#system figcaption strong')!.textContent = device(machine.cpu)
    this.gpu?.meter.pause(false)
    this.ram.meter.pause(false)
    const {gpu,ram,sensor} = memory(this.h,undefined,machine)
    // A probe can succeed with only a CPU name and installed capacity.
    // Only values shown in the instruments can support a paused reading.
    const system = this.ram.read(ram)
    const video = gpu && this.gpu?.read(gpu)
    if (!gpu) this.gpu?.clearDevice()
    const driver = sensor && this.signal?.sample({...sensor, ms:machine.at,
      thermalSlowdown: sensor.hwThermalSlowdown || sensor.swThermalSlowdown})
    if (!sensor) {
      this.signal?.interrupt()
      this.signal?.plot([])
    }
    this.hasReading = system || !!video || !!driver
    if (!this.profile) {
      const source = this.host.querySelector('#reading-source')!
      const label = this.hasReading ? 'Measured' : 'No readings'
      if (source.textContent !== label) source.textContent = label
      this.host.querySelector('#basis')!.innerHTML = stamp(machine.at)
    }
    this.paused = ''
    this.updateStatus()
  }

  stale() {
    this.signal?.interrupt()
    this.paused = this.hasReading ? 'Readings paused. Showing the last sample.'
      : this.host.querySelector('#basis time') ? 'Waiting to retry…' : 'Waiting for the first reading…'
    this.updateStatus()
    this.gpu?.meter.pause(true)
    this.ram.meter.pause(true)
  }

  tune(t: Tuning) {
    this.gpu?.meter.tune(t)
    this.ram.meter.tune(t)
  }

  dispose() {
    this.request++
    this.controller.abort()
    this.gpu?.meter.dispose()
    this.ram.meter.dispose()
  }
}
