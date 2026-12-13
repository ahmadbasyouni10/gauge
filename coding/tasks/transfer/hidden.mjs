import assert from 'node:assert/strict'
import test from 'node:test'
import { comparablePair, trialStatus } from './replay-data.mjs'

const on = Object.freeze({
  system: 'stable',
  cache: true,
  status: 'measured',
  seedTokens: 96,
  seedCache: 0,
  cacheTokens: 85,
  promptTokens: 29,
  decodeTokens: 2,
  prefillMs: 10,
  decodeMs: 25,
  wallMs: 39,
})
const off = Object.freeze({ ...on, cache: false, cacheTokens: 0, promptTokens: 114 })

test('changed prompt accepts 32 shared header tokens but rejects 33', () => {
  const changed = { ...on, system: 'changed' }
  assert.equal(trialStatus({ ...changed, cacheTokens: 32 }), 'measured')
  assert.equal(trialStatus({ ...changed, cacheTokens: 33 }), 'contaminated')
})

test('a short seed also bounds reuse of the header', () => {
  const changed = { ...on, system: 'changed', seedTokens: 9 }
  assert.equal(trialStatus({ ...changed, cacheTokens: 9 }), 'measured')
  assert.equal(trialStatus({ ...changed, cacheTokens: 10 }), 'contaminated')
})

test('stable reuse can exceed both 32 and the new prompt length', () => {
  assert.equal(trialStatus(on), 'measured')
  assert.equal(comparablePair(on, off), true)
  assert.equal(trialStatus({ ...on, cacheTokens: 97 }), 'contaminated')
})

test('legacy and malformed seed lengths are unverified before contamination checks', () => {
  for (const seedTokens of [undefined, null, 0, -1, 0.5, '96', Number.MAX_SAFE_INTEGER + 1]) {
    const row = { ...on, seedTokens }
    assert.equal(trialStatus(row), 'unverified')
    assert.equal(comparablePair(row, off), false)
  }
})

test('different seed lengths invalidate even equal replay input totals', () => {
  assert.equal(comparablePair(on, { ...off, seedTokens: 95 }), false)
})

test('an imported measured status cannot override a contaminated control or bad timing', () => {
  assert.equal(comparablePair(on, { ...off, seedCache: 1 }), false)
  assert.equal(comparablePair(on, { ...off, cacheTokens: 1 }), false)
  assert.equal(comparablePair({ ...on, prefillMs: -1 }, off), false)
})

test('a valid row must still be labeled measured and match the input total', () => {
  assert.equal(comparablePair(on, { ...off, status: 'unverified' }), false)
  assert.equal(comparablePair({ ...on, status: 'contaminated' }, off), false)
  assert.equal(comparablePair(on, { ...off, promptTokens: 113 }), false)
})

test('a changed prompt may produce a valid comparison with zero hits', () => {
  const control = { ...off, system: 'changed' }
  assert.equal(comparablePair({ ...control, cache: true }, control), true)
})
