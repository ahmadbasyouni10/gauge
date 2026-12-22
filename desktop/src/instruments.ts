import type { Shape } from './solid.js'
import type { Tuning } from './fluid.js'
import { esc, gib, memorySize, number, time } from './format.js'
import { assembly, Meter, type Reading, warmth } from './meter.js'
import { capacity, memoryBudget } from './split.js'

export interface Telemetry {
  ms: number
  utilization: number | null
  watts: number | null
  fan: number | null
  temperature: number | null
  thermalLimit?: number | null
  thermalSlowdown?: boolean
}

export function parts(gpu: string | undefined, cpu: string, unified: boolean) {
  function part(id: string, name: string, role: string, shape: Shape) {
    return `<figure class="part" id="${id}">
      <figcaption><span>${role}</span><strong>${esc(name)}</strong></figcaption>
      <div class="stage-plate">${assembly(shape, id+'-liquid')}</div>
      <div class="memory-scale"><span class="amount"></span><span class="usable" hidden></span><span class="available"></span></div>
      <div class="allocation" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
      <dl class="breakdown">
        <div><dt>In use</dt><dd></dd></div>
        <div><dt>Model needs</dt><dd></dd></div>
        <div><dt>Kept for apps</dt><dd></dd></div>
        <div title="The driver reports some memory as neither free nor in use"><dt>Unknown</dt><dd></dd></div>
      </dl>
      <p class="explain" hidden></p>
    </figure>`
  }
  const twin = gpu && !unified
  return `<div class="parts ${twin ? 'twin' : 'single'}">
    ${part('system',unified && gpu ? gpu : cpu,unified ? 'Shared memory' : 'RAM',twin ? 'dimm' : 'chip')}
    ${twin ? part('video',gpu,'GPU memory','card') : ''}
  </div>`
}

function reserveReading(el: HTMLElement, target: number, short: number | null | undefined) {
  const goal = memorySize(target)
  const bytes = target.toLocaleString('en-US') + ' bytes'
  if (!short) {
    el.textContent = goal
    el.title = bytes
    el.removeAttribute('aria-label')
    return
  }
  const kept = target - short
  el.textContent = memorySize(short) + ' short'
  el.title = `${kept.toLocaleString('en-US')} of ${bytes} fit.`
  el.setAttribute('aria-label', `Target ${goal}. Short by ${memorySize(short).replace('<','under ')}.`)
  return el.title
}

export class Part {
  readonly meter: Meter
  reserveDetail?: string
  private readonly amount: HTMLElement
  private readonly available: HTMLElement
  private readonly usable: HTMLElement
  private readonly explain: HTMLElement
  private readonly breakdown: HTMLElement
  private readonly stats: NodeListOf<HTMLElement>
  private readonly bars: NodeListOf<HTMLElement>

  constructor(private figure: HTMLElement, tuning?: Tuning) {
    this.meter = new Meter(figure.querySelector<HTMLElement>('.assembly')!, tuning)
    this.amount = figure.querySelector('.amount')!
    this.available = figure.querySelector('.available')!
    this.usable = figure.querySelector('.usable')!
    this.explain = figure.querySelector('.explain')!
    this.bars = figure.querySelectorAll('.allocation i')
    this.breakdown = figure.querySelector('.breakdown')!
    this.stats = this.breakdown.querySelectorAll('dd')
  }

  read(data: Reading, impulse?: number, unavailable = false) {
    this.meter.update(data, impulse)
    const c = capacity(data)
    const preview = data.add !== undefined
    const budget = c ?? (preview ? memoryBudget(data) : undefined)
    this.figure.dataset.over = String(!!budget?.deficit)
    this.meter.limit(c?.deficit && c.usable != null && data.total ? c.usable/data.total : undefined)
    const free = data.free != null ? memorySize(data.free)+' free' : ''
    this.usable.hidden = !preview
    if (!c) {
      this.amount.textContent = preview && data.total ? memorySize(data.total)+' total' : 'Usage unknown'
      this.usable.textContent = budget && !unavailable ? free : ''
    } else {
      this.usable.textContent = unavailable ? c.total+' total' :
        preview && c.usable != null ? memorySize(c.usable)+' usable' : ''
      const used = document.createElement('span')
      used.textContent = c.amount
      const label = data.add === 0 ? ' GiB in use' : c.deficit ? ' GiB needed' : ' GiB once loaded'
      this.amount.replaceChildren(used, preview ? label : ' / ' + c.total)
    }
    this.available.textContent = unavailable && free ? free+' at check'
      : budget?.detail ?? (preview ? 'Free space unknown' : free)
    this.breakdown.hidden = !preview
    const residual = c?.residual || 0
    this.explain.hidden = preview ? !!data.total : !!c && residual === 0
    this.explain.textContent = !c ? data.total ? memorySize(data.total)+' total' : 'No capacity reported.' : residual > 0 ?
      `${residual < gib/20 ? '' : 'About '}${memorySize(residual)} unreported` : residual < 0 ? 'The driver counters overlap.' : ''
    const bytes = [c ? data.used : null,data.add,data.reserve,residual]
    this.stats.forEach((el,i) => {
      const x = bytes[i]
      el.parentElement!.hidden = i === 3 && !residual
      if (i === 2) {
        this.reserveDetail = x == null ? undefined : reserveReading(el,x,budget?.reserveShortfall)
        if (x != null) return
        el.removeAttribute('aria-label')
      }
      el.textContent = x == null ? 'Unknown' : i === 3 && x < 0 ? 'Overlap' : memorySize(x)
      el.title = x == null ? '' : x.toLocaleString('en-US') + ' bytes'
    })
    this.bars.forEach((bar, index) => {
      const fraction = c ? [c.fraction,c.addition,c.reserve,c.gap][index]! : 0
      bar.style.width = 100*fraction + '%'
      if (index === 2) bar.style.right = (c ? 100*c.gap : 0) + '%'
    })
    return !!c || !!free
  }

