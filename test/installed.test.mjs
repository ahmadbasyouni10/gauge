import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { installedModel } from '../server/installed.mjs'
import { scanInventory } from '../server/inventory.mjs'
import { readSelection } from '../web/discovery.mjs'

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'gauge-model-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const root = join(folder, 'weights')
  await mkdir(root)
  return { folder, root }
}

function uint(n, length = 4) {
  const data = Buffer.alloc(length)
  data.writeUInt32LE(n)
  return data
}
const text = (s) => [uint(Buffer.byteLength(s), 8), Buffer.from(s)]
const number = (key, n) => [...text(key), uint(4), uint(n)]
function model(part = 0, total = 1, big = false) {
  const fields = [
    [...text('general.architecture'), uint(8), ...text('llama')],
    number('llama.context_length', 8192),
    number('split.count', total),
    number('split.no', part),
    number('split.tensors.count', total),
  ]
  if (big) fields.push([...text('tokenizer.example'), uint(8), uint(100000, 8)])
  return Buffer.concat([
    Buffer.from('GGUF'),
    uint(3),
    uint(1, 8),
    uint(fields.length, 8),
    ...fields.flat(),
    Buffer.alloc(80),
  ])
}

test('inspecting an installed GGUF matches the browser selection and sends no requests', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('no network expected'))
  const { root } = await fixture(t)
  const name = 'tiny-Q4_K_M.gguf'
  await writeFile(join(root, name), model())
  const file = new File([model()], name)
  assert.deepEqual(await installedModel(root, name), await readSelection([file]))
})

test('nested model sets use only the first shard as a key and validate every actual header', async (t) => {
  const { root } = await fixture(t)
  await mkdir(join(root, 'nested'))
  const first = 'Model-IQ3_XXS-00001-of-00002.gguf'
  const last = 'Model-IQ3_XXS-00002-of-00002.gguf'
  const key = 'nested/' + first
  const end = join(root, 'nested', last)
  await writeFile(join(root, key), model(0, 2))
  await assert.rejects(installedModel(root, key), /inventory/)
  await writeFile(end, model(1, 2))
  const result = await installedModel(root, key)
  const expected = await readSelection([new File([model(0, 2)], first), new File([model(1, 2)], last)])
  assert.deepEqual(result, expected)
  await assert.rejects(installedModel(root, 'nested/' + last), /inventory/)
  await writeFile(end, model(0, 2))
  await assert.rejects(installedModel(root, key), /headers/)
})

test('inspection accepts only exact inventory keys and excludes broken or non-model files', async (t) => {
  const { folder, root } = await fixture(t)
  await writeFile(join(folder, 'outside.gguf'), model())
  await writeFile(join(root, 'valid.gguf'), model())
  await writeFile(join(root, 'mmproj-other.gguf'), model())
  await writeFile(join(root, 'bad.gguf'), 'bad file')
  for (const name of [
    null,
    1,
    [],
    {},
    '',
    '/valid.gguf',
    join(root, 'valid.gguf'),
    'C:/valid.gguf',
    'valid.gguf:stream',
    '../outside.gguf',
    'nested/../valid.gguf',
    './valid.gguf',
    'nested\\valid.gguf',
    'mmproj-other.gguf',
    'missing.gguf',
    'valid.gguf\0',
    'x'.repeat(501),
  ])
    await assert.rejects(installedModel(root, name), /inventory/)
  const { inventory } = await scanInventory(root, true)
  assert.ok(inventory.some((m) => m.name === 'bad.gguf'))
  await assert.rejects(installedModel(root, 'bad.gguf'), /too short/)
})

test('directory links cannot expose models under another root, including the inventory root itself', async (t) => {
  const { folder, root } = await fixture(t)
  const other = join(folder, 'unrelated')
  await mkdir(other)
  await writeFile(join(other, 'outside.gguf'), model())
  const link = join(root, 'alias')
  await symlink(other, link, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(installedModel(root, 'alias/outside.gguf'), /inventory/)
  await assert.rejects(installedModel(link, 'outside.gguf'), /inventory/)
  if (process.platform !== 'win32') {
    await symlink(join(other, 'outside.gguf'), join(root, 'linked.gguf'))
    await assert.rejects(installedModel(root, 'linked.gguf'), /inventory/)
  }
})

test('a large model uses bounded reads even with unusually large metadata on every shard', async (t) => {
  const { root } = await fixture(t)
  for (const i of [0, 1]) {
    const path = join(root, 'shards-0000' + (i + 1) + '-of-00002.gguf')
    await writeFile(path, model(i, 2, true))
    await truncate(path, 16 * 1024 * 1024)
  }
  await assert.rejects(installedModel(root, 'shards-00001-of-00002.gguf'), /32 MiB/)
})
