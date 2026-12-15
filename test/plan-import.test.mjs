import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { scanInventory } from '../server/inventory.mjs'
import { candidateReport } from '../web/discovery.mjs'
import { matchPlan } from '../web/plan-import.mjs'
import { planTrials } from '../web/tournament.mjs'

const digest = 'a1'.repeat(32)
const name = 'Tiny-Q4_K_M'
const single = {
  name,
  quant: 'Q4_K_M',
  bytes: 20,
  files: [{ name: name + '.gguf', bytes: 20 }],
  selectionReason: 'First trial',
  source: 'local',
  status: 'candidate',
}
const split = {
  ...single,
  name: 'remote/' + name,
  source: 'lab/model',
  files: [
    { name: 'remote/' + name + '-00001-of-00002.gguf', bytes: 13, sha256: digest.toUpperCase() },
    { name: 'remote/' + name + '-00002-of-00002.gguf', bytes: 7 },
  ],
}
const entry = {
  path: 'local/' + single.files[0].name,
  name: single.files[0].name,
  complete: true,
  benchmarkable: false,
  bytes: single.bytes,
  expectedShards: 1,
  shards: 1,
}
const shards = {
  ...entry,
  path: 'local/' + name + '-00001-of-00002.gguf',
  expectedShards: 2,
  shards: 2,
  fileBytes: [13, 7],
}
function plan(...variants) {
  return JSON.stringify({
    schema: 'gauge.candidates.v1',
    options: { context: 8192, trialLimit: 5 },
    variants,
    plannedDownloadGB: 0,
  })
}
const check = (variant, ...inventory) => matchPlan(plan(variant), inventory).items[0]

test('real trial export matches a nested split inventory without network or path hints', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('plan imports must stay offline'))
  const root = await mkdtemp(join(tmpdir(), 'gauge-plan-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'installed'))
  for (const file of split.files.toReversed()) {
    await writeFile(join(root, 'installed', file.name.split('/')[1]), Buffer.alloc(file.bytes))
  }
  const { inventory } = await scanInventory(root, false)
  const rows = [{
    source: { id: split.source, revision: 'a'.repeat(40) },
    variant: { ...split, files: split.files.map((file) => ({ ...file, path: file.name })) },
    estimate: 1,
    status: 'candidate',
    placement: 'CPU',
  }]
  const report = candidateReport(rows, {}, planTrials(rows))
  report.variants[0].files[0].url = 'https://untrusted.invalid'
  report.variants[0].path = '/outside'
  const result = matchPlan('\uFEFF' + JSON.stringify(report), inventory)
  assert.equal(result.context, null)
  assert.equal(result.items.length, 1)
  const [item] = result.items
  assert.equal(item.status, 'ready')
  assert.equal(item.path, inventory[0].path)
  assert.equal(item.name, name)
  assert.equal(item.quant, 'Q4_K_M')
  assert.deepEqual(item.sha256, [digest, null])
  assert.match(item.reason, /pending for 1 of 2/)
  assert.doesNotMatch(JSON.stringify(result), /untrusted|outside|remote/)
  assert.throws(() => matchPlan(JSON.stringify(candidateReport(rows, {})), inventory))
})

test('ordered picks distinguish split and unsplit copies and identify missing models', () => {
  const { context, items } = matchPlan(plan(single, split), [shards, entry])
  assert.equal(context, 8192)
  assert.deepEqual(items.map((item) => item.path), [entry.path, shards.path])
  assert.match(items[0].reason, /No SHA-256/)
  assert.deepEqual(items[0].sha256, [null])
  assert.equal(check(single).status, 'missing')
  assert.equal(check(split, { ...shards, complete: false, shards: 1 }).status, 'missing')
  const old = check(split, { ...shards, fileBytes: undefined })
  assert.equal(old.status, 'ready')
  assert.match(old.reason, /combined size/)
})

test('total bytes alone cannot override conflicting per-file observations', () => {
  for (const change of [
    { bytes: 21 },
    { fileBytes: [7, 13] },
    { fileBytes: [13] },
    { expectedShards: 3 },
    { shards: 1 },
    { path: 'local/other.gguf' },
    { path: '../' + shards.path },
  ]) {
    const item = check(split, { ...shards, ...change })
    assert.equal(item.status, 'mismatch')
    assert.equal(item.path, null)
  }
  assert.equal(check(single, { ...entry, bytes: 50 }, entry).path, entry.path)
})

test('duplicate local copies and competing plan rows cannot silently choose a file', () => {
  const tie = check(split, shards, { ...shards, path: split.files[0].name })
  assert.equal(tie.status, 'ambiguous')
  assert.equal(tie.path, null)
  const same = { ...single, source: 'other/model' }
  const { items } = matchPlan(plan(single, same), [entry])
  assert.ok(items.every((item) => item.status === 'ambiguous' && item.path === null))
})

test('unsupported formats and oversized shard sets stay out of the runner', () => {
  const files = Array.from({ length: 33 }, (_, i) => ({
    name: name + '-' + String(i + 1).padStart(5, '0') + '-of-00033.gguf',
    bytes: 1,
  }))
  for (const variant of [
    { ...single, files: [{ name: 'Tiny.safetensors', bytes: 20 }] },
    { ...single, files, bytes: 33 },
  ]) {
    const item = check(variant, entry)
    assert.equal(item.status, 'unsupported')
    assert.equal(item.path, null)
  }
})

test('invalid trial data rejects the entire plan before any suggestions are returned', () => {
  for (const bad of [
    null,
    { ...single, selectionReason: '' },
    { ...single, status: 'review' },
    { ...single, name: '../Tiny' },
    { ...single, quant: '<script>' },
    { ...single, bytes: 21 },
    { ...single, files: [] },
    { ...single, files: [{ ...single.files[0], sha256: 'bad' }] },
    { ...single, files: [{ ...single.files[0], name: 'C:\\weights\\Tiny.gguf' }] },
    { ...single, files: [{ ...single.files[0], name: 'https://other.invalid/Tiny.gguf' }] },
    { ...split, files: split.files.toReversed() },
    { ...split, files: [split.files[0], split.files[0]], bytes: 26 },
  ]) {
    assert.throws(() => matchPlan(plan(single, bad), [entry]), /valid Gauge test plan/)
  }
})

test('schema, selection limits, file size and context are validated', () => {
  const base = JSON.parse(plan(single))
  for (const input of [
    null,
    '{',
    'null',
    '界'.repeat(340_000),
    plan(),
    plan(...Array(6).fill(single)),
    JSON.stringify({ ...base, schema: 'gauge.candidates.v2' }),
    JSON.stringify({ ...base, plannedDownloadGB: undefined }),
    JSON.stringify({ ...base, options: { trialLimit: 0 } }),
    ...[0, -1, 1.5, '8192', 2 ** 32].map((context) => JSON.stringify({ ...base, options: { context } })),
  ]) {
    assert.throws(() => matchPlan(input, [entry]))
  }
  assert.throws(() => matchPlan(plan(single), null))
  assert.throws(() => matchPlan(plan(single), Array(4097).fill(entry)))
})
