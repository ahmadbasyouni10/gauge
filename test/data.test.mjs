import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { duration, retained, scoreTip, stages, validate } from '../web/data.mjs'
const load = () => JSON.parse(readFileSync(new URL('../Baseline.json', import.meta.url), 'utf8'))

test('retention is normalized to the same measurement at zero context', () => {
  const run = validate(load())
  assert.deepEqual(stages(run), [0, 4096, 8192, 16384])
  assert.equal(retained(run, 0), 100)
  assert.equal(retained(run, 16384).toFixed(1), '92.1')
  assert.equal(retained(run, 16384, 0).toFixed(1), '84.8')
  assert.match(scoreTip(run, 16384), /7.9% slower/)
})
test('rejects incomplete, duplicate and non-finite measurements', () => {
  const run = load()
  const last = run.rows.pop()
  assert.throws(() => validate(run))
  run.rows.push(last, last)
  assert.throws(() => validate(run))
  run.rows.pop()
  last.avg_ts = Infinity
  assert.throws(() => validate(run))
})
test('a quick check needs one pair', () => {
  const run = load()
  run.rows = run.rows.slice(0, 2)
  assert.deepEqual(stages(validate(run)), [0])
})
test('elapsed time uses measured nanoseconds before falling back to the reported rate', () => {
  const run = load()
  assert.equal(duration(run.rows[0]), '261 ms')
  assert.equal(duration(run.rows[1]), '2.34 s')
  assert.equal(duration(run.rows.at(-1)), '2.54 s')
  assert.equal(duration({ n_gen: 128, n_prompt: 0, avg_ts: 32 }), '4.00 s')
})
