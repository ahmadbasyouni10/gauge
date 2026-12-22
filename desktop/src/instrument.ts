import { device, esc, findGpu, inGiB, size, time } from './format.js'
import { icon } from './icons.js'
import { assembly, Meter } from './meter.js'
import { Trend } from './pulse.js'
import type { Home, Machine, Setup } from './types.js'

const cells = 32
function pool(name: 'gpu' | 'ram', label: string) {
  return `<div class="pool" data-pool="${name}"><div><span>${label}</span><strong></strong></div>
    <div class="cells" aria-hidden="true">${'<i></i>'.repeat(cells)}</div></div>`
}

export function instrument({ machine, setup }: Home): string {
  const gpu = setup.gpu
  const shared = machine.unified || !gpu
  const reports = !!gpu || machine.unified
  return `<figure class="instrument panel" aria-label="Current computer readings" data-bare="${!reports}">
    <div class="stage-3d" data-action="machine" aria-hidden="true">${assembly(shared ? 'chip' : 'card')}</div>
    <div class="specs">
      <figcaption><strong>${esc(device(gpu ?? machine.cpu) || 'This computer')}</strong>
        <span>${gpu && machine.cpu && device(gpu) !== device(machine.cpu) ? esc(device(machine.cpu)) : 'This computer'}</span></figcaption>
      ${shared ? '' : pool('gpu','GPU memory')}${pool('ram',machine.unified ? 'Shared memory' : 'RAM')}
      <button class="link" data-action="machine">See if a model fits ${icon('next')}</button>
      ${reports ? '' : '<time class="stamp" id="sample"></time>'}
    </div>
    ${reports ? `<div class="watch">
      <div><span>GPU use</span><strong id="use"></strong></div>
      <p class="mute">This computer doesn’t report GPU use, temperature or power.</p>
      <canvas role="img" aria-label="GPU use over the last minute"></canvas>
      <dl class="trio"><div><dt>Temperature</dt><dd id="degrees"></dd><small id="heat-limit" data-tip="The card slows itself down at its limit."></small></div><div><dt>Power</dt><dd id="power"></dd></div><div><dt${setup.backend === 'cuda' ? ' data-tip="The speed the driver asked for. The fan itself isn’t measured.">Fan setting' : '>Fan'}</dt><dd id="fan-now"></dd></div></dl>
      <time class="stamp" id="sample"></time>
    </div>` : ''}
  </figure>`
}

export function instrumentPanel(origin: Machine) {
  const panel = document.querySelector<HTMLElement>('.instrument')!
  const meter = new Meter(panel.querySelector<HTMLElement>('.assembly')!)
  const stamp = panel.querySelector<HTMLTimeElement>('#sample')!
  const graph = panel.querySelector<HTMLCanvasElement>('.watch canvas')
  const trend = graph && new Trend(graph)
  let hasReading = false
  let reported = false
  let latest = origin
  const write = (id: string, text: string) => {
    const el = panel.querySelector<HTMLElement>('#'+id)
    if (!el) return
    if (el.textContent !== text) el.textContent = text
    el.toggleAttribute('data-none',text === 'No reading')
  }
  const fill = (name: string, used: number | null, total: number | null) => {
    const el = panel.querySelector<HTMLElement>(`[data-pool="${name}"]`)
    const known = !!total && used !== null && used >= 0 && used <= total
    if (!el) return known
    el.querySelector('strong')!.textContent = known ? `${inGiB(used)} of ${size(total)}` : 'No reading'
    const on = known ? Math.max(1,Math.round(cells*used/total)) : 0
    el.querySelectorAll<HTMLElement>('.cells i').forEach((cell,i) => cell.toggleAttribute('data-on',i < on))
    return known
  }
  return {
    // Only a fresh quote can change the selected device.
    origin,
    get latest() { return latest },
    readings(m: Machine, s: Setup) {
      latest = m
      const gpu = findGpu(m, s, origin)
      const shared = origin.unified || !s.gpu
      const ram = m.unavailable || m.ramAvailable === null ? null : m.ramTotal-m.ramAvailable
      const knownRam = fill('ram',ram,m.unavailable ? null : m.ramTotal)
      const knownGpu = shared ? false : fill('gpu',gpu?.used ?? null,gpu?.total ?? null)
      hasReading = knownRam || knownGpu || gpu?.temperature != null
      if (!origin.cpu && !s.gpu && m.cpu) panel.querySelector('figcaption strong')!.textContent = device(m.cpu)
      const source = hasReading ? 'Measured' : m.unavailable ? 'Check failed' : 'Checked'
      stamp.textContent = source + ' at ' + new Date(m.at).toLocaleTimeString('en-GB')
      stamp.dateTime = new Date(m.at).toISOString()
      stamp.dataset.tip = source + ' on this computer · ' + time(m.at)
      // Some drivers never report these. One that stops reporting keeps its empty places.
      reported ||= [gpu?.utilization,gpu?.temperature,gpu?.watts,gpu?.fan].some(x => x != null)
      panel.toggleAttribute('data-mute',!reported)
      write('use',gpu?.utilization == null ? 'No reading' : gpu.utilization+'%')
      write('degrees',gpu?.temperature == null ? 'No reading' : `${Math.round(gpu.temperature)} °C`)
      const heat = panel.querySelector<HTMLElement>('#heat-limit')
      if (heat) heat.textContent = gpu?.hwThermalSlowdown || gpu?.swThermalSlowdown ? 'Slowed by heat' : gpu?.thermalLimit && gpu.temperature != null && gpu.temperature > gpu.thermalLimit-15 ? `Limit ${gpu.thermalLimit} °C` : ''
      write('power',gpu?.watts == null ? 'No reading' : `${Math.round(gpu.watts)} W`)
      write('fan-now',gpu?.fan == null ? 'No reading' : gpu.fan ? gpu.fan+'%' : 'Off')
      meter.update(shared ? {total:m.unavailable ? null : m.ramTotal,used:ram,sensor:gpu} : {total:gpu?.total ?? null,used:gpu?.used ?? null,sensor:gpu})
    },
    pause(value: boolean) {
      if (value) stamp.textContent = hasReading ? 'Sensor paused' : 'Check failed'
      meter.pause(value)
    },
    dispose: () => { meter.dispose(); trend?.dispose() },
  }
}
