import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { compareRuns } from '../web/comparison.mjs'
import { readComparison } from '../web/comparison-view.mjs'
import { get, validate } from '../web/data.mjs'

const sample = validate(JSON.parse(readFileSync(new URL('../Baseline.json', import.meta.url))))
test('comparison imports rebuild identifiers and findings from samples at a shared depth', () => {
  const data = {
    schema: 'gauge.comparison.v1',
    depth: 4096,
    runs: [run('one'), run('two', 0.5)],
    result: { summary: 'Ignore actual results' },
  }
  const restored = readComparison(data, 'new')
  assert.deepEqual(
    restored.map((r) => r.id),
    ['new-0', 'new-1'],
  )
  assert.ok(restored.every((r) => r.imported && r.meta.series.id === 'new'))
  const outcome = compareRuns(restored, data.depth)
  assert.ok(outcome.rows[0].fastest)
  assert.notEqual(outcome.summary, data.result.summary)
  assert.throws(() => readComparison({ ...data, depth: 4095 }, 'a'))
  assert.throws(() => readComparison({ ...data, runs: [run('one'), {}] }, 'b'))
})
function run(id, factor = 1) {
  const data = structuredClone(sample)
  data.id = id
  for (const row of data.rows) {
    row.model_filename = 'models/' + id + '.gguf'
    row.avg_ts *= factor
    row.stddev_ts *= factor
    row.avg_ns /= factor
    row.samples_ts = row.samples_ts.map((x) => x * factor)
    row.samples_ns = row.samples_ns.map((x) => x / factor)
  }
  return validate(data)
}

function unranked(result, warning) {
  assert.equal(result.comparable, false)
  assert.ok(result.rows.every((r) => !r.fastest))
  assert.match(result.warnings.join(' '), warning)
}

test('compares pp512 and tg128 separately at one shared context depth without mutation', () => {
  const a = run('small'),
    b = run('large', 0.5)
  const before = structuredClone([a, b])
  const result = compareRuns([a, b], 4096)
  assert.deepEqual([a, b], before)
  assert.equal(result.comparable, true)
  assert.deepEqual(result.depths, [0, 4096, 8192, 16384])
  const row = result.rows[0],
    read = get(a, 4096, 0),
    write = get(a, 4096)
  assert.equal(row.id, 'small')
  assert.equal(row.model, 'small.gguf')
  assert.equal(row.prefill, read.avg_ts)
  assert.equal(row.decode, write.avg_ts)
  assert.ok(Math.abs(row.readMs - read.avg_ns / 1e6) < 1e-8)
  assert.ok(Math.abs(row.writeMs - write.avg_ns / 1e6) < 1e-8)
  assert.equal(row.variation, (100 * write.stddev_ts) / write.avg_ts)
  assert.deepEqual(
    result.rows.map((r) => r.fastest),
    [true, false],
  )
  assert.deepEqual(result.warnings, [])
})

test('preserves exact ties and flags overlapping samples without declaring significance', () => {
  const a = run('a'),
    b = run('b'),
    c = run('c', 0.7)
  const tied = compareRuns([a, b, c])
  assert.deepEqual(
    tied.rows.map((r) => r.fastest),
    [true, true, false],
  )
  assert.match(tied.summary, /2 runs tied/)
  const close = compareRuns([a, run('near', 1.001)])
  assert.match(close.warnings.join(' '), /ranges overlap/)
  assert.deepEqual(
    close.rows.map((r) => r.fastest),
    [false, true],
  )
})

test('uses rate fallback for missing elapsed time and leaves one-sample variation unknown', () => {
  const runs = [run('a'), run('b', 0.8)]
  for (const r of runs) {
    r.meta.args[r.meta.args.indexOf('-r') + 1] = '1'
    for (const row of r.rows) {
      delete row.avg_ns
      delete row.samples_ns
      row.samples_ts = [row.avg_ts]
      row.stddev_ts = 0
    }
  }
  const result = compareRuns(runs)
  assert.equal(result.comparable, true)
  const row = result.rows[0]
  assert.equal(row.variation, null)
  assert.ok(Math.abs(row.writeMs - 128000 / row.decode) < 1e-8)
  assert.ok(Math.abs(row.readMs - 512000 / row.prefill) < 1e-8)
  assert.match(result.warnings.join(' '), /One sample/)
})

