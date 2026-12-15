import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { validate } from '../web/data.mjs'
import { engineAvailable, measure } from '../server/engine.mjs'

const binary = process.platform === 'win32' ? 'llama-bench.exe' : 'llama-bench'
const recorded = JSON.parse(await readFile(new URL('../Baseline.json', import.meta.url), 'utf8')).rows
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const name = 'tiny model Q4_0.gguf'
const probe = async () => ({
  os: { name: 'Test system' },
  ram: { freeGiB: 12, totalGiB: 16 },
  gpus: [{ name: 'Test GPU', usedMiB: 1, totalMiB: 2, driver: '123' }],
})

function gguf(index = 0, count = 1) {
  const u = (n, len = 4) => {
    const b = Buffer.alloc(len)
    b.writeUInt32LE(n)
    return b
  }
  const text = (s) => [u(Buffer.byteLength(s), 8), Buffer.from(s)]
  const field = (s, n) => [...text(s), u(4), u(n)]
  return Buffer.concat([
    Buffer.from('GGUF'),
    u(3),
    u(1, 8),
    u(4, 8),
    ...text('general.architecture'),
    u(8),
    ...text('llama'),
    ...field('split.no', index),
    ...field('split.count', count),
    ...field('split.tensors.count', count),
    Buffer.alloc(64),
  ])
}

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'gauge engine '))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const root = join(folder, 'LocalAI')
  await mkdir(root)
  await writeFile(join(root, binary), 'placeholder', { mode: 0o755 })
  await writeFile(join(root, name), gguf())
  return { root, probe, launch: () => assert.fail('unexpected process launch') }
}

function fake(script, observe = () => {}) {
  return (file, args, opts) => {
    assert.equal(file, join(opts.cwd, binary))
    assert.equal(opts.shell, false)
    assert.equal(args[0], '-m')
    const child = spawn(process.execPath, ['-e', script, '--', ...args], opts)
    observe(child, args)
    return child
  }
}
const output = (rows) => 'process.stdout.write(JSON.stringify(' + JSON.stringify(rows) + '))'

test('replays original sample times through a direct child and rejects model path injection', async (t) => {
  const options = await fixture(t)
  assert.equal(engineAvailable(options.root), true)
  const rows = recorded.map((row) => ({ ...row, model_filename: name }))
  const events = []
  let flags
  options.launch = fake(
    "process.stderr.write('llama-bench: benchmark 1/8: prompt run 1/3\\n');" + output(rows),
    (_, args) => {
      flags = args
    },
  )
  const run = await measure(
    {
      model: name,
      scenario: 'Quiet',
      depths: [0, 4096, 8192, 16384],
      onProgress: (e) => events.push(e),
      expectedBytes: gguf().length,
      expectedHashes: [sha(gguf())],
      args: ['-hf', 'discarded'],
      root: 'discarded',
    },
    options,
  )
  assert.deepEqual(validate(run).rows, rows)
  assert.equal(run.meta.suite, 'Full')
  assert.equal(run.meta.profile, 'Quiet')
  assert.equal(run.meta.sha256, sha(gguf()).toUpperCase())
  assert.equal(run.meta.build.commit, rows[0].build_commit)
  assert.ok(run.meta.elapsedMs >= 0)
  assert.deepEqual(run.meta.gpu, ['Test GPU, 1, 2, 123'])
  assert.deepEqual(flags, ['-m', name, ...run.meta.args])
  assert.ok(!flags.includes('-hf'))
  assert.ok(events.some((e) => e.phase === 'prefill' && e.step === 1 && e.repeat === 1))
  assert.ok(!JSON.stringify(run).includes('gauge engine'))
})

test('complete GGUF sets use the first shard, hash every part and forward MoE, cache and thread settings', async (t) => {
  const opt = await fixture(t)
  await mkdir(join(opt.root, 'nested'))
  const names = ['tiny-00001-of-00002.gguf', 'tiny-00002-of-00002.gguf']
  const parts = [gguf(0, 2), gguf(1, 2)]
  const model = 'nested/' + names[0]
  await writeFile(join(opt.root, model), parts[0])
  await assert.rejects(measure({ model }, opt), /inventory/)
  await writeFile(join(opt.root, 'nested', names[1]), parts[1])
  await assert.rejects(measure({ model: 'nested/' + names[1] }, opt), /inventory/)
  await assert.rejects(measure({ model, expectedHashes: [null] }, opt), /count/)
  await assert.rejects(
    measure({ model, expectedHashes: [null, sha(parts[0])] }, opt),
    /SHA-256 mismatch/,
  )
  const rows = recorded
    .filter((r) => !r.n_depth)
    .map((r) => ({
      ...r,
      model_filename: model,
      type_k: 'q8_0',
      type_v: 'q8_0',
      n_cpu_moe: 10,
      n_threads: 6,
    }))
  opt.launch = fake(output(rows))
  const { meta } = await measure(
    { model, cache: 'q8_0', cpuExperts: 10, threads: 6, expectedHashes: parts.map(sha) },
    opt,
  )
  assert.equal(meta.sha256, sha(Buffer.concat(parts)).toUpperCase())
  assert.deepEqual(
    meta.files.map((f) => f.sha256),
    parts.map((p) => sha(p).toUpperCase()),
  )
  assert.deepEqual(
    meta.files.map((f) => f.name),
    names,
  )
  for (const [flag, value] of [
    ['--n-cpu-moe', '10'],
    ['-t', '6'],
    ['-ctk', 'q8_0'],
    ['-ctv', 'q8_0'],
  ])
    assert.equal(meta.args[meta.args.indexOf(flag) + 1], value)
})

