import { gib, number, size, time } from './format.js'
import type { Reading } from './meter.js'
import type { Adapter, Home, Point, Run } from './types.js'

export function displayGpu(h: Home): Adapter | undefined {
  const {machine, setup, projection} = h
  return machine.gpus.find(g => g.name === (projection?.gpu ?? setup.gpu) &&
    g.backend === (projection?.backend ?? setup.backend))
}

export function memory(h: Home, split?: Point) {
  const {machine: m} = h
  const sensor = displayGpu(h)
  const gpu: Reading | undefined = sensor && !m.unified ? {
    total: sensor.total, used: sensor.used, free: sensor.free, sensor,
    add: split?.gpuNeeded, reserve: split?.reserveGpu,
  } : undefined
  const ram: Reading = {
    total: m.ramTotal, used: m.ramAvailable === null ? null : m.ramTotal-m.ramAvailable,
    free: m.ramAvailable, add: split?.ramNeeded, reserve: split?.reserveRam,
    sensor: m.unified ? sensor : null,
  }
  return {ram, gpu}
}

export function capacity(v: Reading) {
  const {used, free, total, add = 0, reserve = 0} = v
  if (total === null || !total || used === null || used < 0 || used > total) return
  const left = Math.min(total - used, free ?? total-used) - add
  const deficit = Math.max(0, reserve-left)
  const after = used + add
  return {
    label: `${(after/gib).toFixed(1)} / ${size(total)}`,
    detail: deficit ? `${size(deficit)} over budget` : `${size(left)} free`,
    fraction: used/total, addition: Math.min(1-used/total, add/total), reserve: reserve/total, deficit,
    explanation: `${size(used)} in use${add ? ` + ${size(add)} estimated for the model. ${size(reserve)} kept free.` : '.'}`,
  }
}

export interface Rate {
  speed: number
  measured: boolean
  basis: string
  when: number
}

export function rateAt(h: Home, n: number): Rate | undefined {
  if (!h.projection || h.projection.points[n]?.blocked) return
  const byId = new Map(h.history.map(r => [r.id,r]))
  const read = (i: number) => {
    const id = h.projection.points[i]?.measurement
    const run = id && byId.get(id)
    return run && run.layers === i && run.decode > 0 && Number.isFinite(run.decode) ? run : undefined
  }
  const at = (run: Run) => `${number(run.decode)} tokens/s with ${run.layers} layers on the GPU · ${time(run.at)}`
  const exact = read(n)
  if (exact) return {speed: exact.decode, measured:true, basis:at(exact), when:exact.at}

  // CPU-only uses a different runtime. Never interpolate across that change.
  let lower, upper
  for (let i = n-1; !lower && i > 0; i--) lower = read(i)
  for (let i = n+1; !upper && i < h.projection.points.length; i++) upper = read(i)
  if (!lower || !upper || lower.build !== upper.build) return
  const weight = (n-lower.layers)/(upper.layers-lower.layers)
  const seconds = (1-weight)/lower.decode + weight/upper.decode
  return {speed:1/seconds, measured:false, when:Math.min(lower.at,upper.at),
    basis:`Estimated from the time per token between two tests on this computer. ${at(lower)}. ${at(upper)}.`}
}

export function layerNames(n: number, max: number) {
  if (!n) return 'Processor only'
  return `${n} of ${max} layers on the GPU`
}
