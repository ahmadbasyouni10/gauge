import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeRows } from './merge.mjs'
import { syncFeed } from './sync.mjs'

function script(steps) {
  let index = 0
  return async (cursor) => {
    assert.ok(index < steps.length, 'unexpected fetch')
    const [expected, result] = steps[index++]
    assert.equal(cursor, expected)
    if (result instanceof Error) throw result
    return result
  }
}

test('a tie replaces the whole row without mutating frozen input', () => {
  const first = Object.freeze({ id: '10', revision: 2, old: true })
  const other = Object.freeze({ id: '1', revision: -1, keep: true })
  const last = Object.freeze({ id: '10', revision: 2, label: 'replacement' })
  const rows = Object.freeze([first, other, last])
  assert.deepEqual(mergeRows(rows), [last, other])
})

test('a stale final update cannot displace a higher revision', () => {
  const newest = { id: 'a', revision: 8 }
  assert.deepEqual(mergeRows([newest, { id: 'a', revision: 4 }]), [newest])
})

test('empty cursors and cross-page conflicts preserve first-seen order', async () => {
  const a = { id: 'a', revision: 2 }
  const b = { id: 'b', revision: 4 }
  const c = { id: 'c', revision: 1 }
  const fetchPage = script([
    [null, { rows: [{ id: 'a', revision: 1 }, b], next: '' }],
    ['', { rows: [c, a], next: 'more' }],
    ['more', { rows: [{ id: 'b', revision: 3 }], next: null }],
  ])
  assert.deepEqual(await syncFeed(fetchPage), [a, b, c])
})

test('retry budgets reset at page boundaries', async () => {
  const transient = Object.assign(new Error('busy'), { retryable: true })
  const row = { id: 'r', revision: 1 }
  const fetchPage = script([
    [null, transient],
    [null, { rows: [], next: 'b' }],
    ['b', transient],
    ['b', { rows: [row], next: null }],
  ])
  assert.deepEqual(await syncFeed(fetchPage), [row])
})

test('the second failure is returned unchanged without a third attempt', async () => {
  const first = Object.assign(new Error('retry'), { retryable: true })
  const second = Object.assign(new Error('again'), { retryable: true })
  const fetchPage = script([[null, first], [null, second]])
  await assert.rejects(syncFeed(fetchPage), (error) => error === second)
})

test('a truthy flag other than true is not permission to retry', async () => {
  const fatal = Object.assign(new Error('failed'), { retryable: 'yes' })
  await assert.rejects(syncFeed(script([[null, fatal]])), (error) => error === fatal)
})

test('a multi-page cycle fails before fetching a previous cursor again', async () => {
  const fetchPage = script([
    [null, { rows: [], next: 'a' }],
    ['a', { rows: [], next: 'b' }],
    ['b', { rows: [], next: 'a' }],
  ])
  await assert.rejects(syncFeed(fetchPage), { name: 'Error', message: 'Cursor cycle' })
})
