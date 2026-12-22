// Run the installed GUI before the installed CLI, using a fresh profile and a narrow search path.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkSavedTrial, freshDispatch, installedBuild } from './installed-cpu.mjs'

const [installed, mode = '--smoke', shortcut, launcher] = process.argv.slice(2)
assert(installed && ['--smoke', '--smoke-explore', '--smoke-test'].includes(mode), 'Expected an installed app path and smoke mode')
const windows = process.platform === 'win32'
const explore = mode === '--smoke-explore'
const trial = mode === '--smoke-test'
const installedTrial = trial && process.env.GAUGE_INSTALLED_CPU_TEST === 'true'
const automatic = trial && process.env.GAUGE_DEFAULT_TEST === 'true'
const bundled = trial && windows && process.env.GAUGE_CPU_SHA256
const hostedTrial = trial && (installedTrial || process.env.GITHUB_ACTIONS === 'true')
if (hostedTrial) {
  freshDispatch(process.env)
  assert(!installedTrial || !automatic, 'Select only one trial size')
  if (windows) assert(shortcut && bundled, 'Only the installed shortcut may start a hosted trial')
}
if (automatic) assert(bundled, 'The first-choice test requires the packaged CPU engine')
assert(!trial || windows || installedTrial, 'Use the manual installed CPU workflow for this host')
const catalog = trial && JSON.parse(readFileSync(new URL('../native/data/models.json', import.meta.url), 'utf8'))
const small = trial && catalog.models.find(m => m.id === 'q25-05')
const expectedBuild = hostedTrial && !automatic
  ? installedBuild(process.platform + '-' + process.arch, process.env, small, shortcut)
  : bundled && 'b13171-win-static-' + bundled
if (shortcut !== undefined) {
  assert(shortcut && windows && !explore && process.env.RUNNER_ENVIRONMENT === 'github-hosted',
    'Expected a Start menu shortcut on the disposable Windows runner')
  assert(launcher && isAbsolute(launcher) && basename(launcher).toLowerCase() === 'pwsh.exe',
    'Expected the absolute path of the shortcut test host')
  if (trial) assert(bundled, 'The Start menu trial requires the packaged CPU engine')
}
const app = resolve(installed)
const cli = join(dirname(app), windows ? 'gauge.exe' : 'gauge')
// Windows can supply TEMP with an 8.3 alias. Issue the same full path the
// shortcut host and the restricted PowerShell process will each verify.
const temporary = windows ? realpathSync.native(tmpdir()) : tmpdir()
const profile = mkdtempSync(join(temporary, 'Gauge Ω '))
const env = { ...process.env }
for (const key of Object.keys(env)) {
  if (/^(GAUGE|WEBVIEW2|HF|NODE|CARGO|GITHUB|ACTIONS|RUNNER)_/i.test(key) ||
      /^(PATH|OLLAMA_MODELS|HUGGINGFACE_HUB_CACHE)$/i.test(key)) delete env[key]
}
env.GAUGE_HOME = profile
env.GAUGE_RECORD_FIRST_OFFER = '1'
if (windows) {
  env.PATH = process.env.SystemRoot + '\\System32;' + process.env.SystemRoot
  env.WEBVIEW2_USER_DATA_FOLDER = join(profile, 'WebView2')
  if (bundled) {
    assert.match(bundled, /^[a-f0-9]{64}$/)
    env.GAUGE_USE_BUNDLED_CPU = '1'
  }
} else {
  env.PATH = '/usr/bin:/bin'
}

function launch(file, arg, timeout, expected = 0) {
  const child = spawnSync(file, Array.isArray(arg) ? arg : [arg], {
    cwd: profile, env, timeout, killSignal: 'SIGKILL', windowsHide: file !== app,
    stdio: ['ignore', file === cli ? 'pipe' : 'ignore', 'inherit'],
    encoding: 'utf8',
  })
  if (child.error) throw child.error
  const step = Array.isArray(arg) ? file === cli ? arg.join(' ') : 'Start menu launch' : arg
  assert.equal(child.status, expected, step + ' failed, status ' + child.status + ', signal ' + child.signal)
  return child.stdout
}

const limit = trial ? 720_000 : 60_000
const action = automatic ? '--smoke-default' : mode
const launchedAt = Date.now()
const start = performance.now()
if (shortcut) {
  const helper = fileURLToPath(new URL('./windows/launch-shortcut.ps1', import.meta.url))
  launch(launcher, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-File', helper,
    '-Shortcut', shortcut, '-App', app, '-Mode', action.slice(2)], limit)
} else {
  launch(app, action, limit)
}
const elapsed = Math.ceil(performance.now() - start)
assert(elapsed <= limit, 'Installed app exceeded its startup budget')
const ready = Number(readFileSync(join(profile, 'first-offer-ms'), 'ascii')) - launchedAt
assert(Number.isSafeInteger(ready) && ready >= 0 && ready <= 60_000 && ready <= elapsed + 100,
  'Expected a visible test action within 60 seconds in this launch')
const database = join(profile, 'gauge.sqlite3')
assert(statSync(database).size >= 512, 'GUI did not initialize SQLite')

const { version } = JSON.parse(readFileSync(new URL('../desktop/src-tauri/tauri.conf.json', import.meta.url), 'utf8'))
assert.equal(launch(cli, '--version', 30_000).trimEnd(), 'gauge ' + version,
  'Installed CLI does not match the desktop release')
