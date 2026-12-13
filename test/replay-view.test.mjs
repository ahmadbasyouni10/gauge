import { test } from 'node:test'
import assert from 'node:assert/strict'
import { groupTrials, median } from '../web/replay.mjs'
import example from '../web/sample.mjs'

const fixture = () => ({ ...example, rows: structuredClone(example.rows.slice(0, 2)) })

test('reconstructs the two arms even if the warm one was measured first', () => {
  const report = fixture()
  report.rows.reverse()
  const [pair] = groupTrials(report)[0].valid
  assert.equal(pair.on.cache, true)
  assert.equal(pair.off.cache, false)
  assert.equal(pair.off.promptTokens, pair.on.cacheTokens + pair.on.promptTokens)
})
test('a forged pass flag or timing summary cannot hide an incorrect grade', () => {
  const report = fixture()
  report.rows[0].answer = '44'
  const [group] = groupTrials(report)
  assert.equal(group.valid.length, 0)
  assert.equal(group.pairs[0].correct, false)
})
test('excludes timing contamination, length mismatches and unverified data', () => {
  for (const change of [
    { seedCache: 1 },
    { promptTokens: null },
    { promptTokens: 9 },
    { wallMs: -1 },
    { status: 'unverified' },
  ]) {
    const report = fixture()
    Object.assign(report.rows[0], change)
    assert.equal(groupTrials(report)[0].valid.length, 0)
  }
})
test('rejects incomplete, duplicate and unsupported pairs', () => {
  const report = fixture()
  for (const rows of [
    [report.rows[0]],
    report.rows.concat(report.rows),
    [{ ...report.rows[0], tool: 'new' }],
  ]) {
    assert.throws(() => groupTrials({ ...report, rows }), /replay JSON/)
  }
})
test('uses numeric medians including negative savings and empty groups', () => {
  assert.equal(median([40, 100, -8]), 40)
  assert.equal(median([-30, 1, -5, 16]), -2)
  assert.equal(median([]), null)
})
test('completed Qwen4 sweep has three clean pairs in all eight conditions', () => {
  const groups = groupTrials(example)
  assert.equal(groups.length, 8)
  for (const group of groups) {
    assert.equal(group.valid.length, 3)
    for (const { on, off } of group.valid) {
      assert.equal(off.cacheTokens, 0)
      assert.equal(on.cacheTokens, group.system === 'stable' ? on.seedTokens : 0)
    }
  }
})
test('a legacy run without seed lengths cannot establish where reuse came from', () => {
  const data = fixture()
  for (const row of data.rows) delete row.seedTokens
  assert.equal(groupTrials(data)[0].valid.length, 0)
})
