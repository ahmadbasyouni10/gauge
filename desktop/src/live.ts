import { device, inGiB, size } from './format.js'
import { Signal, telemetry } from './instruments.js'
import type { Adapter, Machine } from './types.js'

function bar(name: string, label: string) {
  return `<div class="gauge-bar" data-bar="${name}"><span>${label}</span><strong></strong><span class="cells-bar" aria-hidden="true"><i></i></span></div>`
}

/** GPU use over the last minute, with the space left on each memory pool. */
export function liveView(machine: Machine, gpu?: Adapter) {
  return `<div class="live" role="group" aria-label="This computer now">
    ${gpu ? telemetry(gpu.backend === 'cuda') : ''}
    <div class="bars">${gpu && !machine.unified ? bar('gpu','GPU memory') : ''}${bar('ram',machine.unified ? 'Shared memory' : 'RAM')}</div>
    <p class="live-note"></p>
  </div>`
}

/** The card Gauge would choose. A sensor without a preference has only one candidate. */
export function mainGpu(m: Machine): Adapter | undefined {
  return m.preferredGpu === undefined ? m.gpus[0] : m.preferredGpu === null ? undefined : m.gpus[m.preferredGpu]
}

export class Live {
  private readonly element: HTMLElement
  private readonly signal?: Signal

  constructor(root: HTMLElement, private gpu?: Adapter) {
    this.element = root.querySelector<HTMLElement>('.live')!
    const graph = this.element.querySelector<HTMLElement>('.telemetry')
    if (graph) this.signal = new Signal(graph)
  }

  /** Follow the card from the first reading. Never continue its line with another one's. */
  sample(m: Machine) {
    const was = this.gpu
    const gpu = m.unavailable ? undefined : was && m.gpus.find(g => g.index === was.index && g.name === was.name && g.backend === was.backend)
    this.memory('gpu',m.unavailable ? null : gpu?.used,gpu?.total)
    this.memory('ram',m.unavailable || m.ramAvailable === null ? null : m.ramTotal-m.ramAvailable,m.ramTotal)
    // A lost card leaves a gap in the line. Its last values never pass for current ones.
    this.signal?.sample({ms:m.at,utilization:gpu?.utilization ?? null,watts:gpu?.watts ?? null,fan:gpu?.fan ?? null,temperature:gpu?.temperature ?? null,
      thermalLimit:gpu?.thermalLimit ?? null,thermalSlowdown:!!(gpu?.hwThermalSlowdown || gpu?.swThermalSlowdown)})
    this.note(m.unavailable ? 'The last sensor check failed.' : was && !gpu ? `No reading for ${device(was.name)}.`
      : `Live, measured ${new Date(m.at).toLocaleTimeString('en-GB')}`)
  }

  note(text: string) {
    const note = this.element.querySelector('.live-note')!
    if (note.textContent !== text) note.textContent = text
  }

  private memory(name: string, used: number | null | undefined, total: number | null | undefined) {
    const el = this.element.querySelector<HTMLElement>(`[data-bar="${name}"]`)
    if (!el) return
    const known = !!total && used != null && used >= 0 && used <= total
    el.querySelector('strong')!.textContent = known ? `${inGiB(used)} of ${size(total)}` : 'Unavailable'
    el.querySelector<HTMLElement>('i')!.style.width = known ? 100*used/total+'%' : '0'
  }
}