  clearDevice() {
    this.read({used:null,total:null})
    this.explain.textContent = 'Can’t confirm this is the same graphics card. Check again from Home.'
  }
}

export function telemetry(target = false, simulated = false) {
  const reading = simulated ? 'Simulated' : 'Driver reading'
  return `<div class="telemetry" hidden>
    <p class="no-telemetry">GPU activity, temperature, fan and power readings are unavailable.</p>
    <div class="signal">
      <div><span>GPU use</span><strong id="load"></strong></div>
      <small class="collecting"></small>
      <svg role="img" aria-label="GPU utilization" viewBox="0 0 320 56" preserveAspectRatio="none">
        <path stroke="currentColor" vector-effect="non-scaling-stroke" fill="none" stroke-linecap="round" stroke-width="2"/>
      </svg>
    </div>
    <div><span>Temperature</span><strong id="heat"></strong><small id="threshold"></small></div>
    <div><span>${target ? 'Fan setting' : 'Fan speed'}</span><strong id="fan"></strong><small>${target && !simulated ? 'Set by the driver' : reading}</small></div>
    <div><span>GPU power</span><strong id="watts"></strong><small>${reading}</small></div>
  </div>`
}

export class Signal {
  private samples: Telemetry[] = []
  constructor(private element: HTMLElement, private firstReading = 'Waiting for another reading…') {}

  interrupt() { this.samples = [] }

  sample(sample: Telemetry) {
    if (this.samples.length && sample.ms <= this.samples.at(-1)!.ms) this.interrupt()
    this.samples.push(sample)
    this.samples = this.samples.filter(r => r.ms > sample.ms-60000).slice(-64)
    return this.plot(this.samples)
  }

  plot(rows: Telemetry[]) {
    const last = rows.at(-1)
    this.element.hidden = !last
    if (!last) return false
    const measured = last.thermalSlowdown === true ||
      [last.utilization,last.watts,last.fan,last.temperature].some(x=>x != null)
    this.element.dataset.empty = String(!measured)
    const write = (id: string, x: number | null, unit: string) => {
      const el = this.element.querySelector<HTMLElement>('#'+id)!
      el.textContent = x === null ? 'Unavailable' : number(x) + unit
      el.dataset.missing = String(x === null)
    }
    this.element.dataset.slowdown = String(last.thermalSlowdown === true)
    this.element.dataset.warm = String(warmth({...last,thermalLimit:last.thermalLimit ?? null}) > .4)
    this.element.querySelector('#threshold')!.textContent = last.thermalSlowdown ? 'Slowed by heat' : last.thermalLimit ? `Limit ${last.thermalLimit} °C` : 'No limit reported'
    write('load', last.utilization, '%')
    write('heat', last.temperature, ' °C')
    write('fan', last.fan, '%')
    if (last.fan === 0) this.element.querySelector('#fan')!.textContent = 'Off'
    write('watts', last.watts, ' W')
    this.element.dataset.history = String(rows.some(r => r.utilization !== null && r.ms < last.ms))
    this.element.querySelector('.collecting')!.textContent = last.utilization === null ? 'No usage reading'
      : this.firstReading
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
    return measured
  }
}

export function stamp(t: number) {
  return `<time title="${esc(time(t))}" datetime="${new Date(t).toISOString()}">${new Date(t).toLocaleTimeString('en-GB')}</time>`
}
