import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { history } from '../server/history.mjs'
import { scanInventory } from '../server/inventory.mjs'
import { memorySnapshot, parseGPUs, readGPUs } from '../server/telemetry.mjs'

async function workspace(t) {
  const folder = await mkdtemp(join(tmpdir(), 'gauge-diagnostics-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  return folder
}

test('GPU counters stay per device, including driver-reserved space and valid zero readings', () => {
  const cards = parseGPUs(
    [
      '1, Discrete B, 8192, 8192, 0, 610.1, 0, 47.25, 45, 100, 1200, 3800',
      '0, Discrete A, 1024, 12288, 11000, 610.1, 25, 42.5, 17.4, 160, 310, 405',
    ].join('\r\n'),
  )
  assert.equal(cards.length, 2)
  assert.equal(cards[1].freeMiB, 0)
  assert.equal(cards[1].utilizationPct, 0)
  assert.deepEqual(cards[0], {
    index: 0,
    name: 'Discrete A',
    driver: '610.1',
    usedMiB: 1024,
    totalMiB: 12288,
    freeMiB: 11000,
    utilizationPct: 25,
    temperatureC: 42.5,
    powerW: 17.4,
    powerLimitW: 160,
    graphicsMHz: 310,
    memoryMHz: 405,
  })
})

test('unsupported readings are unknown, inconsistent memory counters cannot inflate available VRAM', () => {
  const cards = parseGPUs(
    [
      '0, Blank, , 16384, 4096, 555',
      '1, Too much, 513, 512, 0, 555',
      '2, Corrupt, 32, 512, 512, 555, 125, N/A, [Not Supported], -1, nonsense, ',
      '3, Basic, 1024, 4096, N/A, 555',
      'Failed to initialize NVML.',
    ].join('\n'),
  )
  assert.deepEqual(
    cards.map((card) => card.freeMiB),
    [480, null],
  )
  for (const card of cards) {
    for (const key of [
      'utilizationPct',
      'temperatureC',
      'powerW',
      'powerLimitW',
      'graphicsMHz',
      'memoryMHz',
    ])
      assert.equal(card[key], null)
  }
})

test('old drivers get one simpler query and missing GPU tools return no devices', async () => {
  const run = async (file, args) => {
    assert.equal(file, '/fake/nvidia-smi')
    if (args[0].includes('clocks.')) throw new Error('Unsupported field')
    return { stdout: '0, Basic, 1, 2048, 2020, 510\n' }
  }
  assert.equal((await readGPUs('/fake/nvidia-smi', run))[0].totalMiB, 2048)
  assert.deepEqual(await readGPUs(null, run), [])
  let calls = 0
  const timeout = async () => {
    calls++
    throw Object.assign(new Error('timeout'), { killed: true })
  }
  assert.deepEqual(await readGPUs('/fake/nvidia-smi', timeout), [])
  assert.equal(calls, 1)
})

test('Linux uses reclaimable RAM and caps it at the process memory limit', () => {
  const GiB = 1024 ** 3
  const info = 'MemTotal:  33554432 kB\nMemAvailable:   16777216 kB\n'
  assert.deepEqual(memorySnapshot(32 * GiB, GiB, info), { totalGiB: 32, freeGiB: 16 })
  assert.deepEqual(memorySnapshot(32 * GiB, GiB, info, 8 * GiB, 3 * GiB), { totalGiB: 8, freeGiB: 3 })
  assert.deepEqual(memorySnapshot(32 * GiB, GiB, ''), { totalGiB: 32, freeGiB: 1 })
  assert.deepEqual(memorySnapshot(8 * GiB, 0, info), { totalGiB: 8, freeGiB: 8 })
})

test('an empty installation has no bundled history or installed models', async (t) => {
  const base = await workspace(t)
  const runs = join(base, 'runs')
  assert.deepEqual(await history(runs), [])
  await mkdir(runs)
  assert.deepEqual(await history(runs), [])
  const inventory = await scanInventory(join(base, 'LocalAI'), true)
  assert.deepEqual(inventory, {
    models: [],
    inventory: [],
    inventoryError: false,
    inventoryTruncated: false,
  })
})

test('history validates actual saved runs, accepts a BOM and skips interrupted writes', async (t) => {
  const runs = await workspace(t)
  const measured = JSON.parse(await readFile(new URL('../Baseline.json', import.meta.url), 'utf8'))
  for (const [id, text] of [
    ['20251201', JSON.stringify(measured)],
    ['20251202', '\uFEFF' + JSON.stringify({ ...measured, id: 'spoofed' })],
    ['20251203', '{"rows":'],
    ['20251204', '{"rows":[]}'],
  ]) {
    await mkdir(join(runs, id))
    await writeFile(join(runs, id, 'result.json'), text)
  }
  assert.deepEqual(
    (await history(runs)).map((run) => run.id),
    ['20251202', '20251201'],
  )
})

test('inventory groups shards by directory, excludes projectors, and lists only runnable models', async (t) => {
  const base = await workspace(t)
  await mkdir(join(base, 'nested'))
  for (const name of [
    'one.gguf',
    'two.GGUF',
    'mmproj-model.gguf',
    'other.txt',
    'three.gguf.partial',
    'split-00002-of-00002.gguf',
    'nested/split-00002-of-00002.gguf',
    'nested/split-00001-of-00002.gguf',
  ])
    await writeFile(join(base, name), 'GGUF')
  await writeFile(join(base, 'empty.gguf'), '')
  const { inventory, models } = await scanInventory(base, true)
  assert.deepEqual(models, ['one.gguf', 'two.GGUF'])
  assert.equal(inventory.length, 5)
  assert.equal(inventory.find((m) => m.name === 'empty.gguf').complete, false)
  assert.equal(inventory.find((m) => m.path === 'split-00002-of-00002.gguf').complete, false)
  assert.deepEqual(
    inventory.find((m) => m.path.startsWith('nested/')),
    {
      name: 'split.gguf',
      path: 'nested/split-00001-of-00002.gguf',
      bytes: 8,
      fileBytes: [4, 4],
      expectedShards: 2,
      shards: 2,
      complete: true,
      benchmarkable: false,
    },
  )
  assert.deepEqual((await scanInventory(base, false)).models, [])
})

test('inventory never follows linked folders and stops at explicit enumeration limits', async (t) => {
  const base = await workspace(t)
  const root = join(base, 'models')
  const other = join(base, 'elsewhere')
  await mkdir(root)
  await mkdir(other)
  await writeFile(join(other, 'skip.gguf'), 'GGUF')
  const link = join(root, 'link')
  await symlink(other, link, process.platform === 'win32' ? 'junction' : 'dir')
  assert.deepEqual((await scanInventory(root, true)).inventory, [])
  assert.deepEqual((await scanInventory(link, true)).inventory, [])
  await mkdir(join(root, 'nested'))
  await writeFile(join(root, 'nested', 'another.gguf'), 'GGUF')
  for (const limit of [{ entries: 1 }, { directories: 1 }, { depth: 0 }])
    assert.equal((await scanInventory(root, true, limit)).inventoryTruncated, true)
})
