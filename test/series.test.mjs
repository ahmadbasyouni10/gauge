import assert from 'node:assert/strict'
import { readdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { history } from '../server/history.mjs'
import { createSeries, seriesOptions } from '../server/series.mjs'

const hash = 'b'.repeat(64)
const one = { model: 'one.gguf', expectedBytes: 21, layers: 0, cpuExperts: 0 }
const two = {
  model: 'installed/two-00001-of-00002.gguf',
  expectedBytes: 42,
  layers: 99,
  cpuExperts: 12,
  expectedHashes: [hash, null],
}
const input = {
  scenario: 'Desktop',
  threads: 0,
  cache: 'f16',
  repeats: 1,
  depths: [0],
  trials: [one, two],
}
const inventory = [
  { path: one.model, complete: true, shards: 1, bytes: 21 },
  { path: two.model, complete: true, shards: 2, bytes: 42 },
]

function result({ model, scenario }) {
  return {
    meta: { schema: 1, profile: scenario, freeKiB: 123, args: [], gpu: [] },
    rows: [0, 128].map((n_gen) => ({
      model_filename: model,
      n_depth: 0,
      n_prompt: n_gen ? 0 : 512,
      n_gen,
      avg_ts: 123,
      stddev_ts: 0,
      samples_ts: [123],
    })),
  }
}

async function setup(t, overrides = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'gauge-series-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const options = {
    folder,
    inventory: async () => inventory,
    measure: result,
    ready: async () => {},
    trace: () => () => [],
    ...overrides,
  }
  return { folder, series: createSeries(options) }
}

test('only supported settings reach the engine, with isolated copies of mutable arrays', () => {
  const raw = structuredClone(input)
  Object.assign(raw, { binary: '/other', args: ['--ignored'], env: {}, signal: 'ignore' })
  Object.assign(raw.trials[1], { extraFlags: ['--ignored'], cache: 'override', onProgress: 'bad' })
  const options = seriesOptions(raw)
  raw.depths.push(2048)
  raw.trials[1].expectedHashes[0] = null
  assert.deepEqual(options, { ...input, trials: [{ ...one, expectedHashes: undefined }, two] })
})

test('series validates trial count, depths, resource limits, local paths and digests', () => {
  const largest = {
    scenario: 'Busy',
    threads: 1024,
    cache: 'q8_0',
    repeats: 10,
    depths: [0, 1, 2, 3, 4, 131072],
    trials: Array(5).fill({
      ...two,
      layers: 999,
      cpuExperts: 999,
      expectedHashes: Array(32).fill(hash),
    }),
  }
  assert.doesNotThrow(() => seriesOptions(largest))
  for (const invalid of [
    { trials: [] },
    { trials: Array(6).fill(one) },
    { trials: [null] },
    { repeats: 0 },
    { repeats: 11 },
    { repeats: '1' },
    { threads: -1 },
    { threads: 1025 },
    { scenario: 'custom' },
    { cache: 'q8' },
    ...[[], [1], [0, 1, 1], [0, 2, 1], [0, 1.5], [0, 131073], [0, 1, 2, 3, 4, 5, 6]].map((depths) => ({
      depths,
    })),
  ]) {
    assert.throws(() => seriesOptions({ ...input, ...invalid }))
  }
  for (const bad of [
    ...['/a.gguf', '../a.gguf', 'a//b.gguf', 'C:\\a.gguf', 'a,b.gguf', 'a.bin', '.a.gguf'].map(
      (model) => ({ model }),
    ),
    { expectedBytes: 0 },
    { expectedBytes: 1.5 },
    { expectedHashes: [] },
    { expectedHashes: [hash, 'short'] },
    { expectedHashes: Array(33).fill(null) },
    { layers: 1000 },
    { layers: 0, cpuExperts: 1 },
    { cpuExperts: -1 },
  ]) {
    assert.throws(() => seriesOptions({ ...input, trials: [one, { ...two, ...bad }] }))
  }
})

