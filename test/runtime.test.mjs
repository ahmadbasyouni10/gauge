import assert from 'node:assert/strict'
import test from 'node:test'
import { cancelBench, getProgress, runBench } from '../server/runtime.mjs'

const options = { scenario: 'Desktop', suite: 'Quick', model: '../model.gguf' }

test('only local installed model names can be selected', async () => {
  await assert.rejects(runBench(options), /installed GGUF/)
  assert.equal(getProgress().running, false)
})

test('rejects unsupported job settings before invoking the runner', async () => {
  await assert.rejects(runBench({ ...options, layers: '1' }), /layer/)
  await assert.rejects(runBench({ ...options, layers: -1 }), /layer/)
  await assert.rejects(runBench({ ...options, layers: 1.5 }), /layer/)
  await assert.rejects(runBench({ ...options, scenario: 'Test' }), /scenario/)
  await assert.rejects(runBench({ ...options, suite: 'test' }), /suite/)
})

test('two simultaneous jobs cannot race and cancellation releases the lock', async () => {
  const pending = runBench(options)
  assert.equal(getProgress().running, true)
  await assert.rejects(runBench(options), /in progress/)
  assert.equal(await cancelBench(), true)
  await assert.rejects(pending, /cancelled/)
  assert.equal(await cancelBench(), false)
  assert.equal(getProgress().running, false)
})
