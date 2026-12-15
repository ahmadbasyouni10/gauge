import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants, lstatSync } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { validate } from '../web/data.mjs'
import { installedModel } from './installed.mjs'
import { diagnostics } from './telemetry.mjs'
import { marker } from './trace.mjs'

const local = resolve(import.meta.dirname, '../../LocalAI')
const binary = process.platform === 'win32' ? 'llama-bench.exe' : 'llama-bench'
const changed = 'A model file changed or became unavailable. Refresh the inventory.'
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max

export function engineAvailable(root = local) {
  try {
    const file = join(root, binary)
    if (!lstatSync(root).isDirectory() || !lstatSync(file).isFile()) return false
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function settings({
  model,
  scenario = 'Desktop',
  depths = [0],
  repeats = 3,
  layers = 99,
  cpuExperts = 0,
  threads = 0,
  cache = 'f16',
  expectedBytes = null,
  expectedHashes = null,
}) {
  // llama-bench splits -m on commas even when the model is a single argv entry.
  if (typeof model !== 'string' || model.includes(','))
    throw Error('Select one installed GGUF without commas in its name.')
  if (!['Desktop', 'Quiet', 'Busy'].includes(scenario)) throw Error('Invalid desktop scenario.')
  if (
    !Array.isArray(depths) ||
    !integer(depths.length, 1, 16) ||
    depths[0] !== 0 ||
    ![...depths].every((depth, i) => integer(depth, 0, 262144) && (!i || depth > depths[i - 1]))
  )
    throw Error('Choose up to 16 increasing context depths starting at zero.')
  if (!integer(repeats, 1, 10)) throw Error('Use 1 to 10 repetitions.')
  if (!integer(layers, 0, 999) || !integer(cpuExperts, 0, 999)) throw Error('Invalid layer count.')
  if (!integer(threads, 0, 1024)) throw Error('Invalid thread count.')
  if (!['f16', 'q8_0'].includes(cache)) throw Error('Unsupported KV cache type.')
  if (expectedBytes !== null && (!Number.isSafeInteger(expectedBytes) || expectedBytes <= 0))
    throw Error('Invalid expected model size.')
  if (
    expectedHashes !== null &&
    (!Array.isArray(expectedHashes) ||
      !integer(expectedHashes.length, 1, 32) ||
      ![...expectedHashes].every(
        (h) => h === null || (typeof h === 'string' && /^[a-f0-9]{64}$/i.test(h)),
      ))
  )
    throw Error('Invalid SHA-256 list.')
  const parameters = { depths: [...depths], repeats, layers, cpuExperts, threads, cache }
  const args = [
    '-ngl',
    String(layers),
    ...(layers === 0 ? ['--device', 'none'] : []),
    ...(cpuExperts ? ['--n-cpu-moe', String(cpuExperts)] : []),
    ...(threads ? ['-t', String(threads)] : []),
    '-fa',
    'on',
    '-ctk',
    cache,
    '-ctv',
    cache,
    '-p',
    '512',
    '-n',
    '128',
    '-d',
    depths.join(','),
    '-r',
    String(repeats),
    '-o',
    'json',
    '--progress',
  ]
  return { model, scenario, parameters, args, expectedBytes, expectedHashes: expectedHashes?.slice() }
}

function same(a, b) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  )
}

async function identity(path) {
  const info = await lstat(path, { bigint: true })
  if (!info.isFile() || (await realpath(path)) !== path) throw Error(changed)
  return info
}

