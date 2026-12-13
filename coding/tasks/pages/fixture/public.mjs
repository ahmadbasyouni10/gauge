import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeRows } from './merge.mjs'
import { syncFeed } from './sync.mjs'

test('an empty final page produces an empty list', async () => {
  assert.deepEqual(await syncFeed(async () => ({ rows: [], next: null })), [])
})

test('a newer revision replaces the row in its original position', () => {
  const a = { id: 'a', revision: 1 }
  const b = { id: 'b', revision: 1 }
  const update = { id: 'a', revision: 3 }
  assert.deepEqual(mergeRows([a, b, update]), [update, b])
})

test('an empty page can have a continuation', async () => {
  const row = { id: 'x', revision: 3 }
  const pages = [
    { rows: [], next: 'page2' },
    { rows: [row], next: null },
  ]
  assert.deepEqual(await syncFeed(async () => pages.shift()), [row])
})
