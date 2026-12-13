import assert from 'node:assert/strict'
import test from 'node:test'
import { createReader } from './csv.mjs'

test('write emits completed rows and finish returns the partial row', () => {
  const reader = createReader()
  assert.deepEqual(reader.write('a,b\nc,'), [['a', 'b']])
  assert.deepEqual(reader.finish(), [['c', '']])
})

test('a newline in a quoted value is data', () => {
  const reader = createReader()
  assert.deepEqual(reader.write('"one,\n'), [])
  assert.deepEqual(reader.write('two",3\n'), [['one,\ntwo', '3']])
  assert.deepEqual(reader.finish(), [])
})

test('two quotes inside a quoted value mean one literal quote', () => {
  const reader = createReader()
  assert.deepEqual(reader.write('1,"a""b"\r\n'), [['1', 'a"b']])
})
