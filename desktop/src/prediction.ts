import { findGpu, gib, memorySize, number, time } from './format.js'
import type { Home, Machine, Run, Setup } from './types.js'

// The planner owns the budget. A later sample can withdraw this exact offer
// when the promised space is gone. Only a fresh plan can make another offer.
export function revisedBlock(h: Home, m: Machine): string | null {
  const s = h.setup
  if (s.blocked || h.machine.busy || m.unavailable) return null
  if (m.busy) return 'busy'
  if (m.ramAvailable == null || m.ramAvailable > m.ramTotal) return 'memoryUnknown'
  if (s.ramNeeded + s.reserveRam > m.ramAvailable) return 'memory'
  if (s.gpu) {
    const adapter = findGpu(m,s)
    if (!adapter || (s.gpuNeeded && adapter.free == null)) return 'gpuUnknown'
    if (s.gpuNeeded + s.reserveGpu > (adapter.free ?? 0)) return 'gpu'
  }
  if (m.diskAvailable == null) return s.modelBytes || s.runtimeBytes ? 'diskUnknown' : null
  if (s.diskNeeded > m.diskAvailable) return 'disk'
  return null
}

export function sampleWarning(r: Run): string | null {
  if (r.method !== 'llama-server · writing v1') return null
  if (r.output !== 128) return `Wrote ${number(r.output)} of 128 tokens. This shorter sample is excluded from speed comparisons.`
  if (r.reportedLayers != null && r.reportedLayers !== r.layers) {
    return `The loader placed ${r.reportedLayers} layers on the GPU instead of ${r.layers}. This run is excluded from speed comparisons.`
  }
  return null
}

export function loadWarning(h: Home): string | null {
  const {loadingRam, reserveRam} = h.setup
  const {ramAvailable} = h.machine
  if (!loadingRam || ramAvailable == null || ramAvailable >= loadingRam+reserveRam) return null
  return `Loading may use ${memorySize(loadingRam)} of system memory. Only ${memorySize(ramAvailable)} is free. Closing apps can help.`
}

export function memoryObservation(r: Run): string | null {
  const {ramBytes, vramBytes} = r.memoryChange ?? {}
  const points = []
  if (ramBytes != null) points.push(memorySize(ramBytes)+' of system memory')
  if (vramBytes != null) points.push(memorySize(vramBytes)+' of graphics memory')
  return points.length ? `Largest increases from the start of the test on ${time(r.at,true)} · ${points.join(' and ')}. This includes other apps.` : null
}

export function changes(s: Setup, r: Run): string[] {
  const differences: string[] = []
  if (r.build !== s.runtimeId) differences.push('runtime')
  if (r.method !== 'llama-server · writing v1') differences.push('test method')
  if (r.cache !== s.cache) differences.push('cache format')
  if (r.context !== s.context) differences.push(r.context === null ? 'unknown conversation limit' : 'conversation limit')
  if (r.threads !== s.threads) differences.push('processor threads')
  if (Math.min(r.layers, s.model.layers + 1) !== s.layers || r.cpuExperts !== s.cpuExperts) differences.push('layer split')
  if (r.gpu !== (s.gpu || '') || r.backend !== s.backend) differences.push('device')
  if (r.reportedLayers != null && r.reportedLayers !== r.layers) differences.push('actual GPU placement')
  if (r.depth !== 0) differences.push('prior tokens')
  return differences
}

export function estimate(s: Setup): { short: string, basis: string } {
  const prior = s.last
  if (prior?.elapsedMs && !sampleWarning(prior) && !changes(s, prior).length) {
    return {short: `About ${Math.max(1, Math.round(prior.elapsedMs/1000))} s`,
      basis: `The same test took ${number(prior.elapsedMs/1000)} seconds on this computer on ${time(prior.at, true)}. That includes file checks, model startup and generation.`}
  }
  const bytes = s.model.files.reduce((sum,f) => sum + f.bytes, 0)
  const rate = s.gpu && s.layers > s.model.layers ? 15 : 3
  const setup = 15
  const seconds = Math.ceil(bytes / gib / 0.25 + 128 / rate + setup)
  return {short: `Allow ${Math.ceil(seconds / 60)} min`,
    basis: `Rough planning estimate before a timed test. Assumes 0.25 GiB/s to check and load the file, ${setup} seconds for startup and 128 tokens at ${rate} tokens/s. Your hardware may take longer.`}
}
