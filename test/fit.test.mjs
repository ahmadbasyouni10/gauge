import test from 'node:test'
import assert from 'node:assert/strict'
import { shortlist } from '../web/fit.mjs'

const model = 'Qwen3.5-9B-Q4_K_M.gguf'
const state = {
  cpu: { name: 'Example CPU' },
  gpu: { name: 'Example GPU', totalMiB: 12288, usedMiB: 1024, freeMiB: 10240 },
  ram: { freeGiB: 18, totalGiB: 32 },
  models: [model],
}

test('uses actual free counters, avoids pooling devices and only reserves once', () => {
  const result = shortlist({
    state: { ...state, gpus: [state.gpu, { totalMiB: 40000, usedMiB: 0 }] },
  })
  assert.equal(result.memory, 'discrete')
  assert.equal(result.gpuGiB, 10)
  assert.equal(result.usableGpuGiB, 9)
  assert.equal(result.usableRamGiB, 16)
  assert.equal(result.best.filename, model)
  assert.equal(result.best.placement, 'GPU')
  assert.equal(result.best.downloadGB, 0)
  assert.equal(result.best.measured, null)
  assert.equal(result.best.headroomGiB, 2.46)
  assert.equal(result.candidates.find((c) => c.name.includes('Coder')).placement, 'Hybrid')
})

test('manual counters, workload aliases, context and budgets affect the shortlist', () => {
  const options = {
    state: { ...state, gpu: { totalMiB: 8192, usedMiB: 0 } },
    downloadGB: 0,
    workload: 'coding',
  }
  const normal = shortlist(options)
  assert.deepEqual(normal, shortlist({ ...options, workload: 'code' }))
  assert.equal(normal.best.placement, 'GPU')
  const large = shortlist({ ...options, context: 32768 })
  assert.equal(large.best.placement, 'Hybrid')
  assert.ok(large.best.estimatedGiB > normal.best.estimatedGiB)
  assert.equal(shortlist({ ...options, context: 32768, hostReserveGiB: 18 }).best, null)
  assert.equal(shortlist({ ...options, context: 262145 }).best, null)
  assert.equal(shortlist({ ...options, reserveGiB: 8 }).best.placement, 'CPU')
  assert.equal(shortlist({ ...options, state: { ...state, models: [] } }).best, null)
})

test('counts unified memory once, falls back to CPU and distinguishes missing hardware', () => {
  assert.equal(shortlist({ state: { ram: state.ram } }).best.placement, 'CPU')
  const mac = { os: { platform: 'darwin', arch: 'arm64' }, ram: state.ram }
  assert.equal(shortlist({ state: mac }).best.placement, 'Unified')
  const constrained = { ...state, ram: { freeGiB: 5 } }
  const unified = shortlist({ state: constrained, memory: 'unified' })
  assert.equal(unified.usableGpuGiB, 0)
  assert.equal(unified.best, null)
  assert.ok(shortlist({ state: constrained, memory: 'cpu', hostReserveGiB: 0 }).best)
  for (const invalid of [
    null,
    { gpu: { totalMiB: 8000 } },
    { gpu: { usedMiB: 0, totalMiB: 8000, freeMiB: 8001 } },
    { ram: { freeGiB: 200, totalGiB: 32 } },
    { gpu: { freeMiB: -1 }, ram: { freeGiB: null } },
  ]) {
    const result = shortlist({ state: invalid })
    assert.equal(result.ready, false)
    assert.equal(result.best, null)
    assert.ok(result.candidates.every((r) => r.placement === 'Unknown' && !r.eligible))
  }
})

test('rejects nonsensical user settings rather than inventing recommendations', () => {
  for (const setting of [
    { memory: 'pooled' },
    { hostReserveGiB: -1 },
    { reserveGiB: Infinity },
    { context: 0 },
    { workload: 'other' },
    { downloadGB: -1 },
  ])
    assert.throws(() => shortlist({ state, ...setting }), RangeError)
})

test('retains unknown local names without assigning guessed sizes or quality', () => {
  const files = ['nested/other.gguf', 'nested/OTHER.gguf', null, 'notes.txt', 'dir/' + model]
  const result = shortlist({ state: { ...state, models: files } })
  assert.equal(result.best.filename, model)
  assert.deepEqual(result.unknown, ['OTHER.gguf'])
})

function run(id) {
  return {
    id,
    meta: { schema: 1, gpu: [], freeKiB: 1, args: [] },
    rows: [0, 8192].flatMap((depth) =>
      [0, 128].map((gen) => ({
        model_filename: 'folder/' + model,
        cpu_info: 'Example CPU   ',
        gpu_info: 'Example GPU',
        n_gpu_layers: 99,
        avg_ts: (gen ? 20 : 200) + Number(depth === 0),
        n_prompt: gen ? 0 : 512,
        n_gen: gen,
        n_depth: depth,
        stddev_ts: 0,
        samples_ts: [1],
      })),
    ),
  }
}

test('prefers the latest matching measured pair and labels fallback as depth zero', () => {
  const history = [run('latest'), run('older')]
  assert.deepEqual(shortlist({ state, history }).best.measured, {
    id: 'latest',
    depth: 8192,
    decode: 20,
    prefill: 200,
  })
  assert.deepEqual(shortlist({ state, history, context: 16384 }).best.measured, {
    id: 'latest',
    depth: 0,
    decode: 21,
    prefill: 201,
  })
  const mixed = run('mix')
  mixed.rows[1].model_filename = 'unrelated.gguf'
  const other = run('other')
  other.rows[0].gpu_info = 'Different GPU'
  const unsuitable = [
    run('Baseline'),
    { ...run('foreign'), imported: true },
    mixed,
    other,
    { id: 'bad' },
  ]
  assert.equal(shortlist({ state, history: unsuitable }).best.measured, null)
  assert.equal(shortlist({ state, history, memory: 'cpu' }).best.measured, null)
})
