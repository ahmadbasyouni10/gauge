import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {prompt} from '../dist/questions.js'

test('a failed answer quotes the question the engine really asked', async () => {
  const read = name => readFile(new URL('../../native/src/checks'+name,import.meta.url),'utf8')
  const suite = await read('.rs'), focused = await read('/focused.rs')
  // Rust joins a line that ends in a backslash to the next one.
  const source = (suite+focused).replaceAll('\r\n','\n').replaceAll(/\\\n\s*/g,'').replaceAll('\\n',' ')
  const names = [...source.matchAll(/\(Task::\w+, "([^"]+)", \d+\)/g)].map(m => m[1])
  assert.equal(names.length,14)
  for (const name of names) {
    assert.ok(prompt(name),name)
    for (const part of prompt(name).split(' … ')) assert.ok(source.includes(part),`${name}: ${part}`)
  }
  assert.equal(prompt('No such check'),'')
})
