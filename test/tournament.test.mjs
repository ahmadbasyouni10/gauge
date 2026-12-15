import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareVariants } from '../web/planner.mjs'
import { pareto, planTrials } from '../web/tournament.mjs'
import sample from '../web/coding-sample.mjs'

function model(name, sizes, local = false) {
  return {
    id: local ? name : 'demo/' + name + '-GGUF',
    local,
    config: {
      model_type: 'llama',
      num_hidden_layers: 16,
      num_key_value_heads: 4,
      head_dim: 64,
      max_position_embeddings: 8192,
    },
    variants: Object.entries(sizes).map(([quant, gb]) => ({
      name: name + '-' + quant,
      quant,
      bytes: Math.round(gb * 1e9),
    })),
  }
}
const compare = (...sources) => compareVariants(sources, { gpuGiB: 16, context: 4096 })
const names = (plan) => plan.picks.map(({ row }) => row.variant.name)

test('keeps the preferred format when possible and steps down to preserve a comparison', () => {
  const rows = compare(model('Coder', { Q4_K_M: 6, Q3_K_S: 3 }), model('Mica', { Q4_K_M: 4 }))
  const before = structuredClone(rows)
  const tight = planTrials(rows, { downloadGB: 7 })
  assert.deepEqual(names(tight), ['Coder-Q3_K_S', 'Mica-Q4_K_M'])
  assert.equal(tight.downloadGB, 7)
  assert.deepEqual(names(planTrials(rows, { downloadGB: 10 })), ['Coder-Q4_K_M', 'Mica-Q4_K_M'])
  assert.deepEqual(names(planTrials(rows)), ['Coder-Q4_K_M', 'Mica-Q4_K_M', 'Coder-Q3_K_S'])
  assert.deepEqual(rows, before)
})

test('local baseline costs zero, including at the exact byte boundary', () => {
  const rows = compare(
    model('Opal', { Q4_K_M: 4 }, true),
    model('Opal', { Q4_K_M: 4, Q8_0: 6.000000001 }),
    model('Coder', { Q4_K_M: 3 }),
  )
  assert.deepEqual(names(planTrials(rows, { downloadGB: 0 })), ['Opal-Q4_K_M'])
  const short = planTrials(rows, { downloadGB: 9 })
  assert.deepEqual(names(short), ['Opal-Q4_K_M', 'Coder-Q4_K_M'])
  const full = planTrials(rows, { downloadGB: 9.000000001 })
  assert.equal(full.downloadGB, 9.000000001)
  assert.deepEqual(names(full), ['Opal-Q4_K_M', 'Coder-Q4_K_M', 'Opal-Q8_0'])
  assert.equal(full.picks[2].reason, 'Compare with Q4_K_M')
  assert.equal(full.eligible, 4)
  assert.equal(planTrials(rows, { limit: 0 }).downloadGB, 0)
})

test('deduplicates complete artifact hashes across publishers and checks every shard', () => {
  const pair = (name, hash, local) => {
    const source = model(name, { Q4_K_M: 2 }, local)
    source.variants[0].files = ['a', hash].map((c) => ({ sha256: c.repeat(64), bytes: 1e9 }))
    return source
  }
  const rows = compare(pair('Coder', 'b'), pair('OnDisk', 'B', true), pair('Other', 'c'))
  const result = planTrials(rows)
  assert.deepEqual(names(result), ['OnDisk-Q4_K_M', 'Other-Q4_K_M'])
  assert.equal(result.eligible, 2)
  assert.equal(result.downloadGB, 2)
})

test('shared filenames do not imply shared weights across publishers or revisions', () => {
  const source = (id, revision, sizes) => ({ ...model('model', sizes), id, revision })
  const rows = compare(
    source('lab/small', 'a'.repeat(40), { Q4_K_M: 3 }),
    source('lab/large', 'b'.repeat(40), { Q4_K_M: 6 }),
    source('lab/large', 'c'.repeat(40), { Q8_0: 11 }),
  )
  const result = planTrials(rows)
  assert.equal(result.picks.length, 3)
  assert.equal(new Set(result.picks.map((p) => p.family)).size, 3)
  assert.ok(result.picks.every((p) => !p.reason.startsWith('Compare with')))
})

test('ambiguous local matches remain separate from both remote snapshots', () => {
  const local = model('Opal', { Q4_K_M: 4 }, true)
  const remote = model('Opal', { Q4_K_M: 4 })
  const rows = compare(local, remote, { ...remote, id: 'other/opal' })
  const result = planTrials(rows)
  assert.equal(result.picks.length, 3)
  assert.equal(result.downloadGB, 8)
  assert.match(result.picks[0].reason, /verify source/)
  assert.equal(planTrials(rows, { downloadGB: 0 }).picks.length, 1)
})

test('varies nominal width while holding the recipe and placement steady when possible', () => {
  const rows = compare(
    model('A', {
      Q4_K_M: 5.68,
      IQ4_XS: 5.3,
      IQ4_NL: 5.45,
      Q5_K_S: 6.3,
      Q5_K_M: 6.55,
      'UD-IQ2_XXS': 3.2,
      Q3_K_M: 4.67,
      Q6_K: 7.5,
      Q8_0: 9.53,
    }),
  )
  const result = planTrials(rows)
  assert.deepEqual(names(result), ['A-Q4_K_M', 'A-Q5_K_M', 'A-Q3_K_M'])
  assert.deepEqual(result, planTrials(rows))
  const tight = planTrials(rows, { downloadGB: 14 })
  assert.equal(tight.picks.length, 3)
  assert.ok(tight.downloadGB <= 14)
})

