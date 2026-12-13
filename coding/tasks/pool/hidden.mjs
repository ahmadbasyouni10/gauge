import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { createPool } from './pool.mjs'

test('queued cancellation is observable before the busy worker returns', async () => {
  const submit = createPool(1)
  const gate = Promise.withResolvers()
  const controller = new AbortController()
  const reason = new Error('left queue')
  const trace = []
  let rejection
  submit(() => gate.promise)
  submit(() => trace.push('cancelled'), { signal: controller.signal, priority: 4 }).catch((error) => {
    rejection = error
  })
  submit(() => trace.push('next'))
  controller.abort(reason)
  await Promise.resolve()
  assert.equal(rejection, reason)
  assert.deepEqual(trace, [])
  gate.resolve()
  await turn()
  assert.deepEqual(trace, ['next'])
})

test('a running job survives cancellation of queued siblings sharing its signal', async () => {
  const submit = createPool(1)
  const gate = Promise.withResolvers()
  const controller = new AbortController()
  const options = { signal: controller.signal }
  const trace = []
  const record = (value) => trace.push(value)
  submit(() => gate.promise, options).then(record, record)
  submit(() => 'bad1', options).then(record, record)
  submit(() => 'bad2', options).then(record, record)
  controller.abort('stop')
  await turn()
  assert.deepEqual(trace, ['stop', 'stop'])
  gate.resolve('done')
  await turn()
  assert.deepEqual(trace, ['stop', 'stop', 'done'])
})

test('negative, default and equal priorities are ordered stably', async () => {
  const submit = createPool(1)
  const gate = Promise.withResolvers()
  const trace = []
  submit(() => gate.promise)
  for (const [name, priority] of [
    ['a', -1],
    ['b', 2],
    ['c', 2],
    ['d', undefined],
    ['e', 10],
  ]) {
    submit(() => trace.push(name), { priority })
  }
  gate.resolve()
  await turn()
  assert.deepEqual(trace, ['e', 'b', 'c', 'd', 'a'])
})

test('releasing one of two slots admits exactly one blocked job', async () => {
  const submit = createPool(2)
  const gates = Array.from({ length: 4 }, () => Promise.withResolvers())
  const trace = []
  gates.forEach((gate, i) =>
    submit(() => {
      trace.push(i)
      return gate.promise
    }),
  )
  assert.deepEqual(trace, [0, 1])
  gates[1].resolve()
  await turn()
  assert.deepEqual(trace, [0, 1, 2])
  gates[0].resolve()
  await turn()
  assert.deepEqual(trace, [0, 1, 2, 3])
  gates[2].resolve()
  gates[3].resolve()
})

test('thrown and rejected errors retain identity and work keeps draining', async () => {
  const submit = createPool(1)
  const first = new Error('sync')
  const second = new Error('async')
  const results = []
  submit(() => {
    throw first
  }).catch((e) => {
    results[0] = e
  })
  submit(() => Promise.reject(second)).catch((e) => {
    results[1] = e
  })
  submit(() => 0).then((v) => {
    results[2] = v
  })
  await turn()
  assert.equal(results[0], first)
  assert.equal(results[1], second)
  assert.equal(results[2], 0)
})

test('an abort inside run happens after admission', async () => {
  const submit = createPool(1)
  const controller = new AbortController()
  const trace = []
  submit(
    () => {
      controller.abort('too late')
      return 'finished'
    },
    { signal: controller.signal },
  ).then(
    (v) => trace.push(v),
    (e) => trace.push(e),
  )
  await turn()
  assert.deepEqual(trace, ['finished'])
})
