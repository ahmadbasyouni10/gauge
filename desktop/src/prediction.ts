import { appsBlocked, findGpu, gib, memorySize, number, rate as displayRate, time } from './format.js'
import { sameApps } from './matching.js'
import type { ChatLevel, Home, Level, Machine, Run, Setup, Task } from './types.js'

function appChange(before: Machine, after: Machine) {
  if (before.appsKnown === after.appsKnown && before.apps.length === after.apps.length &&
      before.apps.every(app => after.apps.includes(app))) return null
  if (!after.appsKnown) return 'appsUnknown'
  return before.appsKnown ? 'apps' : 'appsRestored'
}

// The planner owns the budget. A later sample can withdraw this exact offer
// when the promised space is gone. Only a fresh plan can make another offer.
export function revisedBlock(h: Home, m: Machine): string | null {
  const s = h.setup
  if (h.machine.busy || m.unavailable) return null
  if (m.busy) return 'busy'
  const apps = appChange(h.machine,m)
  if (s.blocked) return appsBlocked(s.blocked) ? apps : null
  if (m.ramAvailable == null || m.ramAvailable > m.ramTotal) return 'memoryUnknown'
  if (s.ramNeeded + s.reserveRam > m.ramAvailable) return 'memory'
  if (h.machine.unified !== m.unified) return 'placement'
  if (s.gpu) {
    const adapter = findGpu(m,s,h.machine)
    if (!adapter || (s.gpuNeeded && adapter.free == null)) return 'gpuUnknown'
    if (s.gpuNeeded + s.reserveGpu > (adapter.free ?? 0)) return 'gpu'
    if (m.preferredGpu !== undefined && m.preferredGpu !== m.gpus.indexOf(adapter)) return 'placement'
  }
  if (h.machine.threads !== m.threads || h.machine.platform !== m.platform || h.machine.arch !== m.arch) return 'placement'
  if (apps) return apps
  if (m.diskAvailable == null) return s.modelBytes || s.runtimeBytes || s.localCopyBytes ? 'diskUnknown' : null
  if (s.diskNeeded > m.diskAvailable) return 'disk'
  return null
}

export function sampleWarning(r: Run): string | null {
  if (r.method !== 'llama-server · writing v1') return null
  if (r.output !== 128) return `Wrote ${number(r.output)} of 128 tokens. This shorter sample is excluded from speed comparisons.`
  if (r.layers > 0 && r.hasTrace && r.reportedLayers == null && !r.trace?.placement) {
    return 'Gauge couldn’t verify how much of the model ran on the GPU. This result won’t affect recommendations.'
  }
  if (r.reportedLayers != null && r.reportedLayers !== r.layers) {
    return `The loader placed ${r.reportedLayers} layers on the GPU instead of ${r.layers}. This run is excluded from speed comparisons.`
  }
  if (r.environment?.status === 'device') {
    return 'Gauge couldn’t verify the same graphics device and driver throughout this test. This result won’t affect recommendations.'
  }
  return null
}

export function loadWarning(h: Home, machine = h.machine): string | null {
  const {loadingRam, reserveRam} = h.setup
  const {ramAvailable} = machine
  if (!loadingRam || ramAvailable == null || ramAvailable >= loadingRam+reserveRam) return null
  if (ramAvailable >= loadingRam) {
    return `Loading may use ${memorySize(loadingRam)} of system memory, leaving less than the ${memorySize(reserveRam)} reserve.`
  }
  return `Loading may use ${memorySize(loadingRam)} of system memory, more than is free. Closing apps can help.`
}

export function memoryObservation(r: Run): string | null {
  const {ramBytes, vramBytes} = r.memoryChange ?? {}
  const points = []
  if (ramBytes != null) points.push(memorySize(ramBytes)+' of system memory')
  if (vramBytes != null) points.push(memorySize(vramBytes)+' of graphics memory')
  return points.length ? `Largest increases from the start of the test on ${time(r.at,true)} · ${points.join(' and ')}. This includes other apps.` : null
}

export function changes(s: Setup, r: Run, m?: Machine): string[] {
  const differences: string[] = []
  if (r.identity !== s.model.files.map(f => f.sha256).join('.')) differences.push('model file')
  if (r.quant !== s.model.quant) differences.push('quantization')
  if (r.build !== s.runtimeId) differences.push('runtime')
  if (r.method !== 'llama-server · writing v1') differences.push('test method')
  if (r.cache !== s.cache) differences.push('cache format')
  if (r.context !== s.context) differences.push(r.context === null ? 'unknown conversation limit' : 'conversation limit')
  if (r.threads !== s.threads) differences.push('processor threads')
  if (m && r.cpu !== m.cpu) differences.push('processor')
  const requested = r.method === 'llama-bench' ? Math.min(r.layers, s.model.layers + 1) : r.layers
  if (requested !== s.layers || r.cpuExperts !== s.cpuExperts) differences.push('layer split')
  if (r.backend !== s.backend || (r.backend !== 'cpu' && r.gpu !== (s.gpu || ''))) differences.push('device')
  else if (r.environment?.status === 'device') differences.push('unverified device')
  if (r.reportedLayers != null && r.reportedLayers !== r.layers) differences.push('actual GPU placement')
  else if (r.layers > 0 && r.hasTrace && r.reportedLayers == null && !r.trace?.placement) differences.push('unverified GPU placement')
  if (r.depth !== 0) differences.push('prior tokens')
  return differences
}

