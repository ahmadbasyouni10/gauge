import assert from 'node:assert/strict'
import { test } from 'node:test'
import original from '../../web/coding-sample.mjs'
import { summarize, validateTrials, workload } from '../../web/coding-data.mjs'
import later from '../../docs/research/paired-summary.json' with { type: 'json' }
import { repairStudy } from '../dist/repair-study.js'

test('the offline study contains only the two dated grades and original writing totals', () => {
  const pairs = summarize(validateTrials(original))
  const days = new Set(original.attempts.map(a => a.started.slice(0, 10)))
  assert.deepEqual([...days], ['2026-12-13'])
  assert.deepEqual([original.models.length, later.models.length], [2, 3])
  assert.equal(original.rounds, 2)
  assert.equal(later.policy.rounds, 2)
  assert.equal(original.tasks.length, 5)
  assert.deepEqual(later.tasks, original.tasks.map(({ id, tests, fingerprint }) => ({
    id, public: tests.public.length, heldOut: tests.hidden.length, sha256: fingerprint,
  })))
  assert.deepEqual(later.attemptFields, ['submission', 'publicPassed', 'heldOutPassed', 'wallMs'])

  const rows = []
  for (const client of original.clients) {
    assert.equal(later.clients[client.id], client.version)
    for (const model of original.models) {
      const pair = pairs.find(p => p.model === model && p.client === client)
      assert.equal(pair.attempts.length, 10)
      const { timed } = workload(pair)
      assert.ok(timed, 'Every original call needs measured timing')
      const { writingMs } = repairStudy.rows[rows.length]
      assert.ok(Number.isFinite(writingMs) && Math.abs(timed.write - writingMs) < 1e-9)

      const file = later.models.find(m => m.title === model.title.replaceAll('-', ' '))
      assert.deepEqual(file.sha256, model.sha256)
      assert.equal(file.quant, model.variant.split(' ')[0])
      const repeat = later.results.find(r => r.client === client.id && r.model === file.id)
      const grades = later.tasks.flatMap(task => {
        const attempts = repeat.attempts[task.id]
        assert.equal(attempts.length, 2)
        return attempts.map(([state, visible, held]) =>
          state === 'changed' && visible === task.public && held === task.heldOut)
      })
      rows.push({
        client: client.title, model: file.title, quant: file.quant,
        tokens: pair.output, writingMs, solved: pair.solved, attempts: pair.attempts.length,
        followupSolved: grades.filter(Boolean).length, followupAttempts: grades.length,
      })
    }
  }
  assert.equal(rows.length, 4)
  assert.deepEqual(repairStudy, { firstDate: [...days][0], secondDate: later.dateUtc, rows })
  assert.ok([repairStudy, repairStudy.rows, ...repairStudy.rows].every(Object.isFrozen))
})

test('the calendar result changed in the second study', () => {
  const pair = later.results.find(r => r.model==='q35-9' && r.client==='opencode')
  assert.deepEqual(pair.attempts.intervals.map(a => a.slice(0,3)), [
    ['changed',3,5], ['changed',3,5],
  ])
})

test('only the frozen-input check caught the in-place sort in both OpenCode rounds', () => {
  const task = original.tasks.find(t => t.id === 'intervals')
  assert.equal(task.tests.hidden[3], 'frozen input works even when unsorted')
  for (const model of ['gauge-9b', 'gauge-q4']) {
    const small = model === 'gauge-9b'
    const attempts = original.attempts.filter(a =>
      a.taskId === task.id && a.client === 'opencode' && a.model === model)
    assert.deepEqual(attempts.map(a => a.round), [1, 2])
    for (const attempt of attempts) {
      assert.equal(attempt.status, 'complete')
      assert.ok(attempt.edits['ranges.mjs'].includes(small ? 'ranges.sort(' : '[...ranges].sort('))
      assert.deepEqual(attempt.public, [true, true, true])
      assert.deepEqual(attempt.hidden, [true, true, true, !small, true])
    }
  }
})
