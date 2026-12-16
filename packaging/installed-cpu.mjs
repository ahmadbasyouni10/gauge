import assert from 'node:assert/strict'

// Check the catalog embedded by this build before the GUI can accept a transfer.
export function freshDispatch(env) {
  assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch')
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1', 'Do not repeat a model download on a rerun')
}

export function installedBuild(host, env, model, shortcut) {
  freshDispatch(env)
  assert.notEqual(env.GAUGE_DEFAULT_TEST, 'true', 'The larger Windows trial needs a separate dispatch')
  assert.equal(model?.id, 'q25-05')
  assert.equal(model.title, 'Qwen2.5 0.5B')
  assert.equal(model.quant, 'Q4_K_M')
  assert.equal(model.files.length, 1)
  assert.equal(model.files[0].bytes, 397_808_192)
  assert.equal(model.files[0].sha256, '6eb923e7d26e9cea28811e1a8e852009b21242fb157b26149d3b188f3a8c8653')
  if (host === 'win32-x64') {
    assert(shortcut, 'Use only the current-user Windows shortcut for the trial')
    assert.match(env.GAUGE_CPU_SHA256, /^[a-f0-9]{64}$/)
    return 'b13171-win-static-' + env.GAUGE_CPU_SHA256
  }
  if (host === 'linux-x64') return 'b13171-linux-cpu'
  // CPU and Metal share this archive. The saved placement is checked separately.
  if (host === 'darwin-arm64') return 'b13171-macos-metal-arm64'
  assert.fail('Unexpected host for the installed CPU trial')
}

// History skips damaged rows and derives the verdict at read time. Check the
// stored measurement independently, without printing the private payload.
export function checkSavedTrial(db, run) {
  assert.equal(run.method, 'llama-server · writing v1')
  assert.equal(run.repeats, 1)
  assert.equal(run.depth, 0)
  assert.equal(run.gpu, '')
  if (run.reportedLayers != null) assert.equal(run.reportedLayers, 0)
  assert.equal(run.id, `local-${run.at}-${run.identity.slice(0, 12)}`)
  assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok')
  const rows = db.prepare('SELECT id, identity, recorded_at, payload FROM measurements LIMIT 2').all()
  assert.equal(rows.length, 1, 'Expected exactly one saved measurement')
  const [row] = rows
  assert.equal(row.id, run.id)
  assert.equal(row.identity, run.identity)
  assert.equal(row.recorded_at, run.at)
  const saved = JSON.parse(row.payload)
  assert(!Object.hasOwn(saved, 'verdict'), 'A saved grade could mask a change in scoring')
  for (const key of ['id', 'identity', 'at', 'title', 'quant', 'method', 'build', 'backend', 'layers',
    'prompt', 'output', 'firstMs', 'checkMs', 'checkLevel', 'checks']) {
    assert.deepEqual(saved[key], run[key], 'Saved measurement disagrees with the CLI on ' + key)
  }
  for (const key of ['prefill', 'decode']) {
    const rate = saved[key]
    assert(rate > 0 && Math.abs(rate-run[key]) <= rate * 4 * Number.EPSILON, 'Unexpected saved ' + key)
  }
}
