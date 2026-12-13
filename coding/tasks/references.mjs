import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { createReader } from './csv/reference/csv.mjs'
import { mergeBusy } from './intervals/reference/ranges.mjs'
import { createCache } from './lru/reference/cache.mjs'
import { syncFeed } from './pages/reference/sync.mjs'
import { createPool } from './pool/reference/pool.mjs'

test('the CSV reader reverses quoting under every two-chunk split', () => {
  const values = ['', ' ', '"', ',', 'a"b', '\r', '\n', '\r\n', '✨']
  const quote = (s) => '"' + s.replaceAll('"', '""') + '"'
  for (const a of values) {
    for (const b of values) {
      const source = quote(a) + ',' + quote(b) + '\r\n'
      for (let split = 0; split <= source.length; split++) {
        const reader = createReader()
        const rows = [
          ...reader.write(source.slice(0, split)),
          ...reader.write(source.slice(split)),
          ...reader.finish(),
        ]
        assert.deepEqual(rows, [[a, b]])
      }
    }
  }
})

test('interval union matches a discrete calendar for every ordered triple', () => {
  const pairs = []
  for (let start = -2; start < 4; start++) {
    for (let end = start + 1; end <= 4; end++) pairs.push(Object.freeze([start, end]))
  }
  for (const a of pairs) {
    for (const b of pairs) {
      for (const c of pairs) {
        const input = Object.freeze([a, b, c])
        const output = mergeBusy(input)
        assert.ok(output.every(([start, end]) => start >= -2 && end <= 4 && start < end))
        assert.ok(output.every(([start], i) => i === 0 || output[i - 1][1] < start))
        for (let hour = -2; hour < 4; hour++) {
          const covers = ([start, end]) => start <= hour && hour < end
          assert.equal(output.some(covers), input.some(covers))
        }
      }
    }
  }
})

test('cache reads match a list that eagerly removes expired values', () => {
  const keys = [2, 1, 4, 4, 2, 5, 1, 2, 0, 3, 3]
  for (let capacity = 0; capacity <= 4; capacity++) {
    let time = 0
    const cache = createCache(capacity, () => time)
    let live = []
    for (let i = 0; i < 1000; i++) {
      if (i % 3 === 0) time++
      live = live.filter((entry) => entry.until > time)
      const key = keys[i % keys.length]
      const previous = live.find((entry) => entry.key === key)
      live = live.filter((entry) => entry.key !== key)
      if (i % 7 < 4) {
        const ttl = [0, 1, 5, Infinity][i % 4]
        cache.set(key, i, ttl)
        if (ttl > 0) live.push({ key, value: i, until: time + ttl })
        if (live.length > capacity) live.shift()
      } else {
        assert.equal(cache.get(key), previous?.value, 'capacity ' + capacity + ', step ' + i)
        if (previous) live.push(previous)
      }
    }
  }
})

test('page boundaries cannot change the winning revisions or output order', async () => {
  const rows = [
    { id: 'b', revision: 1 },
    { id: 'a', revision: 5 },
    { id: 'b', revision: 3 },
    { id: 'c', revision: 1 },
    { id: 'a', revision: 5, label: 'latest' },
    { id: 'a', revision: 4 },
  ]
  for (let mask = 0; mask < 2 ** (rows.length - 1); mask++) {
    const pages = [[rows[0]]]
    for (let i = 1; i < rows.length; i++) {
      if (mask & (1 << (i - 1))) pages.push([])
      pages.at(-1).push(rows[i])
    }
    let index = 0
    const actual = await syncFeed(async (cursor) => {
      assert.equal(cursor, index === 0 ? null : String(index))
      const page = pages[index++]
      return { rows: page, next: index === pages.length ? null : String(index) }
    })
    assert.deepEqual(actual, [rows[2], rows[4], rows[3]])
  }
})

test('pool priority and cancellation agree for every subset of queued jobs', async () => {
  const priorities = [2, 0, 2, -1]
  for (let mask = 0; mask < 16; mask++) {
    const trace = []
    const gate = Promise.withResolvers()
    const submit = createPool(1)
    submit(() => gate.promise)
    const canceled = []
    const controllers = priorities.map((priority, index) => {
      const controller = new AbortController()
      submit(() => trace.push(index), { priority, signal: controller.signal }).catch((reason) =>
        canceled.push(reason),
      )
      return controller
    })
    const isCanceled = (i) => mask & (1 << i)
    controllers.forEach((controller, index) => {
      if (isCanceled(index)) controller.abort(index)
    })
    gate.resolve()
    await turn()
    assert.deepEqual(canceled, [0, 1, 2, 3].filter(isCanceled))
    assert.deepEqual(
      trace,
      [0, 2, 1, 3].filter((i) => !isCanceled(i)),
    )
  }
})
