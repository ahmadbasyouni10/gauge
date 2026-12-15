import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { layout } from '../tools/catalog/layout.mjs'

test('the 9B CUDA weight estimate agrees with the recorded loader at full placement', () => {
  const read = path => JSON.parse(readFileSync(new URL(path,import.meta.url)))
  const {setup} = read('../desktop/spec/recorded-splits.json')
  const {layouts} = read('../native/data/layouts.json')
  const record = layouts.find(r => r.identity === setup.last.identity)
  const observed = setup.last.trace.modelBuffers
  assert.equal(setup.last.layers, record.blocks.length + 1)
  const placed = record.blocks.reduce((sum,n)=>sum+n,record.output)
  const mib = 1024**2
  // The loader emits these values to two decimals.
  assert(Math.abs(observed.deviceMib - placed/mib) <= 0.005)
  assert(Math.abs(observed.hostMib - record.host/mib) <= 0.0051)
  assert.equal(placed + record.host + record.header, setup.model.files[0].bytes)
})

function uint(n, size = 4) {
  const bytes = Buffer.alloc(size)
  if (size === 8) bytes.writeBigUInt64LE(BigInt(n))
  else bytes.writeUIntLE(n, 0, size)
  return bytes
}
const u64 = (n) => uint(n, 8)
const str = (s) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)])
const num = (key, value, type = 4) => [str(key), uint(type), uint(value, type === 2 ? 2 : 4)]
const split = (index, total) => [
  num('split.no', index, 2), num('split.count', 2, 2), num('split.tensors.count', total, 5),
]
const rows = [
  ['output.weight', 128], ['blk.1.ple_x.weight', 96], ['token_embd.weight', 0, 9],
  ['blk.0.ffn.weight', 64], ['output_norm.weight', 160], ['blk.1.attn.weight', 192],
]
const mapped = [['per_layer_token_embd.weight', 0, 24]]

function gguf(tensors = rows, { fields = [], version = 3, align = 32, payload = 224 } = {}) {
  const directory = Buffer.concat([
    Buffer.from('GGUF'), uint(version), u64(tensors.length), u64(fields.length), ...fields.flat(),
    ...tensors.flatMap(([name, offset, n = 8]) => [str(name), uint(2), u64(n), u64(1), uint(0), u64(offset)]),
  ])
  const header = Math.ceil(directory.length / align) * align
  return Buffer.concat([directory, Buffer.alloc(header - directory.length + payload)])
}

