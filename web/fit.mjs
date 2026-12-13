import { plan } from './planner.mjs'
import { get, validate } from './data.mjs'

const count = (n) => Number.isFinite(n) && n >= 0
const basename = (name) => name.split(/[\\/]/).at(-1)
const key = (name) => basename(name).toLowerCase()
const normalized = (text) => text?.trim().replace(/\s+/g, ' ').toLowerCase()

function freeMemory(free, total) {
  if (!count(free)) return null
  if (total == null) return free
  return count(total) && free <= total ? free : null
}

function gpuMemory(device) {
  if (!device) return null
  const { freeMiB, totalMiB, usedMiB } = device
  if (freeMiB != null) {
    const free = freeMemory(freeMiB, totalMiB)
    return free == null ? null : free / 1024
  }
  if (!count(totalMiB) || !count(usedMiB) || usedMiB > totalMiB) return null
  return (totalMiB - usedMiB) / 1024
}

// History is newest first. Keep the original timing depth and never extrapolate.
function measurements(history, state, context, memory) {
  const byFile = new Map()
  if (!Array.isArray(history)) return byFile
  for (const run of history) {
    if (!run?.id || run.id === 'Baseline' || run.imported) continue
    try {
      validate(run)
    } catch {
      continue
    }
    const first = run.rows[0]
    const file = key(first.model_filename)
    if (byFile.has(file) || run.rows.some((r) => key(r.model_filename) !== file)) continue
    if (memory === 'cpu' && first.n_gpu_layers > 0) continue
    if (
      state?.gpu?.name &&
      typeof first.gpu_info === 'string' &&
      first.gpu_info &&
      normalized(first.gpu_info) !== normalized(state.gpu.name)
    )
      continue
    if (
      state?.cpu?.name &&
      typeof first.cpu_info === 'string' &&
      first.cpu_info &&
      normalized(first.cpu_info) !== normalized(state.cpu.name)
    )
      continue
    const depth = get(run, context) ? context : 0
    byFile.set(file, {
      id: run.id,
      depth,
      prefill: get(run, depth, 0).avg_ts,
      decode: get(run, depth).avg_ts,
    })
  }
  return byFile
}

// Rank configurations to try, never model quality. One device per budget, one sequence.
export function shortlist({
  state,
  history = [],
  context = 8192,
  workload = 'chat',
  reserveGiB = 1,
  hostReserveGiB = 2,
  memory,
  downloadGB = Infinity,
  priority = 'balanced',
} = {}) {
  if (![reserveGiB, hostReserveGiB].every(count) || context > 2 ** 31)
    throw new RangeError('Check the memory reserve and context size.')
  const gpu = gpuMemory(state?.gpu)
  const ram = freeMemory(state?.ram?.freeGiB, state?.ram?.totalGiB)
  const apple = state?.os?.platform === 'darwin' && state.os.arch === 'arm64'
  memory ??= gpu != null ? 'discrete' : apple ? 'unified' : 'cpu'
  if (!['cpu', 'unified', 'discrete'].includes(memory)) throw new RangeError('Unknown memory type.')
  const discrete = memory === 'discrete'
  const ready = ram != null || (discrete && gpu != null)
  const gpuGiB = discrete ? (gpu ?? 0) : 0
  const ramGiB = ram ?? 0
  const usableGpuGiB = Math.max(0, gpuGiB - reserveGiB)
  const usableRamGiB = Math.max(0, ramGiB - hostReserveGiB)
  const files = new Map()
  if (Array.isArray(state?.models))
    for (const path of state.models) {
      if (typeof path === 'string' && /\.gguf$/i.test(path)) files.set(key(path), basename(path))
    }
  const rows = plan({
    gpuGiB: usableGpuGiB,
    ramGiB: usableRamGiB,
    context,
    workload: workload === 'coding' ? 'code' : workload,
    priority,
    models: [...files.values()],
    downloadGB,
  })
  const measured = measurements(history, state, context, memory)
  const candidates = rows.map((row) => {
    const file = basename(row.url)
    const id = key(file)
    const filename = files.get(id) ?? file
    files.delete(id)
    const budget = row.placement === 'GPU' ? usableGpuGiB : usableGpuGiB + usableRamGiB
    const placement = memory === 'unified' && row.placement === 'CPU' ? 'Unified' : row.placement
    return {
      ...row,
      filename,
      placement: ready ? placement : 'Unknown',
      reason: ready ? row.reason : 'Enter available memory to estimate fit.',
      headroomGiB: ready ? Math.round((budget - row.estimatedGiB) * 100) / 100 : null,
      measured: measured.get(id) ?? null,
    }
  })
  return {
    memory,
    gpuGiB,
    ramGiB,
    usableGpuGiB,
    usableRamGiB,
    context,
    ready,
    candidates,
    best: candidates.find((row) => row.eligible) ?? null,
    unknown: [...files.values()],
  }
}
