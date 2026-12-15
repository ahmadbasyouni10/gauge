import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, writeFile, stat, open } from 'node:fs/promises'
import { once } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { dirname, resolve, join, basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { runTrial, policy, checkClients } from './runner.mjs'
import { pack } from './pack.mjs'

const root = import.meta.dirname
const idPattern = /^[a-z0-9][a-z0-9_-]{0,29}$/
const enginePort = 18444
const loopback = '127.0.0.1'
const allowedClients = [
  { id: 'opencode', title: 'OpenCode', version: '1.19.6', mode: 'Build agent · file tools' },
  { id: 'aider', title: 'Aider', version: '0.86.2', mode: 'Whole-file edits' },
]
export function plan(config) {
  const schedule = scheduleStudy(config)
  for (const m of config.models) {
    if (
      !Array.isArray(m.files) ||
      m.files.length < 1 ||
      m.files.length > 128 ||
      !m.files.every((path) => typeof path === 'string' && /\.gguf$/i.test(path)) ||
      new Set(m.files).size !== m.files.length
    )
      throw Error('Supply all distinct local GGUF files, first shard first.')
  }
  return schedule
}

// Both launchers use this order. The native launcher verifies its own GGUFs
// and sends only ordered digests to the host running the clients.
export function scheduleStudy(config) {
  const seen = new Set()
  const total = config.rounds ?? 1
  const context = config.context ?? 16384
  if (!Number.isInteger(total) || total < 1 || total > 10) throw Error('Choose 1 to 10 rounds.')
  if (!Number.isInteger(context) || context < 8192 || context > 131072)
    throw Error('Choose 8192 to 131072 context tokens.')
  if (!Array.isArray(config.models) || !config.models.length || config.models.length > 12)
    throw Error('Choose 1 to 12 models.')
  for (const m of config.models) {
    if (
      typeof m.id !== 'string' ||
      !idPattern.test(m.id) ||
      seen.has(m.id) ||
      m.id.startsWith('gauge-') ||
      m.id === 'constructor' ||
      m.id === 'prototype'
    )
      throw Error('Give each model a unique short lowercase ID.')
    seen.add(m.id)
    if (typeof m.title !== 'string' || !m.title.trim() || m.title.length > 100)
      throw Error('Supply a model title.')
    if (!Number.isInteger(m.gpuLayers) || m.gpuLayers < 0 || m.gpuLayers > 999)
      throw Error('Set gpuLayers between 0 and 999.')
    if (
      m.cpuExperts !== undefined &&
      (!Number.isInteger(m.cpuExperts) || m.cpuExperts < 0 || m.cpuExperts > 1024)
    )
      throw Error('Invalid CPU expert layer count.')
  }
  const tasks = config.tasks
  if (
    !Array.isArray(tasks) ||
    !tasks.length ||
    tasks.length > 80 ||
    new Set(tasks).size !== tasks.length ||
    !tasks.every(
      (t) =>
        typeof t === 'string' && idPattern.test(t) && !['all', 'prototype', 'constructor'].includes(t),
    )
  )
    throw Error('Provide a list of distinct task IDs.')
  const clients = config.clients ?? allowedClients.map((c) => c.id)
  if (
    !Array.isArray(clients) ||
    !clients.length ||
    new Set(clients).size !== clients.length ||
    clients.some((id) => !allowedClients.some((c) => c.id === id))
  )
    throw Error('Select distinct supported clients.')
  if (clients.length * tasks.length * config.models.length * total > 2000)
    throw Error('Split the study into reports of at most 2,000 attempts.')
  const blocks = []
  for (let round = 1; round <= total; round++) {
    const models = round % 2 ? config.models : config.models.toReversed()
    for (const model of models) {
      const reverse = (config.models.indexOf(model) + round) % 2 === 0
      const order = reverse ? tasks.toReversed() : tasks
      const attempts = order.flatMap((taskId) =>
        ((tasks.indexOf(taskId) % 2 === 1) !== reverse ? clients.toReversed() : clients).map(
          (client) => ({
            taskId,
            client,
          }),
        ),
      )
      blocks.push({ round, model, attempts })
    }
  }
  return {
    blocks,
    clients: clients.map((id) => allowedClients.find((c) => c.id === id)),
    rounds: total,
    context,
  }
}

export function engineFlags(plan, config) {
  const cache = config.cache ?? 'q8_0'
  if (!['f16', 'q8_0', 'q4_0'].includes(cache)) throw Error('Unsupported cache type.')
  return [
    '-fa',
    'on',
    '-ctk',
    cache,
    '-ctv',
    cache,
    '-c',
    String(plan.context),
    '-np',
    '1',
    '--cache-ram',
    '0',
    '--offline',
    '--reasoning',
    'off',
    '--no-agent',
  ]
}
export function placement(m) {
  return ['-ngl', String(m.gpuLayers), ...(m.cpuExperts ? ['--n-cpu-moe', String(m.cpuExperts)] : [])]
}
export async function sha256(file) {
  const hash = createHash('sha256')
  for await (const part of createReadStream(file)) hash.update(part)
  return hash.digest('hex')
}
async function available() {
  const socket = createServer()
  socket.listen(enginePort, loopback)
  await once(socket, 'listening')
  await new Promise((resolve) => socket.close(resolve))
}
async function waitReady(child, alias, signal) {
  const deadline = Date.now() + 180000
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    if (child.exitCode !== null || child.signalCode !== null)
      throw Error('llama-server exited before loading. Inspect server.log.')
    try {
      const response = await fetch('http://' + loopback + ':' + enginePort + '/v1/models', {
        redirect: 'error',
        signal: AbortSignal.timeout(1500),
      })
      if (response.ok && (await response.json()).data?.[0]?.id === alias) return
    } catch {}
    await delay(500)
  }
  throw Error('Model load timed out.')
}
async function stop(child, closed) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  if (!(await Promise.race([closed.then(() => true), delay(10000, false, { ref: false })]))) {
    child.kill('SIGKILL')
    await closed
  }
}
export async function runBlock({ folder, block, manifest, exe, configDir, signal }) {
  await available()
  const model = block.model
  const alias = 'gauge-' + model.id
  const out = join(folder, model.id + '-r' + block.round)
  await mkdir(out)
  const args = [
    '-m',
    resolve(configDir, model.files[0]),
    '-a',
    alias,
    ...placement(model),
    ...manifest.arguments,
    '--host',
    loopback,
    '--port',
    String(enginePort),
    '--cors-origins',
    'http://' + loopback + ':' + enginePort,
  ]
  const log = await open(join(out, 'server.log'), 'wx')
  const child = spawn(exe, args, { cwd: dirname(exe), windowsHide: true, stdio: ['ignore', log, log] })
  const closed = new Promise((resolve) => child.once('close', resolve))
  const started = once(child, 'spawn')
  try {
    await started
    signal.throwIfAborted()
    await waitReady(child, alias, signal)
    for (const a of block.attempts) {
      signal.throwIfAborted()
      const row = await runTrial({
        ...a,
        model: alias,
        out,
        signal,
        context: Number(manifest.arguments[manifest.arguments.indexOf('-c') + 1]),
      })
      if (row.status === 'grader error' || !row.calls.length)
        throw Error('No usable measurement. See client.log and grader output in ' + out)
    }
  } finally {
    await stop(child, closed)
    await log.close()
  }
}