function temporary(t) {
  const folder = mkdtempSync(join(tmpdir(), 'gauge layout é-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

function install(folder, ...parts) {
  const files = parts.map((data, i) => {
    const name = parts.length === 1 ? 'tiny.gguf' : 'tiny-0000' + (i + 1) + '-of-00002.gguf'
    writeFileSync(join(folder, name), data)
    const sha256 = createHash('sha256').update(data).digest('hex')
    return { name, bytes: data.length, sha256, source: 'other/origin.gguf' }
  })
  return { id: 'tiny', architecture: 'tiny', layers: 2, files }
}

test('uses padded offsets in physical order and counts every tensor of its block', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('no network expected'))
  const folder = temporary(t)
  const data = gguf(rows, { version: 2, fields: [
    [str('general.architecture'), uint(8), str('tiny')],
    [str('tokenizer.ggml.tokens'), uint(9), uint(8), u64(2), str('secret'), str('')],
    [str('scores'), uint(9), uint(6), u64(2), Buffer.alloc(8)],
    num('tiny.block_count', 2),
  ] })
  const model = install(folder, data)
  assert.deepEqual(await layout(model, folder), {
    identity: model.files[0].sha256, host: 64, mapped: 0, header: data.length - 224,
    output: 64, blocks: [32, 64],
  })
})

test('CLI verifies both loader filenames and emits only the combined byte record', (t) => {
  const folder = temporary(t)
  const entry = join(folder, 'tools/catalog/layout.mjs')
  mkdirSync(join(folder, 'tools/catalog'), { recursive: true })
  mkdirSync(join(folder, 'native/data'), { recursive: true })
  copyFileSync(new URL('../tools/catalog/layout.mjs', import.meta.url), entry)
  const first = gguf([
    ['blk.0.ffn.weight', 64], ['token_embd.weight', 0], ['blk.1.ple_x.weight', 128],
    ['output.weight', 192, 17], ['output_hc_down.weight', 320], ['output_hc_up.weight', 384],
    ['output_hc_norm.weight', 448], ['output_norm.weight', 512],
  ], { align: 64, payload: 576, fields: [num('general.alignment', 64), ...split(0, 9)] })
  const second = gguf(mapped, { payload: 96, fields: split(1, 9) })
  assert.equal(second.length - 96, 192)
  const model = install(folder, first, second)
  writeFileSync(join(folder, 'native/data/models.json'), JSON.stringify({ models: [model] }))
  const run = (id) => spawnSync(process.execPath, [entry, id, folder], { encoding: 'utf8' })
  const result = run('tiny')
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
  assert.deepEqual(JSON.parse(result.stdout), {
    identity: model.files.map((f) => f.sha256).join('.'), host: 64, mapped: 96,
    header: first.length - 576 + 192, output: 384, blocks: [64, 64],
  })
  second[second.length - 1] = 1
  writeFileSync(join(folder, model.files[1].name), second)
  for (const id of ['tiny', '../private']) {
    const failure = run(id)
    assert.equal(failure.status, 1)
    assert.equal(failure.stdout, '')
    assert.match(failure.stderr, /SHA-256|Unknown catalog model/)
    assert.doesNotMatch(failure.stderr, /private|tiny|gauge layout/)
  }
  // A valid copy at the origin filename cannot substitute for the missing loader file.
  mkdirSync(join(folder, 'other'))
  second[second.length - 1] = 0
  writeFileSync(join(folder, model.files[1].source), second)
  rmSync(join(folder, model.files[1].name))
  const missing = run('tiny')
  assert.equal(missing.status, 1)
  assert.equal(missing.stdout, '')
  assert.match(missing.stderr, /^Could not read the catalog or model\.\s*$/)
})

test('rejects missing, changed and out-of-order shards and duplicate tensor names', async (t) => {
  const folder = temporary(t)
  const first = gguf(rows, { fields: split(0, 7) })
  const second = gguf(mapped, { fields: split(1, 7), payload: 96 })
  const model = install(folder, first, second)
  model.files.reverse()
  await assert.rejects(layout(model, folder), /order/)
  model.files.reverse()
  model.files[1].bytes++
  await assert.rejects(layout(model, folder), /size/)
  model.files[1].name = '../outside.gguf'
  await assert.rejects(layout(model, folder), /catalog file/)
  for (const other of [
    gguf(mapped, { fields: split(0, 7) }),
    gguf(mapped, { fields: split(1, 8) }),
    gguf(mapped, { fields: split(1, 7), version: 2 }),
    gguf([['token_embd.weight', 0]], { fields: split(1, 7) }),
  ]) await assert.rejects(layout(install(folder, first, other), folder))
  await assert.rejects(layout(install(folder, first), folder), /count/)
})

test('rejects invalid directories, unsafe lengths and unsupported or incomplete placements', async (t) => {
  const folder = temporary(t)
  const replace = (row, index = 0) => rows.with(index, row)
  const metadata = (...fields) => gguf(rows, { fields })
  for (const invalid of [
    Buffer.alloc(24), gguf(rows, { version: 4 }), gguf().subarray(0, 100),
    metadata([str('x'), uint(8), u64(2n ** 60n)]),
    metadata([str('x'), uint(9), uint(9), u64(2)]),
    metadata([str('x'), uint(9), uint(8), u64(2_000_001)]),
    metadata([str('x'), uint(13)]), metadata(num('x', 1), num('x', 2)),
    metadata(num('general.alignment', 24)), metadata(num('tiny.block_count', 3)),
    metadata(num('split.tensors.count', 100)),
    gguf(replace(['output.weight', 97])), gguf(replace(['output.weight', 96])),
    gguf(replace(['output.weight', 224])), gguf(replace(['output.weight', 2 ** 32 + 128])),
    gguf(replace(['output.weight', 2n ** 60n])),
    gguf(replace(['output.weight', 128, 0])), gguf(replace(['blk.0.a', 32], 2)),
    gguf(replace(['other.weight', 96], 1)), gguf(replace(['output_layer.weight', 96], 1)),
    gguf(replace(['blk.2.a', 96], 1)), gguf(replace(['blk.01.a', 96], 1)),
    gguf(replace(['blk.1..a', 96], 1)), gguf(replace(['output_hc_.weight', 96], 1)),
    gguf(rows.filter(([name]) => !name.startsWith('blk.0.'))),
    gguf(replace(['blk.0.a', 0], 2)),
  ]) await assert.rejects(layout(install(folder, invalid), folder))
  const tied = gguf(rows.slice(1))
  await assert.rejects(layout(install(folder, tied), folder), /separate output weight/)
})