test('trials run serially, own progress and persist paired results with trace samples', async (t) => {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const events = []
  const { folder, series } = await setup(t, {
    ready() {
      events.push('ready')
    },
    trace(progress) {
      const index = progress.index
      events.push('start ' + index)
      return () => {
        events.push('stop ' + index)
        return [{ ms: 1, phase: progress.phase, usedMiB: 100 * index }]
      }
    },
    async measure(options) {
      const { model, onProgress, signal } = options
      assert.ok(signal instanceof AbortSignal)
      assert.equal(options.args, undefined)
      assert.equal(options.binary, undefined)
      onProgress({ phase: 'prefill', message: 'Reading' })
      if (model === one.model) {
        entered.resolve()
        await release.promise
      } else {
        assert.equal((await history(folder)).length, 1)
        assert.deepEqual(options.expectedHashes, two.expectedHashes)
      }
      onProgress({ phase: 'decode' })
      return result(options)
    },
  })
  const task = series.start({ ...input, args: ['--ignored'], binary: '/other' })
  assert.equal(task.state, 'running')
  assert.equal(series.progress().count, 2)
  await Promise.race([entered.promise, series.settled()])
  assert.equal(series.progress()?.phase, 'prefill')
  assert.equal(series.progress().index, 1)
  assert.throws(() => series.start(input), /running/)
  assert.deepEqual(events, ['ready', 'start 1'])
  release.resolve()
  await series.settled()
  assert.equal(task.state, 'done', task.message)
  assert.deepEqual(events, ['ready', 'start 1', 'stop 1', 'ready', 'start 2', 'stop 2'])
  assert.equal(series.progress(), undefined)
  assert.equal(series.cancel(), false)
  assert.equal(task.saved.length, 2)
  const runs = await history(folder)
  assert.equal(runs.length, 2)
  for (const [i, id] of task.saved.entries()) {
    const run = runs.find((item) => item.id === id)
    assert.deepEqual(run.meta.series, { id: task.id, index: i + 1, count: 2 })
    assert.equal(run.rows[0].model_filename, input.trials[i].model)
    assert.equal(run.meta.telemetry[0].phase, 'decode')
    assert.equal(run.meta.telemetry[0].usedMiB, 100 * (i + 1))
    assert.deepEqual((await readdir(join(folder, id))).sort(), ['result.json', 'telemetry.json'])
  }
})

test('a missing or changed later model blocks the first run before runtime or trace setup', async (t) => {
  const ready = t.mock.fn()
  const measure = t.mock.fn(result)
  const trace = t.mock.fn(() => () => [])
  for (const change of [
    { path: 'other.gguf' },
    { complete: false },
    { bytes: 41 },
    { shards: 0 },
    { shards: 1 },
    { shards: 33 },
  ]) {
    const { series, folder } = await setup(t, {
      ready,
      measure,
      trace,
      inventory: async () => [inventory[0], { ...inventory[1], ...change }],
    })
    const task = series.start(input)
    await series.settled()
    assert.equal(task.state, 'failed')
    assert.match(task.message, /inventory/i)
    assert.deepEqual(await readdir(folder), [])
  }
  for (const fn of [ready, trace, measure]) assert.equal(fn.mock.callCount(), 0)
})

test('a failed or invalid second result stops the queue and preserves the first', async (t) => {
  function stopped() {
    throw Error('engine stopped')
  }
  for (const fail of [stopped, () => ({ rows: [] })]) {
    const stop = t.mock.fn(() => [])
    const measure = t.mock.fn((options) => (options.model === two.model ? fail() : result(options)))
    const { folder, series } = await setup(t, { measure, trace: () => stop })
    const task = series.start({ ...input, trials: [one, two, one] })
    await series.settled()
    assert.equal(task.state, 'failed')
    assert.equal(stop.mock.callCount(), 2)
    assert.equal(measure.mock.callCount(), 2)
    assert.equal(task.saved.length, 1)
    assert.deepEqual(
      (await history(folder)).map((run) => run.id),
      task.saved,
    )
  }
})

