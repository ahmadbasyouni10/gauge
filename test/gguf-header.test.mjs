import assert from 'node:assert/strict'
import test from 'node:test'
import { readHeader } from '../web/gguf-header.mjs'
import { readSelection } from '../web/discovery.mjs'
import { compareVariants } from '../web/planner.mjs'

const uint32 = (n) => {
  const data = Buffer.alloc(4)
  data.writeUInt32LE(n)
  return data
}
const uint64 = (n) => {
  const data = Buffer.alloc(8)
  data.writeBigUInt64LE(BigInt(n))
  return data
}
const str = (s) => Buffer.concat([uint64(Buffer.byteLength(s)), Buffer.from(s)])
const text = (key, value) => [str(key), uint32(8), str(value)]
const num = (key, value) => [str(key), uint32(4), uint32(value)]
function gguf(fields, name = 'Sample-Q4_K_M.gguf', version = 3) {
  return new File(
    ['GGUF', uint32(version), uint64(1), uint64(fields.length), ...fields.flat(), Buffer.alloc(64)],
    name,
  )
}
const header = [
  text('general.architecture', 'llama'),
  text('general.type', 'model'),
  text('general.license', 'mit'),
  num('llama.context_length', 8192),
  num('llama.block_count', 32),
  num('llama.attention.head_count', 32),
  num('llama.attention.head_count_kv', 8),
  num('llama.embedding_length', 4096),
]

test('skips long tokenizer arrays and reads fields following them on v2 and v3', async () => {
  for (const version of [2, 3]) {
    const file = gguf(
      [
        ...header,
        [str('tokenizer.ggml.tokens'), uint32(9), uint32(8), uint64(1), str('x'.repeat(70000))],
        text('general.name', 'Café'),
      ],
      'm.gguf',
      version,
    )
    const read = await readHeader(file)
    assert.equal(read.name, 'Café')
    assert.equal(read.config.num_key_value_heads, 8)
    assert.equal(read.license, 'mit')
  }
})

test('rejects corrupted counts, arrays, duplicate keys and unsupported versions', async () => {
  for (const bad of [
    new Blob(['not a model']),
    gguf(header, 'new.gguf', 4),
    gguf([...header, header[0]]),
    gguf([[str('x'), uint32(13)]]),
    gguf([[str('x'), uint32(9), uint32(9), uint64(2)]]),
    gguf([[str('x'), uint32(9), uint32(8), uint64(3000000)]]),
    gguf([[str('x'), uint32(8), uint64(2n ** 60n)]]),
    gguf([[str('x'), uint32(8), uint64(12000)]]),
    new Blob(['GGUF', uint32(3), uint64(1), uint64(0)]),
  ])
    await assert.rejects(readHeader(bad))
})

test('limits header reads and never contacts the Hub for local files', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('no network expected'))
  const file = gguf(header)
  const slice = t.mock.method(file, 'slice')
  const { sources } = await readSelection([file])
  assert.equal(slice.mock.callCount(), 1)
  assert.ok(slice.mock.calls[0].arguments[1] <= 65536)
  const [row] = compareVariants(sources, { ramGiB: 4, context: 4096, downloadGB: 0 })
  assert.equal(row.status, 'candidate')
  assert.equal(row.download, 0)
  assert.equal(row.cache.bytes, 512 * 1024 ** 2)
  await assert.rejects(readSelection([new File([], 'model.py')]), /gguf/)
  await assert.rejects(readSelection(Array(33).fill(file)), /32/)
  await assert.rejects(readSelection([file], AbortSignal.abort()), { name: 'AbortError' })
})

test('the first shard supplies the metadata and the other headers validate the complete set', async () => {
  const shard = (i, no = i - 1, total = 2) =>
    gguf(
      [
        ...(i === 1 ? header : []),
        num('split.no', no),
        num('split.count', 2),
        num('split.tensors.count', total),
      ],
      'Model-IQ3_XXS-0000' + i + '-of-00002.gguf',
    )
  const all = [shard(2), shard(1)]
  const { sources } = await readSelection(all)
  const v = sources[0].variants[0]
  assert.equal(v.bytes, all[0].size + all[1].size)
  assert.equal(v.quant, 'IQ3_XXS')
  for (const files of [[shard(1)], [shard(2)], [shard(2, 0), shard(1)], [shard(2, 1, 3), shard(1)]]) {
    const out = await readSelection(files)
    const [row] = compareVariants(out.sources, { ramGiB: 8, context: 4096 })
    assert.equal(row.status, 'excluded')
  }
})
