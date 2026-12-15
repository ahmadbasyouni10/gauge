import type { Adapter, Home, Machine, Run, Setup } from './types.js'

export function esc(value: unknown): string {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

export function findGpu(machine: Machine, setup: Pick<Setup,'gpu'|'backend'> | Home['projection']): Adapter | undefined {
  const name = setup.gpu?.trim().toLowerCase()
  if (!name) return
  const matches = machine.gpus.filter(g => g.backend === setup.backend && g.name.trim().toLowerCase() === name)
  return matches.length === 1 ? matches[0] : undefined
}

export function device(name: string): string {
  return name.replace(/^(NVIDIA GeForce |AMD Radeon\(TM\) )/, '')
    .replace(/ \d+-Core Processor$/, '').replace(/\(R\)|\(TM\)/g, '')
}

export const gib = 1024 ** 3
export function inGiB(bytes: number): string {
  return bytes > 0 && bytes < gib/20 ? '<0.1' : (bytes/gib).toFixed(1)
}

export function memorySize(bytes: number): string {
  return inGiB(bytes) + '\u00A0GiB'
}

export function size(bytes: number | null): string {
  if (bytes === null) return 'Unavailable'
  if (bytes < gib / 10) return `${Math.ceil(bytes / 1024 ** 2)} MiB`
  return `${(bytes / gib).toFixed(1)}\u00A0GiB`
}

export function time(at: number | string, brief = false): string {
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return 'Date missing'
  const day = date.toLocaleDateString('en-GB', {day: 'numeric', month: 'short',
    year: !brief || date.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined})
  return brief ? day : day + ' · ' + date.toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'})
}

export function number(n: number): string {
  return n.toLocaleString('en-US', {maximumFractionDigits: 1})
}

// Don't round a slow sample up to a passing threshold.
export function rate(n: number): string {
  for (const limit of [3, 15]) {
    if (n < limit && n >= limit - 0.05) return `under ${limit}`
  }
  return n > 0 && n < 0.05 ? 'under 0.1' : number(n)
}

export function duration(ms: number | null): string {
  if (ms === null) return 'Not recorded'
  if (ms < 1000 || (ms > 2000 && ms < 2050)) return `${number(ms)} ms`
  return `${number(ms/1000)} s`
}
export function writing(run: Run): string {
  const s = 500 / run.decode
  return s < 90 ? `${Math.max(1, Math.round(s))} seconds` : `${number(s / 60)} minutes`
}

function missingLibrary(name: string, ubuntu: string): string {
  return `Gauge couldn’t find ${name}. On Ubuntu, install ${ubuntu} and check again.`
}

export function blocked(home: Home): string | null {
  const { setup: s, machine: m } = home
  const gpu = findGpu(m, s)
  switch (s.blocked) {
    case 'libgomp.so.1': return missingLibrary(s.blocked, 'libgomp1')
    case 'libstdc++.so.6': return missingLibrary(s.blocked, 'libstdc++6')
    case 'libgcc_s.so.1': return missingLibrary(s.blocked, 'libgcc-s1')
    case 'libssl.so.3':
    case 'libcrypto.so.3': return missingLibrary(s.blocked, 'libssl3 or libssl3t64')
    case 'cpuPackage': return 'The included CPU engine is missing or damaged. Reinstall Gauge before testing.'
    case 'vcRuntime': return 'Install the Microsoft Visual C++ v14 x64 Redistributable, then check again. No files have been downloaded.'
    case 'vulkanDriver': return 'The Vulkan driver is missing. Update the graphics driver or use your processor.'
    case 'cudaDriver': return 'The NVIDIA driver is missing. Update it or use your processor.'
    case 'apps': return 'Open apps changed. Check again to see which tests still match this computer.'
    case 'runtimeUnavailable': return 'No verified version of llama.cpp is available for this system.'
    case 'gpu': return `This needs about ${size(s.gpuNeeded + s.reserveGpu)} of graphics memory with room for the display. ${size(gpu?.free ?? null)} is free. Close other apps and check again.`
    case 'memory': return `This needs about ${size(s.ramNeeded + s.reserveRam)} including spare memory. ${size(m.ramAvailable)} is free. Close other apps and check again.`
    case 'memoryUnknown': return 'Free memory is unreadable. Check your system monitor and try again.'
    case 'disk': return `Installation needs ${size(s.diskNeeded)} of disk space. ${size(m.diskAvailable)} is available. Free some space and check again.`
    case 'diskUnknown': return 'Gauge could not check free disk space. No download has started.'
    case 'gpuUnknown': return 'The graphics card is unavailable. Use automatic settings to check the processor instead.'
    case 'busy':
    case null: return m.busy ? 'A game or heavy graphics workload is running. Close it before testing.' : null
    default: return 'This setup cannot run with the available resources.'
  }
}

export function reason(home: Home): string {
  const { setup: s, machine: m } = home
  const gpu = findGpu(m, s)
  if (s.bundledCpu) return `It should fit in about ${size(s.ramNeeded)} of system memory. Gauge can run it on your processor with the engine included in the app.`
  if (m.unified) return `It should fit in shared memory, leaving about ${size((m.ramAvailable ?? 0) - s.ramNeeded)} for your other apps.`
  if (!gpu || !s.layers) return `It can use your processor with about ${size(s.ramNeeded)} of memory. No dedicated graphics card required.`
  if (s.layers <= s.model.layers) return `Your ${device(gpu.name)} can hold part of the model. Sharing the work with your processor will slow replies.`
  return `It should fit on your ${device(gpu.name)} with about ${size((gpu.free ?? 0) - s.gpuNeeded)} of graphics memory left after loading.`
}

export function transfer(s: Setup): string {
  if (!s.modelBytes && !s.runtimeBytes) return 'Already downloaded'
  if (!s.modelBytes) return `Model on disk · ${size(s.runtimeBytes)} for the engine`
  return `${size(s.modelBytes + s.runtimeBytes)} download`
}
