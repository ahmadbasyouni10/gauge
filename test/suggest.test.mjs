import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readInputs } from '../coding/suggest.mjs'
test('suggestions accept only named text sources and reject collisions', async () => {
  const file = 'coding/tasks/lru/fixture/cache.mjs'
  const bytes = await readInputs([file])
  assert.match(bytes.get('cache.mjs'), /createCache/)
  for (const files of [
    [],
    ['.env'],
    ['.git/config'],
    [file, 'coding/tasks/lru/reference/cache.mjs'],
    [file, 'public.mjs'],
    ['web/inter.woff2'],
  ]) {
    await assert.rejects(readInputs(files))
  }
})
