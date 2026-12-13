import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { createPool } from './pool.mjs'

test('a free slot starts work immediately', () => {
  const submit = createPool(1)
  let started = false
  const result = submit(() => {
    started = true
  })
  assert.ok(result instanceof Promise)
  assert.equal(started, true)
})

test('urgent queued work goes first', async () => {
  const submit = createPool(1)
  const gate = Promise.withResolvers()
  const trace = []
  submit(() => gate.promise)
  submit(() => trace.push('later'))
  submit(() => trace.push('urgent'), { priority: 10 })
  assert.deepEqual(trace, [])
  gate.resolve()
  await turn()
  assert.deepEqual(trace, ['urgent', 'later'])
})

test('a pre-aborted job never starts', async () => {
  const submit = createPool(1)
  const trace = []
  const signal = AbortSignal.abort('gone')
  submit(() => trace.push('started'), { signal }).catch((reason) => trace.push(reason))
  await turn()
  assert.deepEqual(trace, ['gone'])
})
