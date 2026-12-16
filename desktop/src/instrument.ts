import { device, esc, findGpu, gib, size, time } from './format.js'
import { icon } from './icons.js'
import { assembly } from './chassis.js'
import { Meter } from './meter.js'
import type { Home, Machine, Setup } from './types.js'

export function instrument({ machine, setup }: Home): string {
  const gpu = setup.gpu
  const shared = machine.unified || !gpu
  return `<figure class="instrument" aria-label="Current computer readings">
    <figcaption><span>${esc(device(gpu ?? machine.cpu) || 'This computer')}</span><time id="sample"></time></figcaption>
    <div class="lens" data-action="machine" aria-hidden="true">
      ${assembly(shared ? 'chip' : 'card')}
    </div>
    <div class="legend">
      <span>${machine.unified ? 'Shared memory' : gpu ? 'Graphics memory' : 'System memory'}<strong id="in-use"></strong></span>
      <button class="link" data-action="machine">Inspect memory ${icon('next')}</button>
      ${gpu ? `<span id="temperature">${icon('heat')}<span class="sr">Temperature </span><strong id="degrees"></strong></span>` : ''}
    </div>
  </figure>`
}

export function instrumentPanel(origin: Machine) {
  const meter = new Meter(document.querySelector<HTMLElement>('.assembly')!)
  const label = document.querySelector<HTMLElement>('#in-use')!
  const stamp = document.querySelector<HTMLTimeElement>('#sample')!
  const temp = document.querySelector<HTMLElement>('#degrees')
  let hasReading = false
  let latest = origin
  return {
    // Only a fresh quote can change the selected device.
    origin,
    get latest() { return latest },
    readings(m: Machine, s: Setup) {
      latest = m
      const gpu = findGpu(m, s, origin)
      const shared = origin.unified || !s.gpu
      const total = m.unavailable ? null : shared ? m.ramTotal : gpu?.total ?? null
      const used = shared ? (m.ramAvailable === null ? null : m.ramTotal - m.ramAvailable) : gpu?.used ?? null
      const known = !!total && used !== null && used >= 0 && used <= total
      hasReading = known || gpu?.temperature != null
      if (!origin.cpu && !s.gpu && m.cpu) stamp.previousElementSibling!.textContent = device(m.cpu)
      const source = hasReading ? 'Measured' : m.unavailable ? 'Check failed' : 'Checked'
      stamp.textContent = source + ' at ' + new Date(m.at).toLocaleTimeString('en-GB')
      stamp.dateTime = new Date(m.at).toISOString()
      stamp.title = source + ' on this computer · ' + time(m.at)
      if (temp) temp.textContent = gpu?.temperature == null ? 'Unavailable' : `${Math.round(gpu.temperature)} °C`
      label.textContent = known ? `${(used / gib).toFixed(1)} of ${size(total)} used` : 'Reading unavailable'
      meter.update({total, used, sensor: gpu})
    },
    pause(value: boolean) {
      if (value) stamp.textContent = hasReading ? 'Sensor paused' : 'Check failed'
      meter.pause(value)
    },
    dispose: () => meter.dispose(),
  }
}
