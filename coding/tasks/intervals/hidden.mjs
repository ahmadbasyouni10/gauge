import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeBusy } from './ranges.mjs'

test('an empty day stays empty', () => {
  assert.deepEqual(mergeBusy([]), [])
})

test('nested and adjacent meetings bridge a chain across zero', () => {
  const ranges = [[7, 8], [-5, 1], [1, 5], [-2, 0], [3, 7], [12, 13]]
  assert.deepEqual(mergeBusy(ranges), [[-5, 8], [12, 13]])
})

test('identical starts and repeated meetings preserve the furthest end', () => {
  assert.deepEqual(mergeBusy([[4, 18], [4, 9], [4, 9], [17, 20]]), [[4, 20]])
})

test('frozen input works even when unsorted', () => {
  const source = Object.freeze([[11, 13], [3, 5], [4, 7]].map(Object.freeze))
  assert.deepEqual(mergeBusy(source), [[3, 7], [11, 13]])
})

test('disjoint output pairs can be changed independently of the source', () => {
  const source = [[1, 2], [3, 4]]
  const result = mergeBusy(source)
  assert.deepEqual(result, source)
  assert.notEqual(result[0], source[0])
  assert.notEqual(result[1], source[1])
})
