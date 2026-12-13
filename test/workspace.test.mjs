import test from 'node:test'
import assert from 'node:assert/strict'
import { trace } from '../web/monitor.mjs'
import { usableTrace } from '../web/playback.mjs'
import { progressLabel } from '../web/workspace.mjs'
import reference from '../web/reference.mjs'
import { readFileSync } from 'node:fs'

test('live plots keep missing readings and time gaps separate', () => {
  const pairs = [
    [0, 0],
    [4000, 30],
    [5000, null],
    [6000, 90],
    [30000, 1],
    [36000, 0],
  ]
  const data = pairs.map(([t, v]) => ({ t, v }))
  const svg = trace(data, 100, 36000)
  assert.equal(svg.match(/<circle/g)?.length, 3)
  assert.doesNotMatch(svg, /NaN|Infinity/)
  assert.equal(trace(data, 100, 120000), '')
})
test('malformed telemetry never replaces missing sensors with zero', () => {
  const data = [
    { phase: 'loading', ms: 0, usedMiB: null },
    { phase: 'decode', ms: 1250, usedMiB: 300 },
  ]
  assert.deepEqual(usableTrace(data), data)
  for (const patch of [
    { phase: 'other' },
    { ms: 0 },
    { powerW: Infinity },
    { temperatureC: '34' },
    { utilizationPct: 105 },
  ]) {
    assert.deepEqual(usableTrace([data[0], { ...data[1], ...patch }]), [])
  }
})
test('phase labels reflect observed trials only', () => {
  assert.equal(
    progressLabel({ phase: 'decode', step: 2, total: 4, repeat: 1, repeats: 3 }),
    'Generating tokens · test 2 of 4 · trial 1 of 3',
  )
  assert.equal(progressLabel({ phase: 'warmup' }), 'Warmup')
  assert.equal(progressLabel(null), 'Checking the runtime')
})
test('guide uses recorded values independently of user history', () => {
  const { rows } = JSON.parse(readFileSync(new URL('../Baseline.json', import.meta.url)))
  for (const [i, row] of reference.rows.entries())
    for (const [key, value] of Object.entries(row)) assert.deepEqual(value, rows[i][key])
})