test('CPU mode disables device selection and validates trial count and rates', async (t) => {
  const opt = await fixture(t)
  const rows = recorded
    .filter((r) => !r.n_depth)
    .map((r) => ({ ...r, model_filename: name, n_gpu_layers: 0, devices: 'none' }))
  const input = { model: name, layers: 0 }
  opt.launch = fake(output(rows))
  const { meta } = await measure(input, opt)
  assert.equal(meta.args[meta.args.indexOf('--device') + 1], 'none')
  for (const edit of [
    { samples_ns: [] },
    { avg_ts: 999999 },
    { stddev_ts: rows[0].stddev_ts * Math.sqrt(2 / 3) },
    { n_depth: 4096 },
    { n_gpu_layers: 20 },
    { devices: 'auto' },
    { samples_ts: [0, 1, 2] },
  ]) {
    opt.launch = fake(output([{ ...rows[0], ...edit }, rows[1]]))
    await assert.rejects(measure(input, opt), /inconsistent/)
  }
})

test('a single trial must report zero deviation, even when the serialized rate is rounded', async (t) => {
  const opt = await fixture(t)
  const rows = recorded
    .filter((r) => r.n_depth === 0)
    .map((r) => ({
      ...r,
      model_filename: name,
      samples_ns: [r.samples_ns[0]],
      samples_ts: [r.samples_ts[0]],
      avg_ns: r.samples_ns[0],
      avg_ts: Number((((r.n_prompt + r.n_gen) * 1e9) / r.samples_ns[0]).toFixed(6)),
      stddev_ts: 0,
      stddev_ns: 0,
    }))
  opt.launch = fake(output(rows))
  const input = { model: name, repeats: 1 }
  const run = await measure(input, opt)
  assert.deepEqual(run.rows, rows)
  opt.launch = fake(output([rows[0], { ...rows[1], stddev_ts: 0.000001 }]))
  await assert.rejects(measure(input, opt), /inconsistent/)
})

test('unsafe settings, invalid GGUF, changed files and symlinked parents never launch', async (t) => {
  const options = await fixture(t)
  let launches = 0
  options.launch = () => {
    launches++
  }
  const { root } = options
  await writeFile(join(root, 'invalid.gguf'), 'bad')
  const outside = join(root, '..', 'other')
  await mkdir(outside)
  await writeFile(join(outside, 'other.gguf'), gguf())
  await symlink(outside, join(root, 'linked'), 'junction')
  for (const input of [
    { depths: [1] },
    { depths: [0, -1] },
    { depths: [0, 0] },
    { depths: [0, '1024'] },
    { repeats: 0 },
    { repeats: 1.2 },
    { layers: 1000 },
    { cpuExperts: '10' },
    { threads: -1 },
    { scenario: 'invalid' },
    { cache: 'q4' },
    { model: 'a,b.gguf' },
    { model: '../other/other.gguf' },
    { model: 'linked/other.gguf' },
    { model: 'invalid.gguf' },
    { expectedBytes: 1 },
    { expectedHashes: ['wrong'] },
    { expectedHashes: ['a'.repeat(64)] },
  ])
    await assert.rejects(
      measure({ model: name, ...input }, options),
      (e) => !e.message.includes('unexpected process') && !e.message.includes('gauge engine'),
    )
  options.probe = async () => {
    await writeFile(join(root, name), 'changed')
    return probe()
  }
  await assert.rejects(measure({ model: name }, options), /changed/)
  assert.equal(launches, 0)
  await rm(join(root, binary))
  assert.equal(engineAvailable(root), false)
})

test('multi-chunk hashing is cancellable and no untrusted exception paths escape', async (t) => {
  const opt = await fixture(t)
  const bytes = Buffer.concat([gguf(), Buffer.alloc(5 * 1024 * 1024, 1)])
  await writeFile(join(opt.root, name), bytes)
  let launches = 0
  opt.launch = () => {
    launches++
    throw Error(opt.root)
  }
  const stop = new AbortController()
  const input = { model: name, signal: stop.signal, onProgress: () => stop.abort(Error(opt.root)) }
  await assert.rejects(measure(input, opt), /cancelled/)
  await assert.rejects(measure(input, opt), /cancelled/)
  assert.equal(launches, 0)
  await assert.rejects(
    measure({ model: name, expectedHashes: [sha(bytes)] }, opt),
    (e) => e.message.includes('Could not start') && !e.message.includes(opt.root),
  )
  assert.equal(launches, 1)
})

test('abort, timeout, noisy output, invalid JSON and exit failures clean up without leaking stderr', async (t) => {
  const opt = await fixture(t)
  for (const [script, pattern, interrupt] of [
    ['process.stderr.write(process.cwd());process.exitCode=5', /exit 5/],
    ['process.stdout.write(process.cwd())', /invalid JSON/],
    ["process.stderr.write('a'.repeat(5*1024*1024))", /output limit/],
    ['setInterval(()=>{},1000)', /cancelled/, 'abort'],
    ['setInterval(()=>{},1000)', /timed out/, 'timeout'],
  ]) {
    let closed = false
    const controller = new AbortController()
    const timeout = new AbortController()
    if (interrupt === 'timeout') t.mock.method(AbortSignal, 'timeout', () => timeout.signal)
    opt.launch = fake(script, (child) => {
      child.once('close', () => (closed = true))
      if (interrupt === 'abort') controller.abort()
      if (interrupt === 'timeout') child.once('spawn', () => timeout.abort())
    })
    await assert.rejects(
      measure({ model: name, signal: controller.signal }, opt),
      (e) => pattern.test(e.message) && !e.message.includes('gauge engine'),
    )
    assert.ok(closed)
  }
})
