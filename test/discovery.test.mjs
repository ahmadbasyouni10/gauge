import assert from 'node:assert/strict'
import test from 'node:test'
import { cacheShape, compareVariants, contextCeiling, inspectHub, searchHub } from '../web/planner.mjs'

const GiB = 2 ** 30
const settings = { gpuGiB: 8, ramGiB: 8, downloadGB: 8, context: 4096 }
const config = {
  model_type: 'llama',
  hidden_size: 4096,
  num_hidden_layers: 32,
  num_attention_heads: 32,
  num_key_value_heads: 8,
  max_position_embeddings: 16384,
}
const source = {
  id: 'demo/Coder',
  architecture: 'llama',
  config,
  maxContext: 32768,
  variants: [{ name: 'sample', quant: 'Q4_0', bytes: 5 * GiB }],
}
const file = (rfilename, size = GiB) => ({ rfilename, size, lfs: { size, sha256: 'b'.repeat(64) } })
const listing = {
  id: 'demo/Coder',
  sha: 'a'.repeat(40),
  gguf: { architecture: 'llama', context_length: 32768 },
  siblings: [
    file('q4/Sample-Q4_0-00002-of-00002.gguf'),
    file('q4/Sample-Q4_0-00001-of-00002.gguf'),
    file('mmproj-F16.gguf'),
    file('eagle3-demo.gguf'),
    file('imatrix.gguf'),
    file('ngram/F16.gguf'),
  ],
  tags: ['base_model:upstream/demo', 'base_model:quantized:upstream/demo'],
}
function mockSnapshot(t, record = listing, cfg = config) {
  return t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url.origin, 'https://huggingface.co')
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.referrerPolicy, 'no-referrer')
    if (url.pathname === '/api/models/demo/Coder') {
      assert.equal(url.searchParams.get('blobs'), 'true')
      return Response.json(record)
    }
    assert.equal(url.pathname, '/upstream/demo/raw/main/config.json')
    return cfg
      ? Response.json(cfg, { headers: { 'x-repo-commit': 'c'.repeat(40) } })
      : new Response(null, { status: 401 })
  })
}
test('groups shards by directory, skips sidecars and pins the source and config separately', async (t) => {
  const mock = mockSnapshot(t)
  const repo = await inspectHub(listing.id)
  assert.equal(mock.mock.callCount(), 2)
  assert.equal(repo.variants.length, 1)
  assert.equal(repo.skipped, 4)
  assert.equal(repo.variants[0].bytes, GiB * 2)
  assert.equal(repo.variants[0].files[0].index, 1)
  assert.equal(repo.variants[0].files[0].sha256, 'b'.repeat(64))
  assert.equal(repo.url, 'https://huggingface.co/demo/Coder/tree/' + 'a'.repeat(40))
  assert.equal(
    repo.configUrl,
    'https://huggingface.co/upstream/demo/blob/' + 'c'.repeat(40) + '/config.json',
  )
  assert.equal(compareVariants([repo], settings)[0].status, 'candidate')
})
test('a missing, duplicate or inconsistent shard never gets a positive recommendation', async (t) => {
  const files = [
    file('one/Model-Q4_K_M-00001-of-00002.gguf'),
    file('two/Model-Q4_K_M-00002-of-00002.gguf'),
    file('m-00001-of-00002.gguf'),
    file('m-00001-of-00002.gguf'),
    file('missing.gguf', 0),
    file('wrong-1-of-3.gguf'),
    { rfilename: 'split.gguf', size: 1, lfs: { size: 23 } },
  ]
  const mock = mockSnapshot(t, { ...listing, siblings: files })
  const repo = await inspectHub(listing.id)
  assert.equal(mock.mock.callCount(), 1)
  assert.equal(repo.variants.length, 6)
  assert.ok(
    compareVariants([repo], settings).every((r) => r.status === 'excluded' && r.variant.bytes === null),
  )
})
test('missing, gated, conflicting and unrecognized configs require review', async (t) => {
  for (const cfg of [null, { ...config, model_type: 'other' }, { ...config, num_hidden_layers: 0 }]) {
    const mock = mockSnapshot(t, listing, cfg)
    const repo = await inspectHub(listing.id)
    const [r] = compareVariants([repo], settings)
    assert.equal(r.status, 'review')
    assert.equal(r.estimate, null)
    mock.mock.restore()
  }
  for (const updated of [{ gated: 'manual' }, { tags: ['base_model:a/b', 'base_model:c/d'] }]) {
    const mock = mockSnapshot(t, { ...listing, ...updated })
    assert.equal(compareVariants([await inspectHub(listing.id)], settings)[0].status, 'review')
    mock.mock.restore()
  }
})
test('unknown, private and oversized metadata are rejected before any second lookup', async (t) => {
  const mock = mockSnapshot(t, { ...listing, private: true })
  for (const id of [
    'owner/model/resolve/main/file',
    '../path',
    'foo/../bar',
    'owner/models?key=value',
    'https://example.com',
  ])
    await assert.rejects(inspectHub(id), /owner/)
  await assert.rejects(inspectHub(listing.id), /public/)
  assert.equal(mock.mock.callCount(), 1)
  mock.mock.restore()
  const overflow = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('x'.repeat(4 * 1024 * 1024 + 1)),
  )
  await assert.rejects(inspectHub(listing.id), /too large/)
  overflow.mock.restore()
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429 }))
  await assert.rejects(searchHub('query'), /rate limit/)
})
test('cache arithmetic handles grouped, hybrid and sliding attention with conservative fallbacks', () => {
  assert.equal(cacheShape(config, 4096).bytes, GiB / 2)
  const hybrid = {
    ...config,
    model_type: 'qwen3_5_text',
    num_key_value_heads: 4,
    head_dim: 256,
    full_attention_interval: 4,
  }
  assert.equal(cacheShape(hybrid, 16384).bytes, GiB / 2)
  const sliding = {
    ...config,
    model_type: 'gpt_oss',
    num_hidden_layers: 2,
    layer_types: ['sliding_attention', 'full_attention'],
    sliding_window: 128,
  }
  assert.equal(cacheShape(sliding, 4096).bytes, 4 * 8 * 128 * (4096 + 128))
  for (const invalid of [
    { model_type: 'other' },
    { specialized: true },
    { recurrent: true },
    { num_key_value_heads: 0 },
    { layer_types: ['unknown'] },
    { kv_lora_rank: 512 },
  ])
    assert.equal(cacheShape({ ...config, ...invalid }, 8192), null)
})
test('memory topology, context, download, workload and reserves are independent', () => {
  const fit = (opts) => compareVariants([source], { ...settings, ...opts })[0]
  assert.equal(fit({}).placement, 'GPU')
  assert.equal(fit({}).headroom, 1.5)
  assert.equal(fit({ reserveGiB: 2 }).placement, 'Hybrid')
  assert.equal(fit({ memory: 'cpu' }).placement, 'CPU')
  assert.equal(fit({ memory: 'unified' }).placement, 'Unified')
  assert.equal(fit({ memory: 'unified', hostReserveGiB: 2 }).status, 'excluded')
  assert.equal(fit({ context: 16385 }).status, 'excluded')
  assert.equal(fit({ downloadGB: 5 }).status, 'excluded')
  assert.equal(fit({ workload: 'code' }).signals, true)
  assert.equal(fit({ workload: 'math' }).signals, false)
  assert.equal(fit({ models: ['sample.gguf'], downloadGB: 0 }).status, 'excluded')
  for (const bad of [{ memory: 'all' }, { ramGiB: NaN }, { context: 0 }, { downloadGB: -1 }])
    assert.throws(() => fit(bad), RangeError)
})
test('expert routing cannot discount the storage cost and workload hints cannot override hard limits', () => {
  const moe = {
    ...source,
    config: { ...config, num_experts: 128, num_experts_per_tok: 8 },
    variants: [{ name: 'coder', bytes: 19 * GiB }],
  }
  const other = { ...source, id: 'demo/Chat' }
  const [first, last] = compareVariants([moe, other], {
    ...settings,
    priority: 'quality',
    downloadGB: 100,
  })
  assert.equal(first.source.id, 'demo/Chat')
  assert.equal(last.status, 'excluded')
  assert.equal(last.moe, '8 of 128 experts')
  assert.equal(last.estimate, 20.5)
})
test('context ceiling stops at the published limit and respects sliding cache saturation', () => {
  const [row] = compareVariants([source], settings)
  assert.equal(contextCeiling(row, 6), 0)
  assert.equal(contextCeiling(row, 6.5), 4096)
  assert.equal(contextCeiling(row, 64), 16384)
  const sliding = {
    ...source,
    config: { ...config, layer_types: Array(32).fill('sliding_attention'), sliding_window: 128 },
  }
  const [slidingRow] = compareVariants([sliding], settings)
  assert.equal(contextCeiling(slidingRow, 6 + 1 / 64), 16384)
  assert.equal(contextCeiling(slidingRow, 6 + 1 / 128), 64)
})
test('balanced starts with a common middle quantization while footprint prefers the smallest file', () => {
  const quantized = {
    ...source,
    variants: [
      { name: 'q2', quant: 'Q2_K', bytes: 3 * GiB },
      { name: 'q4', quant: 'Q4_K_M', bytes: 5 * GiB },
    ],
  }
  assert.equal(compareVariants([quantized], settings)[0].variant.quant, 'Q4_K_M')
  assert.equal(
    compareVariants([quantized], { ...settings, priority: 'speed' })[0].variant.quant,
    'Q2_K',
  )
  assert.equal(compareVariants([quantized], { ...settings, downloadGB: 4 })[0].variant.quant, 'Q2_K')
})
