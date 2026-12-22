import type { Adapter, Home, Machine, Run, Setup } from './types.js'

export function esc(value: unknown): string {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

export function findGpu(machine: Machine, setup: Pick<Setup,'gpu'|'backend'> | Home['projection'], origin?: Machine): Adapter | undefined {
  const name = setup.gpu?.trim().toLowerCase()
  if (!name || machine.unavailable) return
  const matches = machine.gpus.filter(g => g.backend === setup.backend && g.name.trim().toLowerCase() === name)
  if (matches.length !== 1) return
  const gpu = matches[0]!
  if (!origin || origin === machine) return gpu
  // Keep repeated polls on the same device as the quote, as in plan::same_device.
  const first = findGpu(origin, setup)
  if (first && first.index === gpu.index && first.vendor === gpu.vendor &&
      first.driver === gpu.driver && first.total === gpu.total && origin.unified === machine.unified) return gpu
}

export function device(name: string): string {
  return name.replace(/^(NVIDIA GeForce |AMD Radeon\(TM\) )/, '')
    .replace(/ \d+-Core Processor$/, '').replace(/\(R\)|\(TM\)/g, '')
}

export function expertRequest(blocks: number | null) {
  if (blocks === null) return 'Not recorded'
  if (blocks === 0) return 'None'
  return blocks === 1 ? 'First block' : `First ${blocks} blocks`
}

export const gib = 1024 ** 3

// Old CPU reports can list a graphics card found by llama-bench.
export function testDevice(r: Run) {
  if (r.backend === 'cpu') return r.cpu ? device(r.cpu) + ' · CPU only' : 'CPU only'
  return r.gpu ? device(r.gpu) : ''
}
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

// A 0.47 GiB file and a 0.50 GiB one can be different precision choices.
export function fileSize(bytes: number): string {
  return bytes >= gib || bytes < gib / 10 ? size(bytes) : (bytes / gib).toFixed(2) + '\u00a0GiB'
}

// An upper bound must never round below the authorized transfer.
export function allowance(bytes: number): string {
  if (bytes < gib) return `${Math.ceil(bytes / 1024 ** 2)}\u00a0MiB`
  return `${(Math.ceil(10 * bytes / gib) / 10).toFixed(1)}\u00a0GiB`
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
  if (s < 1) return 'under a second'
  if (s < 1.5) return '1 second'
  return s < 90 ? `${Math.round(s)} seconds` : `${number(s / 60)} minutes`
}

function missingLibrary(name: string, ubuntu: string): string {
  return `Gauge couldn’t find ${name}. On Ubuntu, install ${ubuntu} and check again.`
}

export function appsBlocked(reason: Setup['blocked']) {
  return reason === 'apps' || reason === 'appsUnknown' || reason === 'appsRestored'
}

export function graphicsBlocked(reason: Setup['blocked']) {
  switch (reason) {
    case 'gpuUnknown': case 'cudaDriver': case 'vulkanDriver':
    case 'libcuda.so.1': case 'libvulkan.so.1': return true
    default: return false
  }
}

export function graphicsDetail(issue: string | null | undefined) {
  switch (issue) {
    case 'libvulkan.so.1': return 'Missing libvulkan.so.1. On Ubuntu, check the libvulkan1 package and the driver for your card.'
    case 'libcuda.so.1': return 'Missing libcuda.so.1. Check the NVIDIA driver. In WSL, check the Windows driver and Linux library paths.'
    case 'vcRuntime': return 'The graphics engine requires the Microsoft Visual C++ v14 runtime.'
    case 'vulkanDriver': return 'Gauge couldn’t find vulkan-1.dll. Check for a driver update from the graphics card maker.'
    case 'cudaDriver': return 'Gauge couldn’t find nvcuda.dll. Check for a driver update from NVIDIA.'
    default: return ''
  }
}

export function shortfall(gap: number) {
  if (gap >= gib) return 'about ' + size(gap)
  return gap < 1024**2 ? number(gap) + (gap === 1 ? ' byte' : ' bytes') : 'about ' + number(gap/1024**2) + ' MiB'
}

export function blocked(home: Pick<Home,'setup'|'machine'>): string | null {
  const issue = setupIssue(home)
  if (!home.machine.busy) return issue
  return issue ? 'Wait for the game or heavy graphics work to end. ' + issue
    : 'A game or heavy graphics workload was running at the last check. Check again when it ends.'
}

function setupIssue(home: Pick<Home,'setup'|'machine'>): string | null {
  const { setup: s, machine: m } = home
  const gpu = findGpu(m, s)
  switch (s.blocked) {
    case 'libgomp.so.1': return missingLibrary(s.blocked, 'libgomp1')
    case 'libstdc++.so.6': return missingLibrary(s.blocked, 'libstdc++6')
    case 'libgcc_s.so.1': return missingLibrary(s.blocked, 'libgcc-s1')
    case 'libssl.so.3':
    case 'libcrypto.so.3': return missingLibrary(s.blocked, 'libssl3 or libssl3t64')
    case 'cpuPackage': return 'The included CPU engine is missing or damaged. Reinstall Gauge before testing.'
    case 'vcRuntime': return s.graphicsIssue === 'vcRuntime'
      ? 'The graphics engine needs extra Windows software. The included processor engine may be slower.'
      : 'Install the Microsoft Visual C++ v14 Redistributable for this PC, then check again. No files have been downloaded.'
    case 'libvulkan.so.1': return 'Gauge couldn’t find the Vulkan library for your graphics card. Your processor may be slower.'
    case 'libcuda.so.1': return 'Gauge couldn’t find the NVIDIA driver library. Your processor may be slower.'
    case 'vulkanDriver': return 'Gauge couldn’t find the Vulkan driver library. Check the graphics driver or try your processor. Replies may be slower.'
    case 'cudaDriver': return 'Gauge couldn’t find the NVIDIA driver library. Check the graphics driver or try your processor. Replies may be slower.'
    case 'apps': return 'Open apps changed. Check again to see which tests still match this computer.'
    case 'appsUnknown': return 'Gauge couldn’t tell which apps were open. Check again before loading the model.'
    case 'appsRestored': return 'Gauge can check open apps again. Refresh to see which past tests still match.'
    case 'sensor': return 'Gauge lost its reading of this computer. Check again before loading the model.'
    case 'placement': return 'The available processor or graphics card changed. Check again to see where this model fits.'
    case 'modelCopy': return 'Gauge can’t use the model files in its download folder. Choose a folder with another copy. Gauge will check it before use.'
    case 'runtimeCopy': return 'Gauge can’t use the folder for its local engine. Check the cost of a separate copy. The original stays in place.'
    case 'repairBlocked': return 'Gauge can’t use either engine folder. Check the permissions for the Gauge data folder before trying again.'
    case 'runtimeUnavailable': return 'No verified version of llama.cpp is available for this system.'
    case 'gpu':
    case 'memory': {
      const graphics = s.blocked === 'gpu'
      const pool = graphics ? 'GPU memory' : m.unified ? 'shared memory' : 'RAM'
      const needed = graphics ? s.gpuNeeded + s.reserveGpu : s.ramNeeded + s.reserveRam
      const total = graphics ? gpu?.total : m.ramTotal
      const free = graphics ? gpu?.free : m.ramAvailable
      const estimate = `Allow about ${size(needed)} of ${pool}, including room for other apps.`
      if (total && total < needed) {
        if (size(total) === size(needed)) return `${estimate} Total memory was ${shortfall(needed-total)} short at the last check. Closing apps wouldn’t help. Try a smaller model.`
        const capacity = free == null ? `Gauge could see only ${size(total)}` : `${size(free)} of ${size(total)} was free at the last check`
        return `${estimate} ${capacity}. Try a smaller model.`
      }
      if (free == null) return `${estimate} Check free memory and try again.`
      const reading = free < needed && size(free) === size(needed)
        ? `The last check was ${shortfall(needed-free)} short.`
        : `${size(free)} was free at the last check.`
      return `${estimate} ${reading} Close other apps if needed, then check again.`
    }
    case 'memoryUnknown': return 'At the last check, Gauge couldn’t read free RAM. Check your system monitor and try again.'
    case 'disk': {
      const missing = m.diskAvailable == null || m.diskAvailable >= s.diskNeeded ? '' :
        ` The last check was ${shortfall(s.diskNeeded-m.diskAvailable)} short.`
      return `Allow ${allowance(s.diskNeeded)} of free disk space.${missing}`
    }
    case 'diskUnknown': return 'Gauge could not check free disk space. No download has started.'
    case 'gpuUnknown': return gpu
      ? 'The last check couldn’t confirm the graphics card was ready for this test. Replies may be slower on your processor.'
      : 'The selected graphics card was unavailable at the last check. Your processor may be slower.'
    case 'offline': return 'This computer is offline and the model isn’t on it yet. Models already here still work, and so do your saved results.'
    case 'simulation': return 'This is a simulated computer. Tests need the installed app.'
    case 'busy':
    case null: return null
    default: return 'Gauge couldn’t confirm this setup will run. Check the memory and engine in Setup details.'
  }
}

export function reason(home: Home, identify = false): string {
  const { setup: s, machine: m } = home
  const gpu = findGpu(m, s)
  const name = identify ? s.model.title : 'It'
  const usage = `${name} should fit in about ${size(s.ramNeeded)} of RAM.`
  if (s.graphicsIssue) return `${usage} Gauge can’t use the graphics card here, so replies may be slower.`
  if (s.bundledCpu) return `${usage} Your processor can run it with the engine included in Gauge.`
  if (m.unified) return `${name} should fit in about ${size(s.ramNeeded)} of shared memory.`
  if (!gpu || !s.layers) {
    if (!m.gpus.length && identify) return `${name} should run on your processor using about ${size(s.ramNeeded)} of RAM.`
    return m.gpus.length ? `${usage} Replies may be slower on your processor.` :
      `${usage} Your processor can do the work without a graphics card.`
  }
  if (s.layout?.mappedBytes) return `${name} needs about ${size(s.gpuNeeded)} on your ${device(gpu.name)} and ${size(s.ramNeeded)} of RAM, including the lookup table.`
  if (s.layers <= s.model.layers) return `Your ${device(gpu.name)} can hold part of ${identify ? name : 'the model'}. Replies may be slower when your processor shares the work.`
  return `${name} should fit on your ${device(gpu.name)} using about ${size(s.gpuNeeded)} of GPU memory.`
}

export function transfer(s: Setup): string {
  if (s.localCopyBytes) {
    const runtime = s.runtimeBytes ? ` · Up to ${allowance(s.runtimeBytes)} for the engine` : ''
    return `${fileSize(s.localCopyBytes)} temporary local copy${runtime}`
  }
  if (!s.modelBytes && !s.runtimeBytes) return 'Already downloaded'
  if (!s.modelBytes) return `Engine only · Up to ${allowance(s.runtimeBytes)}`
  if (s.resumableBytes || s.runtimeBytes) return `Up to ${allowance(s.modelBytes + s.runtimeBytes)} download`
  return `${fileSize(s.modelBytes)} download`
}

export function placementNote(s: Setup) {
  const layout = s.layout
  if (!layout) return 'Gauge estimates each layer from its share of the file. Real layers can differ in size.'
  const base = `Based on this file’s tensor sizes, checked ${time(layout.asOf,true)}. Input tables stay off the GPU.`
  if (!layout.mappedBytes) return base
  return base + ` The system estimate reserves the whole ${memorySize(layout.mappedBytes)} lookup table. The engine can read pages from disk as needed and use less RAM.`
}
