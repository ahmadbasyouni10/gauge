import assert from 'node:assert/strict'
import test from 'node:test'
import { createCache } from './cache.mjs'

test('reading a value moves it to the back of the eviction queue', () => {
  const cache = createCache(2)
  cache.set('a', 1)
  cache.set('b', 2)
  assert.equal(cache.get('a'), 1)
  cache.set('c', 3)
  assert.equal(cache.get('b'), undefined)
  assert.equal(cache.get('a'), 1)
})

test('an entry expires exactly at its deadline', () => {
  let time = 100
  const cache = createCache(2, () => time)
  cache.set('a', 42, 10)
  time = 109
  assert.equal(cache.get('a'), 42)
  time = 110
  assert.equal(cache.get('a'), undefined)
})

test('zero capacity stores nothing', () => {
  const cache = createCache(0)
  cache.set('a', 42)
  assert.equal(cache.get('a'), undefined)
})