async function fingerprint(root, request, signal, progress) {
  const { model, expectedBytes, expectedHashes } = request
  // installedModel verifies the inventory key, full shard set and GGUF headers.
  const { sources } = await installedModel(root, model)
  const variant = sources[0].variants[0]
  const parts = variant.files
  if (expectedBytes != null && expectedBytes !== variant.bytes)
    throw Error('Model size does not match the selected files.')
  if (expectedHashes && expectedHashes.length !== parts.length)
    throw Error('SHA-256 count does not match the shard count.')
  const files = []
  const before = []
  const combined = parts.length > 1 ? createHash('sha256') : null
  const buffer = Buffer.allocUnsafe(4 * 1024 * 1024)
  let verified = 0
  let nextUpdate = performance.now() + 500
  for (const [i, part] of parts.entries()) {
    signal.throwIfAborted()
    progress({
      phase: 'loading',
      message: 'Verifying SHA-256 · file ' + (i + 1) + ' of ' + parts.length,
    })
    const path = join(root, dirname(model), part.path)
    const info = await identity(path)
    if (Number(info.size) !== part.bytes) throw Error(changed)
    const flags =
      process.platform === 'win32'
        ? constants.O_RDONLY
        : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    const handle = await open(path, flags)
    const hash = createHash('sha256')
    try {
      if (!same(info, await handle.stat({ bigint: true }))) throw Error(changed)
      let left = part.bytes
      while (left > 0) {
        signal.throwIfAborted()
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, left), null)
        if (!bytesRead) throw Error(changed)
        const chunk = buffer.subarray(0, bytesRead)
        hash.update(chunk)
        combined?.update(chunk)
        left -= bytesRead
        verified += bytesRead
        if (performance.now() >= nextUpdate) {
          progress({
            phase: 'loading',
            message: 'Verifying SHA-256 · ' + Math.floor((100 * verified) / variant.bytes) + '%',
          })
          nextUpdate = performance.now() + 500
        }
      }
    } finally {
      await handle.close()
    }
    const sha256 = hash.digest('hex').toUpperCase()
    if (expectedHashes?.[i] && expectedHashes[i].toUpperCase() !== sha256)
      throw Error('SHA-256 mismatch for model file ' + (i + 1) + '. Benchmark cancelled.')
    files.push({ name: part.path, bytes: part.bytes, sha256 })
    before.push({ path, info })
  }
  async function verify() {
    for (const { path, info } of before) {
      signal.throwIfAborted()
      if (!same(info, await identity(path))) throw Error(changed)
    }
  }
  // Multi-file identity covers the concatenated shard bytes in numeric order.
  return { verify, files, sha256: combined?.digest('hex').toUpperCase() ?? files[0].sha256 }
}

function execute(root, { model, args }, signal, progress, launch) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const unavailable = 'Could not start llama-bench. Check the local build and its libraries.'
    let child
    try {
      child = launch(join(root, binary), ['-m', model, ...args], {
        cwd: root,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      return reject(Error(unavailable))
    }
    const chunks = []
    let size = 0,
      pending = '',
      failure
    function stop(message) {
      if (failure) return
      failure = Error(message)
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    const cancel = () => stop('Benchmark cancelled.')
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
    function accept(chunk) {
      if (failure) return false
      size += chunk.length
      if (size <= 4 * 1024 * 1024) return true
      stop('llama-bench exceeded the output limit.')
      return false
    }
    child.stdout.on('data', (chunk) => {
      if (accept(chunk)) chunks.push(chunk)
    })
    child.stderr.on('data', (chunk) => {
      if (!accept(chunk)) return
      const lines = (pending + chunk.toString('utf8')).split(/\r?\n/)
      pending = lines.pop().slice(-512)
      for (const line of lines) {
        const event = marker(line)
        if (event && !failure) {
          try {
            progress(event)
          } catch {
            stop('Cannot update benchmark progress.')
          }
        }
      }
    })
    child.once('error', () => stop(unavailable))
    for (const stream of [child.stdout, child.stderr])
      stream.once('error', () => stop('Cannot read llama-bench output.'))
    child.once('close', (code) => {
      signal.removeEventListener('abort', cancel)
      if (failure) return reject(failure)
      if (code !== 0)
        return reject(
          Error(
            'llama-bench failed (exit ' +
              code +
              '). Check compatible flags, model support and free memory.',
          ),
        )
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(Error('llama-bench returned invalid JSON.'))
      }
    })
  })
}

