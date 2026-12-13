import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import test from 'node:test'
import { createPool } from './pool.mjs'

test('a long-lived signal retains no queued jobs after they finish', async () => {
  const submit = createPool(1)
  const { signal } = new AbortController()
  const gate = Promise.withResolvers()
  const first = submit(() => gate.promise)
  const second = submit(() => 2, { signal })
  gate.resolve(1)
  assert.deepEqual(await Promise.all([first, second]), [1, 2])
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(getEventListeners(signal, 'abort').length, 0)
})

test('a caller can use the freed slot synchronously after awaiting a result', async () => {
  const submit = createPool(1)
  await submit(() => 1)
  let started = false
  const next = submit(() => {
    started = true
  })
  assert.equal(started, true)
  await next
})
