import assert from 'node:assert/strict'
import test from 'node:test'
import { comparablePair, trialStatus } from './replay-data.mjs'

const on = {
  system: 'stable',
  cache: true,
  status: 'measured',
  seedTokens: 4150,
  seedCache: 0,
  cacheTokens: 4150,
  promptTokens: 61,
  decodeTokens: 3,
  prefillMs: 723,
  decodeMs: 110,
  wallMs: 840,
}
const off = { ...on, cache: false, cacheTokens: 0, promptTokens: 4211 }

test('a stable prompt can reuse the entire seed', () => {
  assert.equal(trialStatus(on), 'measured')
  assert.equal(comparablePair(on, off), true)
})

test('the original overlong hit cannot come from this seed', () => {
  assert.equal(trialStatus({ ...on, cacheTokens: 5232, promptTokens: 4 }), 'contaminated')
})

test('a changed first word invalidates an imported hit, even with matching totals', () => {
  assert.equal(comparablePair({ ...on, system: 'changed' }, { ...off, system: 'changed' }), false)
})
