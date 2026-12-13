import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeBusy } from './ranges.mjs'

test('combines an overlap but preserves a gap', () => {
  assert.deepEqual(mergeBusy([[2, 5], [4, 8], [10, 15]]), [[2, 8], [10, 15]])
})

test('back-to-back meetings occupy one continuous block', () => {
  assert.deepEqual(mergeBusy([[1, 4], [4, 7]]), [[1, 7]])
})

test('a shorter meeting cannot shrink a longer one', () => {
  assert.deepEqual(mergeBusy([[1, 9], [2, 4]]), [[1, 9]])
})