export function importedSettings(differences: string[]) {
  const names = differences.filter(key => key !== 'unknown conversation limit')
  const changed = new Intl.ListFormat('en-GB').format(names)
  return [changed && `The ${changed} differed.`,
    names.length < differences.length && 'The test didn’t record a conversation limit.'].filter(Boolean).join(' ')
}

export const tests = {
  quick: {title: 'Quick', count: 3, tokens: 96, detail: 'Follow a conversation, obey an instruction and return JSON.'},
  standard: {title: 'Standard', count: 5, tokens: 224, detail: 'Also check a calculation and a request to use a tool. No tool runs.'},
  deep: {title: 'Deep', count: 6, tokens: 256, detail: 'Add a longer document. The model must find two exact records in order.'},
  json: {title: 'JSON extraction', count: 3, tokens: 192, detail: 'Read a packing note, filter orders and apply a correction. The fields and their types must match.'},
  tools: {title: 'Tool requests', count: 3, tokens: 192, detail: 'Request an item, pick the right lookup and skip an unnecessary call. No tool runs.'},
  math: {title: 'Arithmetic', count: 3, tokens: 144, detail: 'Count full packs, apply a discount and split a budget. The totals and the requested format must match.'},
  recall: {title: 'Record lookup', count: 3, tokens: 96, detail: 'Search three generated lists. Find two codes, follow a change of location and match a route and day.'},
} as const

export const chatLevels: ChatLevel[] = ['quick','standard','deep']
export const tasks: Task[] = ['json','tools','math','recall']
export function isChat(level: Level): level is ChatLevel {
  return level === 'quick' || level === 'standard' || level === 'deep'
}
// Stored question names are part of the grading protocol.
export function question(name: string): string {
  return name === 'Call a tool' ? 'Write a tool request' : name
}

export function testTitle(level: Level): string {
  return tests[level].title + (isChat(level) ? ' chat' : '')
}

export function testName(level: Level): string {
  return testTitle(level) + ' test'
}

export function estimate(s: Setup, level: Level, machine: Machine, proof?: Run | null): {short: string, basis: string} {
  const prior = proof ?? s.last
  const test = tests[level]
  const measured = s.timing && s.last ? s.last.decode : null
  const output = 128
  // The first token comes from prefill. Don't promise a full retest in
  // less time than the matching sample needed to write the other tokens.
  const writingMs = measured ? (output - 1) * 1000 / measured : 0
  if (!s.localCopyBytes && prior?.elapsedMs && prior.id === s.checkRunId &&
      prior.elapsedMs >= writingMs &&
      prior.verdict && prior.verdict.grade !== 'ungraded' && prior.checkLevel === level &&
      prior.checks.length === test.count && !sampleWarning(prior) &&
      !changes(s, prior).length && sameApps({machine},prior)) {
    return {short: `About ${Math.max(1, Math.round(prior.elapsedMs/1000))} s`,
      basis: `On ${time(prior.at, true)} this test took ${number(prior.elapsedMs/1000)} seconds here, including file checks, startup and all ${test.count} questions. Other apps can affect the time.`}
  }
  const bytes = s.model.files.reduce((sum,f) => sum + f.bytes, 0)
  const assumed = s.gpu && s.layers > s.model.layers ? 15 : 3
  const rate = measured && measured < assumed ? measured : assumed
  const setup = 15
  const tokens = output + test.tokens
  const documents = level === 'recall' ? 3 : level === 'deep' ? 1 : 0
  const prompt = documents * Math.min(20_480, s.context)
  const copySeconds = (s.localCopyBytes ?? 0) / gib / 0.125
  const seconds = Math.ceil(bytes / gib / 0.25 + tokens / rate + setup + prompt / (rate * 5) + copySeconds)
  return {short: `Allow ${Math.ceil(seconds / 60)} min`,
    basis: `Rough estimate assuming 0.25 GiB/s to read the file, ${setup} seconds for startup and up to ${tokens} output tokens at ${displayRate(rate)} tokens/s.${rate < assumed && s.last ? ' Uses the slower writing sample from '+time(s.last.at,true)+'.' : ''}${copySeconds ? ' Includes the temporary copy at an assumed 0.125 GiB/s.' : ''}${prompt ? ' Includes time to read up to '+number(prompt)+' extra tokens at '+displayRate(rate*5)+' tokens/s.' : ''} It can take longer.`}
}
