import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { availableParallelism, cpus, freemem, release, totalmem, version } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const GiB = 1024 ** 3
const basicFields = 'index,name,memory.used,memory.total,memory.free,driver_version'
const fields =
  basicFields +
  ',utilization.gpu,temperature.gpu,power.draw,power.limit,clocks.current.graphics,clocks.current.memory'

function nvidiaTool() {
  if (process.platform === 'win32') {
    return [
      join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe'),
      join(
        process.env.ProgramFiles || 'C:\\Program Files',
        'NVIDIA Corporation',
        'NVSMI',
        'nvidia-smi.exe',
      ),
    ].find(existsSync)
  }
  if (process.platform === 'linux')
    return ['/usr/bin/nvidia-smi', '/usr/lib/wsl/lib/nvidia-smi', '/usr/local/bin/nvidia-smi'].find(
      existsSync,
    )
}

function reading(text, max = Number.MAX_SAFE_INTEGER) {
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null
  return Number(text) <= max ? Number(text) : null
}

export function parseGPUs(output) {
  const devices = new Map()
  for (const line of output.split(/\r?\n/)) {
    const cells = line.split(',').map((cell) => cell.trim())
    if (cells.length !== 6 && cells.length !== 12) continue
    const [id, name, used, total, free, driver, load, temp, watts, limit, clock, memoryClock] = cells
    const index = reading(id)
    const totalMiB = reading(total)
    const usedMiB = reading(used, totalMiB)
    if (!Number.isInteger(index) || !name || !totalMiB || usedMiB == null) continue
    const available = reading(free, totalMiB)
    devices.set(index, {
      index,
      name,
      driver,
      usedMiB,
      totalMiB,
      // Driver reservations may make the reported free memory smaller than total minus used.
      freeMiB: available == null ? null : Math.min(available, totalMiB - usedMiB),
      utilizationPct: reading(load, 100),
      temperatureC: reading(temp),
      powerW: reading(watts),
      powerLimitW: reading(limit),
      graphicsMHz: reading(clock),
      memoryMHz: reading(memoryClock),
    })
  }
  return [...devices.values()].sort((a, b) => a.index - b.index)
}

export async function readGPUs(path = nvidiaTool(), run = exec) {
  if (!path) return []
  for (const query of [fields, basicFields]) {
    try {
      const { stdout } = await run(path, ['--query-gpu=' + query, '--format=csv,noheader,nounits'], {
        windowsHide: true,
        timeout: 1800,
      })
      const devices = parseGPUs(stdout)
      if (devices.length) return devices
    } catch (error) {
      // Older drivers can reject a single optional counter and discard the entire query.
      if (error.killed || error.code === 'ENOENT' || error.code === 'EACCES') break
    }
  }
  return []
}

export function memorySnapshot(total, free, meminfo = '', constraint = 0, available = null) {
  const kib = meminfo.match(/^MemAvailable:\s*(\d+)\s+kB$/m)?.[1]
  const ceiling = constraint > 0 ? Math.min(total, constraint) : total
  const headroom = kib === undefined ? free : Number(kib) * 1024
  // /proc/meminfo can describe the host even when this process is inside a smaller cgroup.
  const bound = ceiling < total && available != null ? Math.min(ceiling, available) : ceiling
  return { totalGiB: ceiling / GiB, freeGiB: Math.max(0, Math.min(headroom, bound)) / GiB }
}

async function memory() {
  const linux = process.platform === 'linux'
  const info = linux ? await readFile('/proc/meminfo', 'utf8').catch(() => '') : ''
  return memorySnapshot(
    totalmem(),
    freemem(),
    info,
    linux ? process.constrainedMemory() : 0,
    linux ? process.availableMemory() : null,
  )
}

async function identify() {
  const { platform, arch } = process
  const cores = cpus()
  const cpu = {
    name: cores[0]?.model.trim() || arch,
    logicalCores: cores.length || availableParallelism(),
  }
  let name = platform === 'darwin' ? 'macOS' : version()
  if (platform === 'linux') {
    const info = await readFile('/etc/os-release', 'utf8').catch(() => '')
    name = info.match(/^PRETTY_NAME=["']?([^"'\n]+)["']?$/m)?.[1] || 'Linux'
    if (/microsoft/i.test(release())) name += ' · WSL'
  }
  return { cpu, os: { name, platform, arch, release: release() } }
}

let identity
export async function diagnostics() {
  identity ??= identify()
  const [host, ram, gpus] = await Promise.all([identity, memory(), readGPUs()])
  return { ...host, ram, gpus, gpu: gpus[0] ?? null, sampledAt: new Date().toISOString() }
}