test('cancellation signals the current run, drops late results and releases ownership', async (t) => {
  const entered = Promise.withResolvers()
  const stop = t.mock.fn(() => [])
  const measure = t.mock.fn(async (options) => {
    if (options.model === two.model) {
      entered.resolve(options.signal)
      await new Promise((resolve) => options.signal.addEventListener('abort', resolve, { once: true }))
      options.onProgress({ message: 'late progress' })
    }
    return result(options)
  })
  const { folder, series } = await setup(t, { measure, trace: () => stop })
  const task = series.start({ ...input, trials: [one, two, one] })
  const signal = await Promise.race([entered.promise, series.settled()])
  assert.equal(series.progress()?.index, 2)
  assert.equal(series.cancel(), true)
  assert.equal(signal.aborted, true)
  assert.equal(series.cancel(), false)
  await series.settled()
  assert.equal(task.state, 'cancelled')
  assert.equal(stop.mock.callCount(), 2)
  assert.equal(measure.mock.callCount(), 2)
  assert.equal(task.saved.length, 1)
  assert.deepEqual(
    (await history(folder)).map((run) => run.id),
    task.saved,
  )
  const retry = series.start({ ...input, trials: [one] })
  await series.settled()
  assert.equal(retry.state, 'done')
  assert.notEqual(task.id, retry.id)
})

test('cancellation before preflight completes never starts inference', async (t) => {
  const measure = t.mock.fn(result)
  const { folder, series } = await setup(t, { measure })
  const task = series.start(input)
  assert.equal(series.cancel(), true)
  await series.settled()
  assert.equal(task.state, 'cancelled')
  assert.equal(measure.mock.callCount(), 0)
  assert.deepEqual(await history(folder), [])
})

test('failed persistence does not publish a run or disclose the local path', async (t) => {
  const { folder, series } = await setup(t)
  await rm(folder, { recursive: true })
  await writeFile(folder, 'occupied')
  const task = series.start(input)
  await series.settled()
  assert.equal(task.state, 'failed')
  assert.ok(!task.message.includes(folder))
  assert.deepEqual(task.saved, [])
  assert.deepEqual(await history(folder), [])
})

test('cancelling during serialization discards only the pending trial', async (t) => {
  const { folder, series } = await setup(t, {
    measure(options) {
      const run = result(options)
      if (options.model === two.model) {
        run.toJSON = () => {
          series.cancel()
          return { meta: run.meta, rows: run.rows }
        }
      }
      return run
    },
  })
  const task = series.start(input)
  await series.settled()
  assert.equal(task.state, 'cancelled')
  assert.equal(task.saved.length, 1)
  assert.deepEqual(await readdir(folder), task.saved)
  assert.equal((await history(folder))[0].rows[0].model_filename, one.model)
})

test('a persistence error removes the owned pending file and leaves unrelated files alone', async (t) => {
  const { folder, series } = await setup(t, {
    measure(options) {
      const run = result(options)
      run.toJSON = () => {
        const [trial] = readdirSync(folder)
        writeFileSync(join(folder, trial, 'notes.txt'), 'keep', { flag: 'wx' })
        throw Error('Cannot serialize result')
      }
      return run
    },
  })
  const task = series.start(input)
  await series.settled()
  assert.equal(task.state, 'failed')
  assert.deepEqual(task.saved, [])
  const [trial] = await readdir(folder)
  assert.deepEqual(await readdir(join(folder, trial)), ['notes.txt'])
  assert.deepEqual(await history(folder), [])
})

test('cancellation after publication keeps the final success or stops before the next trial', async (t) => {
  for (const trials of [[one], [one, two]]) {
    const measure = t.mock.fn(result)
    const { folder, series } = await setup(t, {
      measure,
      trace: () => () => [
        {
          toJSON() {
            series.cancel()
            return { ms: 1, phase: 'decode', usedMiB: 42 }
          },
        },
      ],
    })
    const task = series.start({ ...input, trials })
    await series.settled()
    assert.equal(task.state, trials.length === 1 ? 'done' : 'cancelled')
    assert.equal(measure.mock.callCount(), 1)
    assert.equal(task.saved.length, 1)
    const [saved] = await history(folder)
    assert.equal(saved.id, task.saved[0])
    assert.equal(saved.meta.telemetry[0].usedMiB, 42)
  }
})
