import assert from 'node:assert/strict'
import { test } from 'node:test'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as flush } from 'node:timers/promises'
import { marker, recordTrace, loadTrace, saveTrace } from '../server/trace.mjs'
import { history } from '../server/history.mjs'

test('llama-bench marker positions are reported only when explicitly emitted', () => {
  const read = (s) => marker('llama-bench: benchmark 3/8: ' + s)
  assert.deepEqual(read('prompt run 2/3\r'), {
    phase: 'prefill',
    message: 'Reading input',
    step: 3,
    total: 8,
    repeat: 2,
    repeats: 3,
  })
  assert.equal(read('starting').phase, 'loading')
  assert.equal(read('warmup generation run').phase, 'warmup')
  assert.equal(read('warmup prompt run').repeat, 0)
  assert.equal(read('depth run 1/3 (cached)').phase, 'depth')
  assert.equal(read('generation run 3/3').phase, 'decode')
  assert.equal(read('generation run 3/2'), null)
  assert.equal(marker('llama-bench: benchmark 9/8: starting'), null)
  assert.equal(marker('ggml_cuda_init: found 1 CUDA devices'), null)
  assert.equal(read('missing detail'), null)
})

test('recording tolerates missing counters and does not retain unrelated hardware details', async () => {
  const job = { phase: 'warmup' }
  const stop = recordTrace(job, async () => ({
    gpu: { name: 'test', usedMiB: 0, utilizationPct: 101, powerW: 88.6, temperatureC: 62 },
    ram: { freeGiB: 2 },
  }))
  job.phase = 'decode'
  await flush()
  const rows = stop()
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0], {
    ms: rows[0].ms,
    phase: 'warmup',
    usedMiB: 0,
    utilizationPct: null,
    temperatureC: 62,
    powerW: 88.6,
    graphicsMHz: null,
    freeGiB: 2,
  })
  assert.equal(stop(), rows)
  const failed = recordTrace(job, async () => {
    throw Error('driver unavailable')
  })
  await flush()
  assert.deepEqual(failed(), [])
})

test('a stopped recording never adds late samples', async () => {
  const deferred = Promise.withResolvers()
  const stop = recordTrace({ phase: 'loading' }, () => deferred.promise)
  const rows = stop()
  deferred.resolve({ gpu: { usedMiB: 22 } })
  await flush()
  assert.deepEqual(rows, [])
})

test('the optional sidecar adds telemetry to history without rewriting results', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gauge-telemetry-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const folder = join(root, 'sample')
  await mkdir(folder)
  const path = join(folder, 'result.json')
  const sidecar = join(folder, 'telemetry.json')
  await copyFile(new URL('../Baseline.json', import.meta.url), path)
  const original = await readFile(path, 'utf8')
  assert.equal((await history(root))[0].meta.telemetry, undefined)
  const point = {
    ms: 0,
    phase: 'decode',
    usedMiB: 512,
    utilizationPct: 92,
    temperatureC: 62,
    powerW: 86,
    graphicsMHz: 1420,
    freeGiB: 12,
  }
  await saveTrace(folder, [point])
  assert.deepEqual((await history(root))[0].meta.telemetry, [point])
  assert.equal(await readFile(path, 'utf8'), original)
  for (const value of [
    '{',
    JSON.stringify([point, point]),
    JSON.stringify([{ ...point, phase: 'bad' }]),
    'x'.repeat(513000),
  ]) {
    await writeFile(sidecar, value)
    assert.equal(await loadTrace(folder), undefined)
    assert.equal((await history(root))[0].meta.telemetry, undefined)
  }
})