function checkRows(rows, { model, parameters: p }) {
  const invalid = 'llama-bench returned incomplete or inconsistent measurements.'
  if (!Array.isArray(rows) || rows.length !== 2 * p.depths.length) throw Error(invalid)
  for (const r of rows) {
    if (
      !r ||
      !p.depths.includes(r.n_depth) ||
      r.model_filename !== model ||
      typeof r.build_commit !== 'string' ||
      !r.build_commit ||
      !Number.isSafeInteger(r.build_number) ||
      r.build_commit !== rows[0].build_commit ||
      r.build_number !== rows[0].build_number ||
      r.n_gpu_layers !== p.layers ||
      (p.layers === 0 && r.devices !== 'none') ||
      (r.n_cpu_moe ?? 0) !== p.cpuExperts ||
      !integer(r.n_threads, 1, 1024) ||
      r.n_threads !== (p.threads || rows[0].n_threads) ||
      r.type_k !== p.cache ||
      r.type_v !== p.cache ||
      !Array.isArray(r.samples_ns) ||
      r.samples_ns.length !== p.repeats ||
      !Array.isArray(r.samples_ts) ||
      r.samples_ts.length !== p.repeats
    )
      throw Error(invalid)
    let sum = 0
    const rates = []
    for (const [i, ns] of r.samples_ns.entries()) {
      if (!Number.isSafeInteger(ns) || ns <= 0) throw Error(invalid)
      const ts = ((r.n_prompt + r.n_gen) * 1e9) / ns
      // The runtime serializes per-trial speeds with six significant digits.
      if (!Number.isFinite(r.samples_ts[i]) || Math.abs(r.samples_ts[i] - ts) > ts * 1e-5)
        throw Error(invalid)
      rates.push(ts)
      sum += ns
    }
    const mean = rates.reduce((total, rate) => total + rate, 0) / p.repeats
    const squared = rates.reduce((total, rate) => total + (rate - mean) ** 2, 0)
    const deviation = p.repeats === 1 ? 0 : Math.sqrt(squared / (p.repeats - 1))
    // Summary fields have six decimal places. The runtime subtracts squared
    // means, so nearly equal samples also have a floating-point noise floor.
    const tolerance = 1e-6 + 2 * Math.sqrt(Number.EPSILON) * mean
    if (
      !Number.isSafeInteger(r.avg_ns) ||
      Math.abs(r.avg_ns - sum / p.repeats) > 1 ||
      Math.abs(r.avg_ts - mean) > 1e-6 + mean * 1e-6 ||
      !Number.isFinite(r.stddev_ts) ||
      (p.repeats === 1 ? r.stddev_ts !== 0 : Math.abs(r.stddev_ts - deviation) > tolerance)
    )
      throw Error(invalid)
  }
}

export async function measure(
  input = {},
  { root = local, launch = spawn, probe = diagnostics, timeoutMs = 3600000 } = {},
) {
  const request = settings(input)
  const progress = input.onProgress ?? (() => {})
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout
  if (signal.aborted) throw Error('Benchmark cancelled.')
  if (!engineAvailable(root)) throw Error('Install a trusted executable llama-bench build in LocalAI.')
  try {
    root = await realpath(root)
    const { verify, files, sha256 } = await fingerprint(root, request, signal, progress)
    signal.throwIfAborted()
    const { os, ram, gpus } = await probe()
    signal.throwIfAborted()
    progress({ phase: 'loading', message: 'Loading model' })
    await verify()
    if (!engineAvailable(root)) throw Error('The llama-bench executable became unavailable.')
    const start = performance.now()
    const rows = await execute(root, request, signal, progress, launch)
    const elapsedMs = Math.round(performance.now() - start)
    await verify()
    signal.throwIfAborted()
    checkRows(rows, request)
    const { args, scenario, parameters } = request
    const meta = {
      schema: 1,
      profile: scenario,
      suite:
        parameters.depths.length === 1
          ? 'Quick'
          : parameters.depths.join(',') === '0,4096,8192,16384'
            ? 'Full'
            : 'Custom',
      os: os.name,
      freeKiB: Math.floor(ram.freeGiB * 1048576),
      totalKiB: Math.floor(ram.totalGiB * 1048576),
      gpu: gpus.map((g) => [g.name, g.usedMiB, g.totalMiB, g.driver].join(', ')),
      args,
      sha256,
      files,
      parameters,
      elapsedMs,
      build: { commit: rows[0].build_commit, number: rows[0].build_number },
    }
    return validate({ meta, rows })
  } catch (error) {
    if (timeout.aborted) throw Error('Benchmark timed out.')
    if (signal.aborted) throw Error('Benchmark cancelled.')
    if (error.code || error instanceof TypeError || error instanceof RangeError) throw Error(changed)
    throw error
  }
}
