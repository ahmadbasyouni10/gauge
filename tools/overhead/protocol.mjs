import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// Two warmups, then twenty four-run blocks. The order was fixed before collection.
export const orders = [
  'ABBA', 'BAAB', 'BAAB', 'ABBA', 'ABBA', 'BAAB', 'ABBA', 'BAAB', 'BAAB', 'ABBA',
  'BAAB', 'ABBA', 'ABBA', 'BAAB', 'BAAB', 'ABBA', 'ABBA', 'BAAB', 'BAAB', 'ABBA',
]
export const schedule = 'AB' + orders.join('')
export const timeout = 180_000
export const gap = 2_000
export const sha = data => createHash('sha256').update(data).digest('hex')
export const name = i => `${String(i + 1).padStart(2, '0')}-${schedule[i]}`

export function requireTrial(ok, reason) {
  if (!ok) throw new Error(reason)
}

export function checkGap(i, start, previous) {
  if (!previous) return
  const pause = start-previous.end
  requireTrial(pause >= gap-100 && pause <= gap+10_000, `${name(i)} · Interrupted sequence.`)
}

export function study(model, binaries) {
  const catalog = JSON.parse(readFileSync(new URL('../../native/data/models.json', import.meta.url)))
  const file = catalog.models.find(f => f.id === model)
  requireTrial(file, 'Select a model ID in the local catalog.')
  return {
    protocol: 'gauge.overhead.v1', schedule, model,
    identity: file.files.map(f => f.sha256).join('.'), quant: file.quant,
    cli: sha(readFileSync(binaries.A)), desktop: sha(readFileSync(binaries.B)),
  }
}

// Never echo raw model names, hardware labels or exceptions to a shareable file.
const groups = ['browser', 'voice chat', 'streaming', 'rendering', 'inference']
const positive = n => Number.isFinite(n) && n > 0
const integer = n => Number.isSafeInteger(n) && n >= 0

export function validate(plan, i, run, {start, end}, reference) {
  const check = (ok, reason) => requireTrial(ok, `${name(i)} · ${reason}`)
  check(integer(start) && integer(end) && start < end && end-start <= timeout, 'Invalid launch window.')
  check(integer(run.at) && run.at >= start && run.at <= end &&
    run.id === `local-${run.at}-${plan.identity.slice(0, 12)}`, 'Missing fresh local record.')
  check(run.identity === plan.identity && run.quant === plan.quant, 'Changed weights or quantization.')
  check(run.method === 'llama-server · writing v1' && run.repeats === 1 &&
    run.depth === 0 && run.context === 4096 && run.cache === 'f16' && run.cpuExperts === 0 &&
    integer(run.prompt) && run.prompt > 0 && run.output === 128, 'Wrong workload or short reply.')
  check(positive(run.decode) && positive(run.prefill) && positive(run.elapsedMs), 'Missing local timing.')
  check(['cpu','cuda','metal','vulkan'].includes(run.backend) &&
    typeof run.build === 'string' && /^b\d+-(win|linux|macos)-(cpu|cuda|metal|vulkan)(-arm64)?$/.test(run.build) &&
    integer(run.threads) && run.threads > 0 && integer(run.layers) &&
    typeof run.cpu === 'string' && run.cpu.trim() && typeof run.gpu === 'string' &&
    (run.backend === 'cpu' ? !run.gpu && run.layers === 0 : run.gpu.trim() && run.layers > 0),
    'Incomplete device or runtime.')
  check(Array.isArray(run.apps) && run.apps.every(a => groups.includes(a)), 'Invalid or busy app sample.')
  if (reference) {
    for (const key of ['build','backend','cpu','gpu','threads','layers','prompt']) {
      check(run[key] === reference[key], `Changed ${key}.`)
    }
    check(run.apps.toSorted().join('|') === reference.apps.toSorted().join('|'), 'Changed open apps.')
  }
  if (schedule[i] === 'A') {
    check(run.hasTrace === false && !run.trace, 'CLI did not disable tracing.')
  } else {
    const t = run.trace
    check(run.hasTrace === true && t && integer(t.startedAt) && t.startedAt >= start &&
      t.startedAt < run.at && positive(t.doneMs) && integer(t.promptMs) && t.doneMs > t.promptMs &&
      Array.isArray(t.samples) && t.samples.length > 0 &&
      Array.isArray(t.deltaMs) && t.deltaMs.length > 0 &&
      t.deltaMs.every((ms, j) => integer(ms) && ms >= t.promptMs && ms <= t.doneMs && (!j || ms >= t.deltaMs[j-1])),
      'Desktop trace missing or incomplete.')
    if (t.placement != null) {
      check(t.placement.gpuLayers === run.layers && integer(t.placement.totalLayers) &&
        run.layers <= t.placement.totalLayers, 'The loader reported a different layer split.')
    }
  }
}