const runs = JSON.parse(launch(cli, 'history', 30_000))
assert.equal(runs.length, trial ? 1 : 0, 'Unexpected number of measurements in the fresh profile')
const page = JSON.parse(launch(cli, ['history', '--page'], 30_000))
assert.deepEqual(page.runs, runs, 'The desktop history page and recent measurements disagree')
assert.equal(page.next, null)
assert.equal(page.skipped, 0)
let proof
if (trial) {
  const [run] = runs
  const model = automatic ? catalog.models.find(m => m.files.map(f => f.sha256).join('.') === run.identity) : small
  assert(model, 'The trial did not use the expected catalog file')
  assert.equal(page.reviewable[run.id],model.id,'History lost the file that just ran')
  if (expectedBuild) assert.equal(run.build, expectedBuild)
  if (automatic || shortcut || installedTrial) {
    let bytes = 0
    for (const file of model.files) {
      const path = join(profile,'models',model.id,file.name)
      assert.equal(statSync(path).size,file.bytes)
      const digest = createHash('sha256')
      for await (const part of createReadStream(path)) digest.update(part)
      assert.equal(digest.digest('hex'),file.sha256)
      bytes += file.bytes
    }
    assert(bytes > 0 && bytes <= 6_000_000_000)
    const label = automatic ? 'First CPU choice' : 'Small CPU trial'
    console.log(label + ' · ' + model.title + ' ' + model.quant + ' · ' + bytes + ' bytes')
  }
  assert.match(run.id, /^local-/)
  assert.equal(run.identity, model.files.map(f => f.sha256).join('.'))
  assert.equal(run.title, model.title)
  assert.equal(run.quant, model.quant)
  assert.equal(run.backend, 'cpu')
  assert.equal(run.layers, 0)
  assert(run.prompt > 0 && run.output === 128 && run.prefill > 0 && run.decode > 0)
  assert.equal(run.checkLevel, 'quick')
  assert(run.checkMs > 0)
  assert.deepEqual(run.checks.map(check => check.name), ['Chat follow-up', 'Follow instructions', 'Extract JSON'])
  assert(run.checks.every(check => typeof check.passed === 'boolean' && check.detail.length > 0))
  const passed = run.checks.filter(check => check.passed).length
  assert.equal(run.verdict.passed, passed)
  assert.equal(run.verdict.expected, 3)
  const expected = passed < 3 || run.decode < 3 ? 'cooked'
    : run.decode >= 15 && run.firstMs != null && run.firstMs <= 2000 ? 'cooking' : 'simmering'
  assert.equal(run.verdict.grade, expected)
  if (passed < 3) assert.equal(run.verdict.reason, 'failed')
  if (hostedTrial) {
    if (!windows) assert(statSync(join(profile, 'runtimes', expectedBuild, 'llama-server')).isFile())
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(database, { readOnly: true })
    try { checkSavedTrial(db, run) } finally { db.close() }
    const route = automatic ? 'Auto' : 'Auto → Explore → Home'
    proof = `${route} · ${model.id} · ${model.files.reduce((n,f)=>n+f.bytes,0)} bytes verified · ${expectedBuild} · CPU · ` +
      `${run.output} tokens · ${passed}/3 Quick checks passed · displayed and saved (${expected})`
  }
} else if (explore) {
  for (const dir of ['models', 'runtimes']) {
    assert(!existsSync(join(profile, dir)), 'Offline Explore created a ' + dir + ' directory')
  }
} else {
  const h = JSON.parse(launch(cli, 'recommend', 30_000))
  assert(h.setup.model.id && h.indexed > 0 && h.machine.at > 0, 'CLI returned no recommendation')
  assert.equal(h.machine.busy, false, 'Busy machines cannot accept the offer')
  assert.equal(h.setup.blocked, null, 'Fresh install returned a blocked setup')
  assert(h.fits > 0, 'No available model on this computer')
}
if (windows && mode === '--smoke' && process.env.GAUGE_CPU_SHA256) {
  // Check the actual installed payload with both compiled pins. A passing
  // hash in the installer record alone could mask a stale desktop build.
  for (const file of [app,cli]) launch(file,'--check-cpu-package',30_000)
  if (process.env.RUNNER_ENVIRONMENT === 'github-hosted') {
    // Only modify a disposable test fixture. Never tamper with the install.
    const fixture = mkdtempSync(join(profile,'pin-check-'))
    const bins = ['gauge-desktop.exe','gauge.exe'].map(name => {
      const target = join(fixture, name)
      copyFileSync(join(dirname(app),name),target)
      return target
    })
    for (const bin of bins) launch(bin,'--check-cpu-package',30_000,19)
    const dir = join(fixture,'cpu')
    mkdirSync(dir)
    writeFileSync(join(dir,'llama-server.exe'),'invalid test file',{flag:'wx'})
    for (const bin of bins) launch(bin,'--check-cpu-package',30_000,19)
  }
}

const step = proof ?? (automatic ? 'default CPU choice and saved result' : trial ? 'CPU test and saved result'
  : explore ? 'offline Explore selection and fresh Home quote' : 'first recommendation')
const message = 'Installed Gauge ' + version + ' on ' + process.platform + ' ' + process.arch +
  (shortcut ? ' via Start menu' : '') + ' · ' + step +
  ', first offer in ' + ready + ' ms, launch through exit in ' + elapsed + ' ms'
console.log(message)
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n')