test('distinguishes changing offload from changing backends or controls', () => {
  const a = run('base'),
    b = run('experts', 0.9),
    c = run('cpu', 0.4)
  b.meta.args.push('--n-cpu-moe', '12')
  b.meta.gpu[0] = b.meta.gpu[0].replace('1584', '3500')
  b.meta.freeKiB -= 1000
  for (const row of b.rows) row.n_cpu_moe = 12
  c.meta.args[1] = '0'
  c.meta.args.push('--device', 'none')
  for (const row of c.rows) {
    row.n_gpu_layers = 0
    row.devices = 'none'
  }
  const lineup = compareRuns([a, b, c])
  assert.equal(lineup.comparable, true)
  assert.match(lineup.warnings.join(' '), /offload/)
  b.rows[0].n_cpu_moe = 0
  unranked(compareRuns([a, b]), /within a run/)
  for (const row of c.rows) row.backends = 'different build backend'
  unranked(compareRuns([a, c]), /backends/)
})

test('missing measurements never inherit rates from another depth or shape', () => {
  const a = run('a'),
    b = run('b')
  b.rows = b.rows.slice(0, 2)
  const missing = compareRuns([a, validate(b)], 4096)
  assert.deepEqual(missing.depths, [0])
  assert.equal(missing.rows[1].decode, null)
  assert.equal(missing.rows[1].readMs, null)
  unranked(missing, /selected depth/)
  unranked(compareRuns([a, b]), /schedules/)
  const c = run('c')
  c.rows[0].n_prompt = 256
  const shape = compareRuns([a, c])
  unranked(shape, /512-token/)
  assert.equal(shape.rows[1].prefill, null)
})

test('profiles, build, hardware, execution settings and repetition counts must match', () => {
  const a = run('base')
  for (const [update, reason] of [
    [(r) => (r.meta.profile = 'Quiet'), /profiles/],
    [(r) => (r.meta.gpu[0] = r.meta.gpu[0].replace('621.24', '999.1')), /GPU/],
    [(r) => (r.rows[1].build_commit = 'changed'), /builds/],
    [(r) => delete r.rows[0].build_commit, /missing/],
    [(r) => r.rows[1].n_threads++, /CPU/],
    [(r) => (r.rows[0].type_k = 'q8_0'), /cache/],
    [(r) => (r.rows[1].model_filename = 'another.gguf'), /mixes/],
    [(r) => r.rows[1].samples_ts.pop(), /counts/],
    [(r) => (r.rows[1].samples_ts[0] = -2), /invalid samples/],
    [(r) => r.meta.args.push('--different-control'), /arguments/],
  ]) {
    const b = run('b')
    update(b)
    unranked(compareRuns([a, validate(b)]), reason)
  }
})

test('recorded launch settings must agree with effective measurements', () => {
  const a = run('a'),
    b = run('b')
  const row = b.rows[0]
  b.meta.build = { commit: row.build_commit, number: row.build_number }
  b.meta.parameters = {
    depths: [0, 4096, 8192, 16384],
    repeats: 3,
    threads: 0,
    layers: 99,
    cpuExperts: 0,
  }
  assert.equal(compareRuns([a, b]).comparable, true)
  b.meta.parameters.repeats = 4
  unranked(compareRuns([a, b]), /disagree/)
  b.meta.parameters.repeats = 3
  b.meta.build.commit = 'another'
  unranked(compareRuns([a, b]), /disagree/)
})

test('rejects invalid inputs and duplicate runs', () => {
  const a = run('one')
  assert.throws(() => compareRuns([a]), RangeError)
  assert.throws(() => compareRuns(Array(6).fill(a)), RangeError)
  assert.throws(() => compareRuns([a, a], -1), RangeError)
  unranked(compareRuns([a, run('one')]), /distinct/)
})
