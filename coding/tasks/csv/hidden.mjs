import assert from 'node:assert/strict'
import test from 'node:test'
import { createReader } from './csv.mjs'

test('the same stream produces the same values at every single split', () => {
  const input = '"a""b",c\r\n"d\r\ne",,"f,g"\n,'
  for (let split = 0; split <= input.length; split++) {
    const reader = createReader()
    const rows = [
      ...reader.write(input.slice(0, split)),
      ...reader.write(''),
      ...reader.write(input.slice(split)),
      ...reader.finish(),
    ]
    assert.deepEqual(
      rows,
      [
        ['a"b', 'c'],
        ['d\r\ne', '', 'f,g'],
        ['', ''],
      ],
      'split ' + split,
    )
  }
})

test('a split CRLF ends a row only after LF arrives', () => {
  const reader = createReader()
  assert.deepEqual(reader.write('  x ,\r'), [])
  assert.deepEqual(reader.write('\n\none,two\nnext'), [['  x ', ''], [''], ['one', 'two']])
  assert.deepEqual(reader.finish(), [['next']])
})

test('empty chunks and empty input do not invent records', () => {
  const reader = createReader()
  assert.deepEqual(reader.write(''), [])
  assert.deepEqual(reader.finish(), [])
})

test('empty quoted fields and quoted EOF survive character-sized chunks', () => {
  const reader = createReader()
  for (const char of '"","""",""') assert.deepEqual(reader.write(char), [])
  assert.deepEqual(reader.finish(), [['', '"', '']])
})

test('a bare CR is valid inside quotes only', () => {
  const reader = createReader()
  assert.deepEqual(reader.write('"a\rb"\n'), [['a\rb']])
  for (const source of ['a\rb', 'a,b\r']) {
    assert.throws(() => {
      const malformed = createReader()
      malformed.write(source)
      malformed.finish()
    }, SyntaxError)
  }
})

test('unclosed quotes, stray quotes and text after quotes are syntax errors', () => {
  for (const source of ['"open', 'x"y', '"ok"x', '"ok" ', '""""""",x']) {
    assert.throws(
      () => {
        const reader = createReader()
        for (const char of source) reader.write(char)
        reader.finish()
      },
      SyntaxError,
      source,
    )
  }
})
