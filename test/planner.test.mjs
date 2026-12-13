import test from 'node:test'
import assert from 'node:assert/strict'
import { plan, searchHub } from '../web/planner.mjs'

const desktop = {
  gpuGiB: 10.5,
  ramGiB: 16,
  context: 16384,
  models: ['local/Qwen3.5-9B-Q4_K_M.gguf'],
}

test('installed baseline survives a zero download budget', () => {
  const [first, ...others] = plan({ ...desktop, downloadGB: 0 })
  assert.equal(first.name, 'Qwen3.5-9B')
  assert.equal(first.quant, 'Q4_K_M')
  assert.equal(first.estimatedGiB, 6.79)
  assert.equal(first.placement, 'GPU')
  assert.equal(first.downloadGB, 0)
  assert.ok(first.installed && first.eligible)
  assert.ok(others.every((m) => !m.eligible))
})

test('reserving GPU memory changes placement and fit', () => {
  const installed = (options) => plan({ ...desktop, ...options }).find((m) => m.installed)
  assert.equal(installed({ reserveGiB: 4 }).placement, 'Hybrid')
  assert.equal(installed({ gpuGiB: 0 }).placement, 'CPU')
  assert.equal(installed({ gpuGiB: 0, ramGiB: 5 }).eligible, false)
  assert.equal(installed({ context: 32768 }).estimatedGiB, 7.29)
})

test('trial order responds to workload and honors hard limits first', () => {
  const settings = { ...desktop, priority: 'quality' }
  assert.equal(plan({ ...settings, workload: 'agent' })[0].name, 'Qwen3-Coder-30B-A3B')
  assert.equal(plan({ ...settings, workload: 'math' })[0].name, 'GPT-OSS-20B')
  assert.equal(plan({ ...settings, workload: 'math', downloadGB: 0 })[0].name, 'Qwen3.5-9B')
  assert.equal(plan({ ...desktop, priority: 'speed' })[0].name, 'Qwen3.5-4B')
  assert.ok(plan({ ...desktop, context: 300000 }).every((m) => !m.eligible))
  assert.throws(() => plan({ ...desktop, context: -1 }), RangeError)
})

test('Hub search sends only explicit search terms and metadata filters', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, 'https://huggingface.co')
    assert.equal(url.searchParams.get('search'), 'Qwen & Gemma')
    assert.equal(url.searchParams.get('filter'), 'gguf')
    assert.equal(options.credentials, 'omit')
    return Response.json([
      { id: 'a/b', downloads: 2 },
      { id: 'c/d', private: true },
    ])
  })
  assert.deepEqual(await searchHub('  '), [])
  assert.deepEqual(await searchHub('Qwen & Gemma'), [
    { name: 'a/b', downloads: 2, url: 'https://huggingface.co/a/b' },
  ])
  assert.equal(mock.mock.callCount(), 1)
})
