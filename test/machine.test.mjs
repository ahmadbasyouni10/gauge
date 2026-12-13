import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectMachine } from '../web/machine.mjs'
const snapshot = (machine) => ({
  schema: 'gauge.machine.v1',
  machine: {
    platform: 'linux',
    arch: 'x86_64',
    unix_seconds: 1700000000,
    total_kib: 33554432,
    available_kib: 16777216,
    ...machine,
  },
})
test('machine snapshots keep device memory separate and preserve unknowns', () => {
  const cards = [
    { name: 'A', used_mib: 300, total_mib: 8192 },
    { name: 'B', used_mib: 512, total_mib: 16384 },
  ]
  const result = inspectMachine(snapshot({ nvidia: cards }))
  assert.equal(result.ram, 16)
  assert.equal(result.devices.length, 2)
  assert.equal(result.devices[1].free, 15.5)
  assert.equal(inspectMachine(snapshot({ available_kib: null })).ram, null)
  assert.deepEqual(inspectMachine(snapshot({ nvidia: null })).devices, [])
})
test('rejects unrelated files and impossible measurements', () => {
  for (const data of [
    {},
    snapshot({ available_kib: 1e10 }),
    snapshot({ unix_seconds: NaN }),
    snapshot({ nvidia: [{ name: 'GPU', used_mib: 4096, total_mib: 1024 }] }),
  ])
    assert.throws(() => inspectMachine(data))
})
