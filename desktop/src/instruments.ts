import { assembly, type Shape } from './chassis.js'
import type { Tuning } from './fluid.js'
import { esc, number, size, time } from './format.js'
import { Meter, type Reading, warmth } from './meter.js'
import { capacity } from './split.js'

export interface Telemetry {
  ms: number
  utilization: number | null
  watts: number | null
  fan: number | null
  temperature: number | null
  thermalLimit?: number | null
}

export function parts(gpu: string | undefined, cpu: string, unified: boolean) {
  function part(id: string, name: string, role: string, shape: Shape) {
    return `<figure class="part" id="${id}">
      <figcaption><span>${role}</span><strong>${esc(name)}</strong></figcaption>
      <div class="stage-plate">${assembly(shape, id+'-liquid')}</div>
      <div class="memory-scale"><span class="amount"></span><span class="available"></span></div>
      <div class="allocation" aria-hidden="true"><i></i><i></i><i></i></div>
      <p class="explain"></p>
    </figure>`
  }
  const twin = gpu && !unified
  return `<div class="parts ${twin ? 'twin' : 'single'}">
    ${twin ? part('video',gpu,'Graphics memory','card') : ''}
    ${part('system',unified && gpu ? gpu : cpu,unified ? 'Shared memory' : 'System memory',twin ? 'dimm' : 'chip')}
  </div>`
}

export class Part {
  readonly meter: Meter
  private readonly amount: HTMLElement
  private readonly available: HTMLElement
  private readonly explain: HTMLElement
  private readonly bars: NodeListOf<HTMLElement>

  constructor(private figure: HTMLElement, tuning?: Tuning) {
    this.meter = new Meter(figure.querySelector<HTMLElement>('.assembly')!, tuning)
    this.amount = figure.querySelector('.amount')!
    this.available = figure.querySelector('.available')!
    this.explain = figure.querySelector('.explain')!
    this.bars = figure.querySelectorAll('.allocation i')
  }

  read(data: Reading, impulse?: number) {
    this.meter.update(data, impulse)
    const c = capacity(data)
    this.figure.dataset.over = String(!!c?.deficit)
    this.amount.textContent = c?.label ?? 'No reading'
    this.available.textContent = c?.detail ?? (data.free != null ? size(data.free)+' free' : '')
    this.explain.textContent = c?.explanation ?? 'The system did not report usage.'
    this.bars.forEach((bar, index) => {
      const fraction = c ? [c.fraction,c.addition,c.reserve][index]! : 0
      bar.style.width = 100*fraction + '%'
    })
  }
}

export function telemetry() {
  return `<div class="telemetry" hidden>
    <div class="signal">
      <div><span>GPU use</span><strong id="load"></strong></div>
      <svg role="img" aria-label="GPU utilization" viewBox="0 0 320 56" preserveAspectRatio="none">
        <path stroke="currentColor" vector-effect="non-scaling-stroke" fill="none" stroke-linecap="round" stroke-width="2"/>
      </svg>
    </div>
    <div><span>Temperature</span><strong id="heat"></strong><small id="threshold"></small></div>
    <div><span>Fan speed</span><strong id="fan"></strong><small>Driver reading</small></div>
    <div><span>GPU power</span><strong id="watts"></strong><small>At the sample</small></div>
  </div>`
}

export class Signal {
  private samples: Telemetry[] = []
  constructor(private element: HTMLElement) {}

  sample(sample: Telemetry) {
    this.samples.push(sample)
    this.samples = this.samples.filter(r => r.ms > sample.ms-60000).slice(-64)
    this.plot(this.samples)
  }

  plot(rows: Telemetry[]) {
    const last = rows.at(-1)
    this.element.hidden = !last
    if (!last) return
    const write = (id: string, x: number | null, unit: string) => {
      const el = this.element.querySelector<HTMLElement>('#'+id)!
      el.textContent = x === null ? 'Unavailable' : number(x) + unit
      el.dataset.missing = String(x === null)
    }
    this.element.dataset.warm = String(warmth({...last,thermalLimit:last.thermalLimit ?? null}) > .4)
    this.element.querySelector('#threshold')!.textContent = last.thermalLimit ? `Limit ${last.thermalLimit} °C` : 'No limit reported'
    write('load', last.utilization, '%')
    write('heat', last.temperature, ' °C')
    write('fan', last.fan, '%')
    write('watts', last.watts, ' W')
    let path = '', previous: number | null = null
    const span = Math.max(1000, last.ms-rows[0]!.ms)
    for (const row of rows) {
      if (row.utilization === null) { previous = null; continue }
      const x = 318 - 316*(last.ms-row.ms)/span, y = 54-.52*row.utilization
      path += `${previous === null || row.ms-previous > 6000 ? 'M' : 'L'}${x} ${y}h.01`
      previous = row.ms
    }
    this.element.querySelector('path')!.setAttribute('d', path)
    this.element.querySelector('svg')!.setAttribute('aria-label',
      rows.length > 1 ? `GPU use over the last ${number(span/1000)} seconds` : 'Current GPU utilization')
  }
}

export function stamp(t: number) {
  return `<time title="${esc(time(t))}" datetime="${new Date(t).toISOString()}">${new Date(t).toLocaleTimeString('en-GB')}</time>`
}