test('shows offload changes when a second width crosses the GPU budget', () => {
  const choices = model('A', { Q4_K_M: 4, IQ4_XS: 3.9, Q8_0: 8 })
  const rows = compareVariants([choices], { gpuGiB: 6, ramGiB: 16, context: 4096 })
  const result = planTrials(rows, { limit: 2 })
  assert.deepEqual(names(result), ['A-Q4_K_M', 'A-Q8_0'])
  assert.match(result.picks[1].reason, /GPU → Hybrid/)
  const small = planTrials(rows, { limit: 2, downloadGB: 7.9 })
  assert.deepEqual(names(small), ['A-Q4_K_M', 'A-IQ4_XS'])
})

test('unknown sizes, restricted access and oversized weights stay out of trials', () => {
  const rows = compare(
    model('Huge', { Q4_K_M: 42 }),
    { ...model('Gated', { Q4_K_M: 2 }), gated: true },
    model('Empty', { Q4_K_M: 0 }),
  )
  assert.deepEqual(planTrials(rows), { picks: [], eligible: 0, review: 2, excluded: 1, downloadGB: 0 })
  for (const limit of [-1, 0.5, Infinity, NaN])
    assert.throws(() => planTrials(rows, { limit }), RangeError)
  for (const downloadGB of [-1, '3', NaN])
    assert.throws(() => planTrials(rows, { downloadGB }), RangeError)
})

test('matches exhaustive family and trial coverage across budgets without enumerating in the planner', () => {
  const rows = compare(
    model('A', { Q4_K_M: 8, Q3_K_S: 2, Q8_0: 11 }),
    model('B', { Q4_K_M: 5, Q3_K_M: 3 }),
    model('C', { Q4_K_M: 7 }),
    model('D', { Q4_K_M: 4 }, true),
  )
  const combinations = Array.from({ length: 2 ** rows.length }, (_, bits) => {
    const subset = rows.filter((_, i) => bits & (1 << i))
    return {
      cost: subset.reduce((n, row) => n + row.download, 0),
      families: new Set(subset.map((r) => r.source.id)).size,
      size: subset.length,
    }
  }).sort((a, b) => b.families - a.families || b.size - a.size)
  for (let limit = 1; limit <= rows.length; limit++) {
    for (let downloadGB = 0; downloadGB <= 36; downloadGB++) {
      const best = combinations.find((c) => c.size <= limit && c.cost <= downloadGB)
      const result = planTrials(rows, { limit, downloadGB })
      assert.equal(new Set(result.picks.map((p) => p.family)).size, best.families)
      assert.equal(result.picks.length, best.size)
      assert.equal(
        result.downloadGB,
        result.picks.reduce((n, p) => n + p.downloadGB, 0),
      )
      assert.ok(result.downloadGB <= downloadGB)
    }
  }
})

function fixture() {
  const task = {
    id: 'case',
    title: 'Case',
    kind: 'test',
    prompt: 'Edit',
    fingerprint: 'v1',
    before: { a: 'before' },
    tests: { public: ['ok'], hidden: ['ok'] },
  }
  const models = ['fast', 'small', 'slow', 'wrong'].map((id) => ({ id, title: id }))
  return {
    schema: 'gauge.coding.v1',
    tasks: [task],
    rounds: 1,
    models,
    clients: [{ id: 'cli', title: 'CLI' }],
    policy: { tokens: 50, seconds: 10, calls: 1 },
    attempts: models.map(({ id }, i) => ({
      model: id,
      client: 'cli',
      taskId: task.id,
      fingerprint: task.fingerprint,
      round: 1,
      wallMs: [200, 300, 400, 100][i],
      status: 'complete',
      public: [true],
      hidden: [id !== 'wrong'],
      edits: { a: 'after' },
      calls: [{ input: 2, output: [30, 15, 30, 1][i], ms: 10, cached: 0, tools: [] }],
    })),
  }
}

test('keeps non-dominated tradeoffs and exact ties only among the top solve counts', () => {
  const report = fixture()
  assert.deepEqual(
    pareto(report).frontier.map((r) => r.model.id),
    ['fast', 'small'],
  )
  report.attempts[2].wallMs = 200
  assert.deepEqual(
    pareto(report).frontier.map((r) => r.model.id),
    ['fast', 'slow', 'small'],
  )
  assert.deepEqual(
    pareto(sample).frontier.map((r) => r.solved),
    [6],
  )
})

test('withholds a recommendation on missing cells, failed trials or inconsistent tasks', () => {
  const report = fixture()
  const row = report.attempts.pop()
  assert.deepEqual(pareto(report).frontier, [])
  report.attempts.push(row)
  for (const attempt of report.attempts) attempt.status = 'timeout'
  assert.deepEqual(pareto(report).frontier, [])
  assert.throws(() => pareto(report, 'case', 2), RangeError)
  assert.throws(() => pareto(report, 'absent'), RangeError)
  row.fingerprint = 'v2'
  assert.throws(() => pareto(report), /Task versions differ/)
})
