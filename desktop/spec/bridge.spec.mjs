import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { api } from '../dist/bridge.js'

const fixture = () => JSON.parse(readFileSync(new URL('recorded-splits.json', import.meta.url), 'utf8'))

async function start(h, job = 'test') {
  let sent
  globalThis.window = { __TAURI__: { core: { invoke: async (command, args) => {
    assert.equal(command, 'start')
    sent = JSON.parse(JSON.stringify(args.offer))
  }}}}
  try {
    await api.start(h, job)
    return sent
  } finally {
    delete globalThis.window
  }
}

test('a launch quotes only stable details of the selected card, regardless of sensor order', async () => {
  const h = fixture()
  const gpu = h.machine.gpus.find(g => g.name === h.setup.gpu && g.backend === h.setup.backend)
  gpu.index = 7
  const { index, vendor, driver, total } = gpu
  h.machine.gpus.unshift({ ...gpu, index: 8, backend: 'vulkan' })
  for (const job of ['test', 'chat', 'xray']) {
    const offer = await start(h, job)
    assert.deepEqual(offer.adapter, { index, vendor, driver, total })
    gpu.free--
    gpu.used++
    gpu.temperature = null
  }
  h.machine.gpus.push({ ...gpu, index: 9 })
  assert.equal((await start(h)).adapter, undefined, 'a duplicate cannot supply the quoted details')
})

test('a shared GPU keeps unknown readings, and CPU placement quotes no GPU', async () => {
  const h = fixture()
  const card = { name: 'Apple silicon', backend: 'metal', index: 0, vendor: 'apple', driver: null, total: null }
  h.machine.unified = true
  h.machine.gpus = [card]
  Object.assign(h.setup, { backend: card.backend, gpu: card.name })
  assert.deepEqual((await start(h)).adapter, { index: 0, vendor: 'apple', driver: null, total: null })
  Object.assign(h.setup, { backend: 'cpu', gpu: null, layers: 0 })
  assert.equal((await start(h)).adapter, undefined)
})

test('every launch carries the exact memory estimates and reserves shown on Home', async () => {
  const h = fixture()
  const { ramNeeded, gpuNeeded, reserveRam, reserveGpu } = h.setup
  for (const job of ['test', 'chat', 'xray']) {
    for (const loadingRam of [undefined, 6 * 1024 ** 3 + 1]) {
      h.setup.loadingRam = loadingRam
      const offer = await start(h, job)
      assert.equal(offer.ramNeeded, ramNeeded)
      assert.equal(offer.gpuNeeded, gpuNeeded)
      assert.equal(offer.reserveRam, reserveRam)
      assert.equal(offer.reserveGpu, reserveGpu)
      assert.equal(offer.loadingRam, loadingRam)
    }
  }
})
