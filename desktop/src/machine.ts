import { api } from './bridge.js'
import { device, esc, number, size, time } from './format.js'
import { icon } from './icons.js'
import { Part, parts, Signal, stamp, telemetry } from './instruments.js'
import { displayGpu, layerNames, memory, rateAt } from './split.js'
import type { Home, Machine } from './types.js'
import type { Tuning } from './fluid.js'

function picker(h: Home) {
  const id = h.setup.model.id
  return `<label class="picker">
    <span>${esc(h.setup.model.title)}</span><small>${esc(h.setup.model.quant)}</small>${icon('down')}
    <select aria-label="Preview a model" id="preview-file">
      ${h.projection.files.map(f => `<option value="${esc(f.id)}" ${f.id === id ? 'selected' : ''}>
        ${esc(f.title)} · ${esc(f.quant)} · ${size(f.bytes)}</option>`).join('')}
    </select>
  </label>`
}

function slider(h: Home) {
  const {points, auto} = h.projection
  const max = points.length - 1
  if (!max || h.machine.unified) return `<div class="no-split">
    <h2>${h.machine.unified ? 'One shared pool' : 'Using the processor'}</h2>
    <p>${h.machine.unified ? 'The processor and graphics chip use the same memory. Moving layers won’t free a second pool.'
      : 'No separate graphics memory is available to split this model across.'}</p>
  </div>`
  return `<div class="split">
    <div><h2><label for="layers">Where the model runs</label></h2>
      <button class="link" id="auto" title="Use the automatic split of ${auto} layers on the GPU">${icon('refresh')}Auto</button>
    </div>
    <div class="rail">
      <div class="marks" aria-hidden="true">${points.map((p,i) =>
        `<i data-ok="${!p.blocked}" data-auto="${i === auto}" data-measured="${!!p.measurement}"></i>`
      ).join('')}</div>
      <input type="range" id="layers" min="0" max="${max}" step="1" value="${h.setup.layers}" aria-describedby="split-help">
    </div>
    <div class="ends"><span>Processor</span><output for="layers"></output><span>GPU</span></div>
    <p class="sr" id="split-help">Move right to put more layers on the GPU. Moving the slider does not run a test.</p>
  </div>`
}

