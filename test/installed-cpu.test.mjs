import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { checkSavedTrial, freshDispatch, installedBuild } from '../packaging/installed-cpu.mjs'

const { models } = JSON.parse(readFileSync(new URL('../native/data/models.json', import.meta.url)))
const small = models.find(m => m.id === 'q25-05')
const env = { RUNNER_ENVIRONMENT: 'github-hosted', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ATTEMPT: '1' }

test('the three installed trials require their pinned builds and a single Windows shortcut', () => {
  const win = { ...env, GAUGE_CPU_SHA256: 'a'.repeat(64) }
  assert.equal(installedBuild('win32-x64', win, small, 'Gauge.lnk'), 'b13171-win-static-' + win.GAUGE_CPU_SHA256)
  assert.equal(installedBuild('linux-x64', env, small), 'b13171-linux-cpu')
  assert.equal(installedBuild('darwin-arm64', env, small), 'b13171-macos-metal-arm64')
  assert.throws(() => installedBuild('darwin-x64', env, small))
  assert.throws(() => installedBuild('win32-x64', win, small))
  assert.throws(() => installedBuild('win32-x64', env, small, 'Gauge.lnk'))
})

test('refuse reruns, competing defaults and a changed catalog before opening the GUI', () => {
  const larger = { ...env, GAUGE_DEFAULT_TEST:'true' }
  freshDispatch(larger)
  assert.throws(() => freshDispatch({ ...larger, GITHUB_RUN_ATTEMPT:'2' }))
  assert.throws(() => installedBuild('linux-x64', env, { ...small, quant:'Q8_0' }))
  for (const change of [{ GITHUB_EVENT_NAME: 'push' }, { RUNNER_ENVIRONMENT: 'self-hosted' },
    { GITHUB_RUN_ATTEMPT: '2' }, { GAUGE_DEFAULT_TEST: 'true' }]) {
    assert.throws(() => installedBuild('linux-x64', { ...env, ...change }, small))
  }
  const [file] = small.files
  for (const files of [[file, file], [{ ...file, bytes: file.bytes + 1 }], [{ ...file, sha256: '0'.repeat(64) }]]) {
    assert.throws(() => installedBuild('linux-x64', env, { ...small, files }))
  }
})

test('the saved measurement must match history even if the CLI skips a broken row', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE measurements (id TEXT PRIMARY KEY, recorded_at INTEGER, identity TEXT, payload TEXT)')
  const insert = db.prepare('INSERT INTO measurements VALUES (?, ?, ?, ?)')
  const identity = small.files[0].sha256
  const run = {
    id: 'local-1-' + identity.slice(0, 12), identity, at: 1, method: 'llama-server · writing v1',
    build: 'b13171-linux-cpu', backend: 'cpu', layers: 0, gpu: '', depth: 0, repeats: 1,
    prompt: 2, output: 128, prefill: 147.2, decode: 26.91, checkMs: 18, firstMs: 21,
    checkLevel: 'quick', checks: [{ name: 'Fixture', passed: false }],
  }
  insert.run(run.id, run.at, identity, JSON.stringify(run))
  checkSavedTrial(db, run)
  for (const change of [{ output: 127 }, { build: 'different' }, { checks: [] }, { reportedLayers: 1 },
    { firstMs: 22 }, { checkMs: 11 }, { decode: 26.92 }, { prefill: 147.1 }]) {
    assert.throws(() => checkSavedTrial(db, { ...run, ...change }))
  }
  insert.run('other', 2, identity, 'broken')
  assert.throws(() => checkSavedTrial(db, run), /exactly one/)
})
