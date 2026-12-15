import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspectionFailures, variantSummary } from '../web/discovery.mjs'
import { compareVariants, inspectHub, searchHub } from '../web/planner.mjs'
import { planTrials } from '../web/tournament.mjs'

const listing = {
  id: 'demo/weights',
  sha: 'a'.repeat(40),
  gguf: { architecture: 'future', context_length: 8192 },
  siblings: [{ rfilename: 'future-Q4_K_M.gguf', size: 1e9 }],
  cardData: { base_model: 'lab/base' },
}
const config = {
  model_type: 'future_text',
  num_key_value_heads: 4,
  head_dim: 128,
  num_hidden_layers: 16,
}
const pinned = (data) => Response.json(data, { headers: { 'x-repo-commit': 'b'.repeat(40) } })

async function reviewRow(t, getConfig, record = listing) {
  const mock = t.mock.method(globalThis, 'fetch', async (url) =>
    url.pathname.startsWith('/api/models/') ? Response.json(record) : getConfig(),
  )
  const source = await inspectHub(listing.id)
  mock.mock.restore()
  const rows = compareVariants([source], { gpuGiB: 16, context: 4096 })
  assert.equal(rows[0].status, 'review')
  assert.equal(rows[0].estimate, null)
  assert.deepEqual(planTrials(rows).picks, [])
  return rows[0]
}

test('distinguishes an unsupported cache from mismatched labels, absent provenance and missing base models', async (t) => {
  const future = await reviewRow(t, () => pinned(config))
  assert.match(future.reason, /cannot estimate the cache for future_text/)
  const different = await reviewRow(t, () => pinned({ ...config, model_type: 'llama' }))
  assert.match(different.reason, /labels differ.*future.*llama/)
  assert.equal(different.reason, different.source.warning)
  assert.equal(different.source.config, undefined)
  const unpinned = await reviewRow(t, () => Response.json(config))
  assert.match(unpinned.reason, /revision/)
  const absent = await reviewRow(t, assert.fail, { ...listing, cardData: {} })
  assert.match(absent.reason, /single base model/)
})

test('base configuration failures keep the file visible with an actionable reason', async (t) => {
  for (const status of [401, 403]) {
    const denied = await reviewRow(t, () => new Response(null, { status }))
    assert.match(denied.reason, new RegExp('Anonymous access denied .*' + status))
  }
  const throttled = await reviewRow(t, () => new Response(null, { status: 429 }))
  assert.match(throttled.reason, /rate limit/)
  const invalid = await reviewRow(t, () => new Response('<html>unexpected response</html>'))
  assert.match(invalid.reason, /invalid metadata/)
  const blocked = await reviewRow(t, () => {
    throw new TypeError('Failed to fetch')
  })
  assert.match(blocked.reason, /browser restrictions.*local GGUF/)
})

test('search and inspection share one network diagnostic and preserve caller cancellation', async (t) => {
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    signal.throwIfAborted()
    throw new TypeError('Failed to fetch')
  })
  await assert.rejects(searchHub('model'), /local GGUF/)
  await assert.rejects(inspectHub(listing.id), /local GGUF/)
  await assert.rejects(inspectHub(listing.id, AbortSignal.abort()), { name: 'AbortError' })
})

test('batch errors preserve the affected IDs without repeating the same advice', () => {
  const errors = [
    { id: 'one/model', message: 'Offline.' },
    { id: 'two/model', message: 'No weights.' },
    { id: 'three/model', message: 'Offline.' },
  ]
  assert.equal(
    inspectionFailures(errors),
    'one/model, three/model · Offline. / two/model · No weights.',
  )
})

test('filters distinguish unverified models from confirmed exclusions even when nothing qualifies', () => {
  const rows = ['candidate', 'review', 'review', 'excluded'].map((status) => ({ status }))
  assert.equal(variantSummary(rows), '1 of 4 within estimated budget · 2 for review · 1 excluded')
  assert.equal(
    variantSummary(rows.slice(1)),
    '0 of 3 within estimated budget · 2 for review · 1 excluded',
  )
  assert.match(variantSummary([]), /No variants/)
})
