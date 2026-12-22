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
    const parts = prompt(name).split('…').map(s => s.trim())
    assert.ok(parts.some(Boolean),name)
    for (const [i,part] of parts.entries()) {
      if (!part) continue
      const at = source.indexOf(part)
      assert.ok(at > 0,`${name}: ${part}`)
      // A cut without a mark can hide the rule the model broke.
      if (!i) assert.equal(source[at-1],'"',`${name} starts late`)
      if (i === parts.length-1) assert.equal(source[at+part.length],'"',`${name} stops early`)
    }
  }
  assert.equal(prompt('No such check'),'')
})
