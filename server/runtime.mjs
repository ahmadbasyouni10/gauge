import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { freemem, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const bench = dirname(import.meta.dirname)
const root = dirname(bench)
const local = join(root, 'LocalAI')
const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
const modelFile = 'Qwen3.5-9B-Q4_K_M.gguf'
const chatURL = 'http://127.0.0.1:8080'
const shell =
  [
    join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'),
    resolve(dirname(process.execPath), '../../powershell/pwsh.exe'),
  ].find((path) => existsSync(path)) || 'pwsh.exe'
const psArgs = ['-NoLogo', '-NoProfile', '-NonInteractive', '-File']
const probe = { windowsHide: true, timeout: 3500 }

let chatAction = null
let benchmark = null

async function chatState() {
  try {
    const response = await fetch(chatURL + '/v1/models', {
      signal: AbortSignal.timeout(1800),
      redirect: 'error',
    })
    if (response.status === 503) return 'starting'
    if (response.ok && (await response.json()).data?.some((m) => m.id === 'local-qwen'))
      return 'running'
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return 'stopped'
  }
  return 'occupied'
}

async function gpuInfo() {
  const { stdout } = await exec(
    join(system, 'nvidia-smi.exe'),
    [
      '--id=0',
      '--query-gpu=name,memory.used,memory.total,driver_version',
      '--format=csv,noheader,nounits',
    ],
    probe,
  )
  const [name, used, total, driver] = stdout.trim().split(/,\s*/)
  if (!Number.isFinite(+used) || !(+total > 0)) return null
  return { name, usedMiB: +used, totalMiB: +total, driver }
}

const appNames = {
  chrome: 'Chrome',
  msedge: 'Edge',
  firefox: 'Firefox',
  brave: 'Brave',
  discord: 'Discord',
  spotify: 'Spotify',
  code: 'VS Code',
  cursor: 'Cursor',
  codex: 'Codex',
  'docker desktop': 'Docker Desktop',
  steam: 'Steam',
  ollama: 'Ollama',
}

async function commonApps() {
  const { stdout } = await exec(join(system, 'tasklist.exe'), ['/FO', 'CSV', '/NH'], probe)
  const names = new Set([...stdout.matchAll(/^"([^"]+)\.exe",/gim)].map((m) => m[1].toLowerCase()))
  return Object.keys(appNames)
    .filter((key) => names.has(key))
    .map((key) => appNames[key])
}

async function modelsOnDisk() {
  const files = await readdir(local, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  return files
    .filter(
      (file) =>
        file.isFile() &&
        /\.gguf$/i.test(file.name) &&
        !/^mmproj/i.test(file.name) &&
        !/-(?!00001)\d{5}-of-\d{5}\.gguf$/i.test(file.name),
    )
    .map((file) => file.name)
    .sort()
}

export async function status() {
  const [chat, gpu, apps, models] = await Promise.all([
    chatState(),
    gpuInfo().catch(() => null),
    commonApps().catch(() => []),
    modelsOnDisk(),
  ])
  return {
    chat: chatAction === 'start' ? 'starting' : chat,
    gpu,
    apps,
    models,
    ram: { freeGiB: freemem() / 2 ** 30, totalGiB: totalmem() / 2 ** 30 },
  }
}

function requireIdle() {
  if (chatAction || benchmark) throw new Error('Another operation is in progress.')
}

export async function startChat() {
  requireIdle()
  chatAction = 'start'
  try {
    const state = await chatState()
    if (state === 'running') return true
    if (state !== 'stopped')
      throw new Error('Port 8080 is in use. Check its listener before starting Qwen.')
    if (!(await modelsOnDisk()).includes(modelFile))
      throw new Error('Qwen weights are missing from LocalAI.')
    const child = spawn(
      join(local, 'llama-server.exe'),
      [
        '-m',
        modelFile,
        '-a',
        'local-qwen',
        '-ngl',
        '99',
        '-c',
        '16384',
        '-np',
        '1',
        '-fa',
        'on',
        '--reasoning',
        'off',
        '--offline',
        '--host',
        '127.0.0.1',
        '--port',
        '8080',
        '--cors-origins',
        chatURL,
        '--no-agent',
      ],
      { cwd: local, stdio: 'ignore', windowsHide: true },
    )
    let failed = false
    child.once('error', () => {
      failed = true
    })
    child.unref()
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      await wait(500)
      if (failed || child.exitCode !== null)
        throw new Error('Qwen failed to start. Check the runtime and free VRAM.')
      if ((await chatState()) === 'running') return true
    }
    throw new Error('Qwen is still loading after 90 seconds. Check its status again.')
  } finally {
    chatAction = null
  }
}

export async function stopChat() {
  requireIdle()
  chatAction = 'stop'
  try {
    const state = await chatState()
    if (state === 'stopped') return true
    if (state === 'occupied') throw new Error('The listener could not be verified as Qwen.')
    await exec(shell, [...psArgs, join(bench, 'server', 'StopChat.ps1')], {
      windowsHide: true,
      timeout: 20_000,
    })
    if ((await chatState()) !== 'stopped') throw new Error('The chat listener is still active.')
    return true
  } finally {
    chatAction = null
  }
}

export function getProgress() {
  return { running: Boolean(benchmark), message: benchmark?.message ?? 'Ready' }
}

export async function cancelBench() {
  const job = benchmark
  if (!job || job.cancelled) return false
  job.cancelled = true
  job.message = 'Cancelling benchmark'
  const child = job.child
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    try {
      await exec(join(system, 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], probe)
    } catch {
      if (child.exitCode === null && child.signalCode === null) {
        job.cancelled = false
        job.message = 'Benchmark still running'
        throw new Error('Could not stop this benchmark. Try cancelling again.')
      }
    }
  }
  return true
}

export async function runBench({ scenario, suite, model = modelFile, layers = 99 } = {}) {
  requireIdle()
  if (!['Desktop', 'Busy', 'Quiet'].includes(scenario)) throw new Error('Invalid desktop scenario.')
  if (!['Quick', 'Full'].includes(suite)) throw new Error('Invalid benchmark suite.')
  if (!Number.isInteger(layers) || layers < 0 || layers > 999)
    throw new Error('Invalid GPU layer count.')
  const job = { message: 'Checking model and chat status', cancelled: false }
  benchmark = job
  try {
    if (!(await modelsOnDisk()).includes(model)) throw new Error('Select an installed GGUF file.')
    if ((await chatState()) !== 'stopped') throw new Error('Stop Qwen before benchmarking.')
    if (job.cancelled) throw new Error('Benchmark cancelled.')
    job.message = 'Reading model and checking its SHA-256'
    const execution = exec(
      shell,
      [
        ...psArgs,
        join(bench, 'Run.ps1'),
        '-Model',
        join(local, model),
        '-Scenario',
        scenario,
        '-Suite',
        suite,
        '-Layers',
        String(layers),
        '-NoOpen',
      ],
      { cwd: bench, windowsHide: true },
    )
    job.child = execution.child
    job.child.stdout.on('data', (chunk) => {
      if (!job.cancelled && chunk.includes('Running ')) job.message = 'Measuring prefill and decode'
    })
    const { stdout } = await execution
    const id = stdout.match(
      /^Saved .*?[\\/](\d{8}-\d{6}-\d{3}-(?:Desktop|Busy|Quiet))[\\/]result\.json\s*$/m,
    )?.[1]
    if (!id) throw new Error('The benchmark produced no result file.')
    const result = await readFile(join(bench, 'runs', id, 'result.json'), 'utf8')
    return JSON.parse(result.replace(/^\uFEFF/, ''))
  } catch (error) {
    if (job.cancelled) throw new Error('Benchmark cancelled.')
    if (error.cmd)
      throw new Error(
        'Benchmark failed. Check memory, model compatibility, and whether another server is running.',
      )
    throw error
  } finally {
    benchmark = null
  }
}
