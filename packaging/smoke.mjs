// Run the installed GUI before the installed CLI, using a fresh profile and a narrow search path.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const [installed, mode = '--smoke'] = process.argv.slice(2)
assert(installed && ['--smoke', '--smoke-test'].includes(mode), 'Expected an installed app path and smoke mode')
const windows = process.platform === 'win32'
const trial = mode === '--smoke-test'
assert(!trial || windows, 'The optional CPU download test is scoped to Windows')
const app = resolve(installed)
const cli = join(dirname(app), windows ? 'gauge.exe' : 'gauge')
const profile = mkdtempSync(join(tmpdir(), 'Gauge Ω '))
const env = { ...process.env, GAUGE_HOME: profile }
for (const key of Object.keys(env)) {
  if (/^(GAUGE_LIBRARY|PATH|NODE_.*|CARGO_.*|GITHUB_.*|ACTIONS_.*|RUNNER_.*)$/i.test(key)) delete env[key]
}
if (windows) {
  env.PATH = process.env.SystemRoot + '\\System32;' + process.env.SystemRoot
  env.WEBVIEW2_USER_DATA_FOLDER = join(profile, 'WebView2')
} else {
  env.PATH = '/usr/bin:/bin'
}

function launch(file, arg, timeout) {
  const child = spawnSync(file, [arg], {
    cwd: profile, env, timeout, killSignal: 'SIGKILL',
    stdio: ['ignore', file === cli ? 'pipe' : 'ignore', 'inherit'],
    encoding: 'utf8',
  })
  if (child.error) throw child.error
  assert.equal(child.status, 0, arg + ' failed, status ' + child.status + ', signal ' + child.signal)
  return child.stdout
}

const limit = trial ? 720_000 : 60_000
const start = performance.now()
launch(app, mode, limit)
const elapsed = Math.ceil(performance.now() - start)
assert(elapsed <= limit, 'Installed app exceeded its startup budget')
assert(statSync(join(profile, 'gauge.sqlite3')).size >= 512, 'GUI did not initialize SQLite')

const runs = JSON.parse(launch(cli, 'history', 30_000))
assert.equal(runs.length, trial ? 1 : 0, 'Unexpected number of measurements in the fresh profile')
if (trial) {
  const catalog = JSON.parse(readFileSync(new URL('../native/data/models.json', import.meta.url), 'utf8'))
  const model = catalog.models.find(m => m.id === 'q25-05')
  const [run] = runs
  assert.match(run.id, /^local-/)
  assert.equal(run.identity, model.files.map(f => f.sha256).join('.'))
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
} else {
  const h = JSON.parse(launch(cli, 'recommend', 30_000))
  assert(h.setup.model.id && h.indexed > 0 && h.machine.at > 0, 'CLI returned no recommendation')
  assert.equal(h.machine.busy, false, 'Busy machines cannot accept the offer')
  assert.equal(h.setup.blocked, null, 'Fresh install returned a blocked setup')
  assert(h.fits > 0, 'No available model on this computer')
}
const step = trial ? 'CPU test and saved result' : 'first recommendation'
const message = 'Installed ' + process.platform + ' ' + process.arch + ' · ' + step + ', launch through exit in ' + elapsed + ' ms'
console.log(message)
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n')
