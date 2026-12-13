import assert from 'node:assert/strict'
import test from 'node:test'
import { createCache } from './cache.mjs'

test('remove a newer expired key before evicting an older live key', () => {
  let time = 0
  const cache = createCache(2, () => time)
  cache.set('live', 'keep')
  cache.set('stale', 2, 10)
  time = 11
  cache.set('new', 3)
  assert.equal(cache.get('live'), 'keep')
  assert.equal(cache.get('stale'), undefined)
  assert.equal(cache.get('new'), 3)
})

test('a zero lifetime removes an existing key without displacing a neighbor', () => {
  const cache = createCache(2, () => 0)
  cache.set('a', 1)
  cache.set('b', 2)
  cache.set('a', 3, 0)
  cache.set('c', 4, 0)
  assert.equal(cache.get('a'), undefined)
  assert.equal(cache.get('b'), 2)
  assert.equal(cache.get('c'), undefined)
})

test('replacing a temporary value without a lifetime makes it permanent', () => {
  let time = 0
  const cache = createCache(1, () => time)
  cache.set('item', 1, 5)
  time = 4
  cache.set('item', 0)
  time = 500
  assert.equal(cache.get('item'), 0)
})

test('rewriting a key starts a fresh lifetime', () => {
  let time = 10
  const cache = createCache(1, () => time)
  cache.set('item', 1, 5)
  time = 14
  cache.set('item', 2, 20)
  time = 16
  assert.equal(cache.get('item'), 2)
  time = 34
  assert.equal(cache.get('item'), undefined)
})

test('a falsy hit counts as recent and preserves key identity', () => {
  const cache = createCache(2, () => 0)
  const key = {}
  cache.set(key, false, 30)
  cache.set({}, 2)
  assert.equal(cache.get(key), false)
  cache.set('third', 3)
  assert.equal(cache.get(key), false)
  assert.equal(cache.get('third'), 3)
})

test('overwriting a key also updates recency', () => {
  const cache = createCache(2, () => 0)
  cache.set('a', 1)
  cache.set('b', 2)
  cache.set('a', 3, 1)
  cache.set('c', 4)
  assert.equal(cache.get('a'), 3)
  assert.equal(cache.get('b'), undefined)
})
