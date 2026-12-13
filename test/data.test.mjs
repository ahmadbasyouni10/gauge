import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { retained, scoreTip, stages, validate } from '../web/data.mjs'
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
