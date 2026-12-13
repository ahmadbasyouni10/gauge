import { lstat, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { diagnostics } from './telemetry.mjs'

const phases = new Set(['loading', 'warmup', 'depth', 'prefill', 'decode'])
const limit = 1200
const counters = ['usedMiB', 'utilizationPct', 'temperatureC', 'powerW', 'graphicsMHz', 'freeGiB']
const count = (n) => Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER

export function marker(line) {
  const match = line
    .trim()
    .match(
      /^llama-bench: benchmark (\d{1,6})\/(\d{1,6}): (starting|warmup (?:prompt|generation) run|(?:depth|prompt|generation) run (\d{1,6})\/(\d{1,6})(?: \(cached\))?)$/,
    )
  if (!match) return null
  const step = Number(match[1]),
    total = Number(match[2])
  const repeat = Number(match[4] ?? 0),
    repeats = Number(match[5] ?? 0)
  if (!step || step > total || (match[4] && (!repeat || repeat > repeats))) return null
  const [phase, message] = {
    starting: ['loading', 'Preparing benchmark'],
    warmup: ['warmup', 'Warming up'],
    depth: ['depth', 'Preparing context'],
    prompt: ['prefill', 'Reading input'],
    generation: ['decode', 'Generating tokens'],
  }[match[3].split(' ')[0]]
  return { phase, message, step, total, repeat, repeats }
}

function sample(ms, phase, source) {
  const row = { ms, phase }
  for (const key of counters) {
    const n = source?.[key]
    row[key] = count(n) && (key !== 'utilizationPct' || n <= 100) ? n : null
  }
  return row
}

export function recordTrace(job, probe = diagnostics) {
  const samples = []
  const start = performance.now()
  let busy = false
  let stopped = false
  const tick = async () => {
    if (busy || stopped || job.cancelled) return
    busy = true
    const phase = job.phase
    const ms = Math.round(performance.now() - start)
    try {
      const reading = await probe()
      if (stopped || job.cancelled) return
      const row = sample(ms, phase, { ...reading.gpu, freeGiB: reading.ram?.freeGiB })
      if (counters.some((key) => row[key] != null)) samples.push(row)
      if (samples.length >= limit) stop()
    } catch {
      // Measurements remain usable when a driver or counter is unavailable.
    } finally {
      busy = false
    }
  }
  const timer = setInterval(tick, 1500)
  timer.unref()
  function stop() {
    stopped = true
    clearInterval(timer)
    return samples
  }
  void tick()
  return stop
}

export async function saveTrace(folder, samples) {
  if (!samples.length) return
  try {
    await writeFile(join(folder, 'telemetry.json'), JSON.stringify(samples), { flag: 'wx' })
  } catch {
    // Optional sidecar. Never invalidate a completed model benchmark.
  }
}

export async function loadTrace(folder) {
  try {
    const path = join(folder, 'telemetry.json')
    const info = await lstat(path)
    if (!info.isFile() || info.size > 512_000) return
    const rows = JSON.parse(await readFile(path, 'utf8'))
    if (!Array.isArray(rows) || !rows.length || rows.length > limit) return
    const result = []
    let last = -1
    for (const row of rows) {
      if (!Number.isSafeInteger(row?.ms) || row.ms <= last || !phases.has(row.phase)) return
      result.push(sample(row.ms, row.phase, row))
      last = row.ms
    }
    return result
  } catch {
    return undefined
  }
}
