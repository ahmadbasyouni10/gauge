import { findGpu, inGiB, memorySize, rate, time } from './format.js'
import { sampleWarning } from './prediction.js'
import type { Reading } from './meter.js'
import type { Adapter, Home, Point, Run } from './types.js'

export function displayGpu(h: Home, machine = h.machine): Adapter | undefined {
  return findGpu(machine, h.projection ?? h.setup, h.machine)
}

export function memory(h: Home, split?: Point, m = h.machine) {
  const sensor = displayGpu(h,m)
  const gpu: Reading | undefined = sensor && !m.unified ? {
    total: sensor.total, used: sensor.used, free: sensor.free, sensor,
    add: split?.gpuNeeded, reserve: split?.reserveGpu,
  } : undefined
  const ram: Reading = {
    total: m.ramTotal, used: m.ramAvailable === null ? null : m.ramTotal-m.ramAvailable,
    free: m.ramAvailable, add: split?.ramNeeded, reserve: split?.reserveRam,
    sensor: m.unified ? sensor : null,
  }
  return {ram, gpu, sensor}
}

// Some drivers report free bytes independently of usage. That is enough to
// check a split, but not to draw a level or infer how much is already in use.
export function memoryBudget({total, used, free, add, reserve = 0}: Reading) {
  if (!total || free == null || free < 0 || free > total) return
  const allowed = used != null && used >= 0 && used <= total ? Math.min(free,total-used) : free
  const room = allowed - reserve
  const left = room - (add ?? 0)
  const bytes = Math.abs(left)
  const margin = bytes > 0 && bytes < 1024 ? bytes + (bytes === 1 ? ' byte' : ' bytes') : memorySize(bytes)
  return {
    free, allowed, room, deficit: Math.max(0,-left), reserveShortfall: Math.max(0,-room),
    detail: add === undefined ? memorySize(free)+' free' : margin + (left < 0 ? ' over budget' : ' spare'),
  }
}

export function capacity(v: Reading) {
  const {used, total, add = 0, reserve = 0} = v
  if (!total || used === null || used < 0 || used > total) return
  const budget = memoryBudget(v)
  const residual = budget ? total - used - budget.free : 0
  const allowed = budget?.allowed ?? total - used
  const kept = Math.min(allowed, reserve)
  return {
    amount: inGiB(used+add), total: memorySize(total),
    usable: budget ? Math.max(0,used+budget.room) : null,
    detail: budget?.detail ?? 'Free space unknown',
    fraction: used/total, addition: Math.min(allowed-kept,add)/total, reserve: kept/total,
    gap: Math.max(0,residual)/total, residual, deficit: budget?.deficit ?? null,
    reserveShortfall: budget?.reserveShortfall ?? null,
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
    return run && !sampleWarning(run) && run.layers === i && run.decode > 0 && Number.isFinite(run.decode) ? run : undefined
  }
  const at = (run: Run) => {
    const summary = `${rate(run.decode)} tokens/s · ${run.layers} GPU layers requested · ${time(run.at)}${run.environment?'':' · App activity unverified'}`
    const previous = h.projection.points[run.layers]?.previous?.map(id => byId.get(id))
      .filter((x): x is Run => !!x && !sampleWarning(x) && x.decode > 0) || []
    if (!previous.length) return summary
    const rates = [run.decode,...previous.map(r => r.decode)]
    const from = Math.min(...previous.map(r => r.at))
    return `Latest test · ${summary}. ${rates.length} matching runs since ${time(from)} ranged from ${rate(Math.min(...rates))} to ${rate(Math.max(...rates))} tokens/s`
  }
  const exact = read(n)
  if (exact) return {speed: exact.decode, measured:true, basis:at(exact), when:exact.at}

  // CPU-only uses a different runtime. Never interpolate across that change.
  let lower, upper
  for (let i = n-1; !lower && i > 0; i--) lower = read(i)
  for (let i = n+1; !upper && i < h.projection.points.length; i++) upper = read(i)
  if (!lower || !upper || lower.build !== upper.build || !!lower.environment !== !!upper.environment) return
  const weight = (n-lower.layers)/(upper.layers-lower.layers)
  const seconds = (1-weight)/lower.decode + weight/upper.decode
  return {speed:1/seconds, measured:false, when:Math.min(lower.at,upper.at),
    basis:`Estimated from the time per token between two tests on this computer. ${at(lower)}. ${at(upper)}.`}
}

export function layerNames(n: number, max: number) {
  if (!n) return 'Processor only'
  return `${n} of ${max} layers on the GPU`
}