export function engineVersion(exe) {
  const version = spawnSync(exe, ['--version'], {
    timeout: 15000,
    windowsHide: true,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (version.status !== 0) throw Error('llama-server --version failed')
  return (
    (version.stdout + '\n' + version.stderr).match(/version:\s*([^\n\r]+)/i)?.[1] || 'version unknown'
  )
}

export async function study(file, execute) {
  const config = JSON.parse(await readFile(file, 'utf8'))
  const schedule = plan(config)
  const flags = engineFlags(schedule, config)
  const configDir = dirname(resolve(file))
  const exe = resolve(configDir, config.server)
  if (!(await stat(exe)).isFile()) throw Error('Supply the path to a local llama-server executable.')
  for (const task of config.tasks) await stat(join(root, 'tasks', task, 'task.json'))
  for (const model of config.models) {
    let bytes = 0
    for (const path of model.files) bytes += (await stat(resolve(configDir, path))).size
    console.log(model.title, (bytes / 2 ** 30).toFixed(2) + ' GiB', placement(model).join(' '))
  }
  const n = schedule.blocks.reduce((n, b) => n + b.attempts.length, 0)
  console.log(
    n +
      ' attempts · up to ' +
      n * policy.tokens +
      ' generated tokens · ' +
      policy.seconds +
      's limit each',
  )
  if (!execute) {
    console.log('Plan only. Add --execute to load each model and run the clients.')
    return
  }
  if (!process.env.GAUGE_TOOLS) throw Error('Set GAUGE_TOOLS first. See coding/INSTALL.md.')
  if (!['win32', 'linux'].includes(process.platform))
    throw Error('This runner uses Linux isolation or WSL2. The portable benchmark CLI is in native/.')
  console.log(checkClients())
  const engine = engineVersion(exe)
  const models = []
  for (const model of config.models) {
    const hashes = []
    for (const name of model.files) hashes.push(await sha256(resolve(configDir, name)))
    if (model.sha256 && JSON.stringify(hashes) !== JSON.stringify(model.sha256))
      throw Error('Model checksum mismatch: ' + model.id)
    models.push({
      id: 'gauge-' + model.id,
      title: model.title,
      variant: model.variant || basename(model.files[0]),
      sha256: hashes,
      extra: placement(model),
    })
  }
  const manifest = {
    hardware: config.hardware ?? 'Local device',
    environment: process.platform === 'win32' ? 'Windows + WSL2' : 'Linux',
    engine: 'llama.cpp ' + engine,
    arguments: flags,
    models,
    clients: schedule.clients,
    tasks: config.tasks,
    rounds: schedule.rounds,
  }
  const folder = resolve(root, '../runs/coding', new Date().toISOString().replaceAll(':', '-'))
  await mkdir(folder, { recursive: true })
  console.log(folder)
  await writeFile(join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2))
  const ctrl = new AbortController()
  const cancel = () => ctrl.abort()
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  try {
    for (const block of schedule.blocks) {
      ctrl.signal.throwIfAborted()
      await runBlock({ folder, block, manifest, exe, configDir, signal: ctrl.signal })
    }
    const report = await pack(folder, manifest)
    await writeFile(join(folder, 'coding.json'), JSON.stringify(report, null, 2), { flag: 'wx' })
    console.log('Open Coding → Import JSON and select ' + join(folder, 'coding.json'))
  } finally {
    process.off('SIGINT', cancel)
    process.off('SIGTERM', cancel)
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { config: { type: 'string' }, execute: { type: 'boolean' }, check: { type: 'boolean' } },
  })
  if (values.check) {
    if (values.execute || values.config) throw Error('Use --check alone for an offline check.')
    console.log(checkClients())
  } else {
    if (!values.config) throw Error('Pass --config path/to/study.json')
    await study(values.config, values.execute)
  }
}