export function machineView(h: Home, live: boolean) {
  const {machine: m} = h
  const gpu = displayGpu(h)
  return `<section class="inspector" data-live="${live}">
    <div class="toolbar">
      <div><button class="link" data-action="home">${icon('back')}Home</button>
        <h1>${live ? 'This computer' : picker(h)}</h1>
      </div>
      <div class="segments" role="group" aria-label="Memory view">
        <button data-mode="live" aria-pressed="${live}">Live</button>
        <button data-mode="preview" aria-pressed="${!live}">With model</button>
      </div>
    </div>
    <div class="origin">${live ? 'Measured' : 'Estimated after loading'}<span id="basis">${live ? '' : 'From readings at '}${stamp(m.at)}</span></div>
    ${parts(gpu && device(gpu.name), device(m.cpu), m.unified)}
    ${live ? telemetry() : `<div class="controls">
      ${slider(h)}
      <div class="forecast">
        <div><strong id="speed"></strong><p id="speed-note"></p></div>
        <button class="primary" id="apply">Use setup</button>
      </div>
    </div>
    <details class="method"><summary>How this estimate works</summary>
      <p id="method"></p><p id="speed-method"></p>
    </details>`}
    <p id="monitor-status" role="status"></p>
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

  constructor(private host: HTMLElement, private h: Home, readonly live: boolean,
              swap: Switch, apply: (n: number | null) => void, tuning?: Tuning) {
    this.current = h.setup.layers
    const options = {signal:this.controller.signal}
    const video = host.querySelector<HTMLElement>('#video')
    if (video) this.gpu = new Part(video, tuning)
    this.ram = new Part(host.querySelector<HTMLElement>('#system')!, tuning)
    this.status = host.querySelector('#monitor-status')!
    this.range = host.querySelector<HTMLInputElement>('#layers')
    const select = host.querySelector<HTMLSelectElement>('#preview-file')
    const button = host.querySelector<HTMLButtonElement>('#apply')
    const load = async (id: string | null, mode: boolean, focus: string) => {
      const turn = ++this.request
      this.status.textContent = 'Checking memory…'
      if (button) button.disabled = true
      try {
        const next = await api.home({...h.choices, selected:id, layers:id === h.choices.selected ? h.choices.layers : null})
        if (turn === this.request) swap(next, mode, focus)
      } catch {
        if (turn !== this.request) return
        this.status.textContent = 'Readings stopped. Try again or go back to Home.'
        if (select) select.value = h.setup.model.id
      }
    }
    for (const mode of host.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
      mode.addEventListener('click', () => {
        const next = mode.dataset.mode === 'live'
        if (next !== live) void load(h.choices.selected, next, `[data-mode="${mode.dataset.mode}"]`)
      }, options)
    }
    if (live) {
      this.signal = new Signal(host.querySelector<HTMLElement>('.telemetry')!)
      this.sample(h.machine)
    } else {
      select?.addEventListener('change', () => void load(select.value, false, '#preview-file'), options)
      this.range?.addEventListener('input', () => this.draw(true), options)
      host.querySelector('#auto')?.addEventListener('click', () => {
        if (!this.range) return
        this.range.value = String(h.projection.auto)
        this.draw(true)
      }, options)
      button?.addEventListener('click', () => apply(
        this.current === h.projection.auto ? null : this.current), options)
      this.draw(false)
    }
  }

  private draw(drag: boolean) {
    const h = this.h
    const n = this.range?.valueAsNumber ?? h.projection.auto
    const p = h.projection.points[n]!
    const max = h.projection.points.length-1
    const {ram,gpu} = memory(h,p)
    const impulse = drag && max ? (n-this.current)/max : 0
    this.current = n
    if (gpu) this.gpu?.read(gpu, impulse)
    this.ram.read(ram, -impulse)
    if (this.range) {
      const description = layerNames(n,max)
      this.range.setAttribute('aria-valuetext', description)
      this.host.querySelector('output')!.textContent = description
      this.range.closest<HTMLElement>('.rail')!.style.setProperty('--ratio', String(n/max))
    }
    const speed = rateAt(h,n)
    const result = this.host.querySelector<HTMLElement>('#speed')!
    result.textContent = p.blocked ? (p.blocked === 'memoryUnknown' ? 'Memory unknown' : 'Over budget') :
      speed ? `${number(speed.speed)} tokens/s` : 'Speed unknown'
    result.dataset.fault = String(!!p.blocked)
    const note = this.host.querySelector<HTMLElement>('#speed-note')!
    const fit = h.projection.points.some(point => !point.blocked)
    note.textContent = p.blocked ? !fit ? 'Choose a smaller file.' : p.blocked === 'gpu'
      ? 'Move toward the processor.' : 'Move toward the GPU.'
      : speed ? `${speed.measured ? 'Measured' : 'Estimated'} · ${time(speed.when, true)}`
        : 'Test this split to measure it.'
    const apply = this.host.querySelector<HTMLButtonElement>('#apply')!
    apply.disabled = !!p.blocked
    const f = h.setup.model
    this.host.querySelector('#method')!.textContent = `${time(h.machine.at)} · The darker band is memory already used. The brighter band adds the model, space for ${h.setup.context.toLocaleString('en-US')} tokens and runtime buffers. The striped end stays free for other apps. ${max && !h.machine.unified ? `The slider counts ${f.layers} model layers and one output layer. We split the file by that count. Real layers vary in size. ` : ''}${f.experts ? 'All experts are included. The actual working set can be smaller.' : ''}`
    this.host.querySelector('#speed-method')!.textContent = speed?.basis ?? 'Speed needs a matching test or two nearby tests of this file, engine, settings and desktop load.'
  }

  sample(machine: Machine) {
    if (!this.live) return
    const h = {...this.h, machine}
    const {gpu,ram} = memory(h)
    this.ram.read(ram)
    this.gpu?.read(gpu ?? {used:null,total:null})
    const device = displayGpu(h)
    if (device) this.signal?.sample({...device, ms:machine.at})
    else this.signal?.plot([])
    this.host.querySelector('#basis')!.innerHTML = stamp(machine.at)
    this.status.textContent = ''
  }

  stale() {
    this.status.textContent = 'Readings paused. Showing the last sample.'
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
