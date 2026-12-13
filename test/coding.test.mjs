import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { constrain, telemetry } from '../coding/runner.mjs'
import { plan, engineFlags } from '../coding/study.mjs'
import { readTap, manifest } from '../coding/pack.mjs'
import { withinBudget, validateTrials, summarize, median, workload } from '../web/coding-data.mjs'
import { lineDiff } from '../web/coding.mjs'
import sample from '../web/coding-sample.mjs'
import regression from '../web/transfer-sample.mjs'

test('time per solve includes lost attempts and the breakdown needs complete timings', () => {
  const [first, , , last] = summarize(sample)
  const w = workload(first)
  assert.equal(w.input, 166128)
  assert.equal(w.cached, 120450)
  assert.equal(w.fresh, 45678)
  assert.equal(w.perSolve, 348997 / 6)
  assert.equal(w.requests, 36)
  assert.equal(Math.round(w.timed.read + w.timed.write + w.timed.other), first.wall)
  assert.equal(workload(last).perSolve, null)
  assert.equal(workload(last).limits, 6)
  first.attempts = structuredClone(first.attempts)
  first.attempts[0].calls[0].readMs = null
  assert.equal(workload(first).timed, null)
  first.attempts[0].calls[0].readMs = first.wall
  assert.equal(workload(first).timed, null)
})

test('bundled reports keep the two workloads separate and reproduce the published scores', () => {
  const main = summarize(validateTrials(sample))
  const project = summarize(validateTrials(regression))
  for (const rows of [main, project]) {
    assert.equal(rows.length, 4)
    assert.ok(rows.every((row) => row.complete))
    for (const row of rows) {
      assert.ok(row.attempts.every((a) => a.calls[0].cached === 0))
    }
  }
  assert.deepEqual(
    main.map((r) => [r.solved, r.checks, r.held]),
    [
      [6, 76, 52],
      [5, 75, 49],
      [0, 58, 35],
      [0, 14, 8],
    ],
  )
  assert.deepEqual(
    withinBudget(main, 20).map((r) => r.onTime),
    [0, 3, 0, 0],
  )
  assert.deepEqual(
    withinBudget(main, 30).map((r) => r.onTime),
    [6, 5, 0, 0],
  )
  assert.deepEqual(
    project.map((r) => [r.solved, r.checks]),
    [
      [2, 22],
      [0, 20],
      [0, 4],
      [0, 6],
    ],
  )
  assert.ok(project[1].attempts.every((a) => a.hidden[0] === false && a.earned === 10))
})

const base = JSON.parse(readFileSync(new URL('../coding/study.example.json', import.meta.url), 'utf8'))
test('reverses blocks, tasks and client pair order between rounds', () => {
  const { blocks } = plan(base)
  assert.deepEqual(
    blocks.map((b) => b.model.id),
    ['9b', 'q4', 'q4', '9b'],
  )
  assert.equal(blocks.flatMap((b) => b.attempts).length, 40)
  for (const block of blocks.slice(0, 2)) {
    const reverse = blocks.find((b) => b.round === 2 && b.model.id === block.model.id)
    assert.deepEqual(block.attempts, reverse.attempts.toReversed())
  }
  const even = plan({ ...base, tasks: ['pages', 'pool'] })
  assert.equal(even.blocks[0].attempts[0].client, 'opencode')
  assert.equal(even.blocks[3].attempts.find((r) => r.taskId === 'pages').client, 'aider')
})
test('reject bad model labels, duplicate tasks, context, rounds and injection in cache', () => {
  for (const patch of [
    { tasks: ['all'] },
    { tasks: Array.from({ length: 80 }, (_, i) => 'job' + i), rounds: 10 },
    { models: [...base.models, ...base.models] },
    { clients: ['other'] },
    { tasks: ['lru', 'lru'] },
    { tasks: ['../tasks'] },
    { rounds: 0 },
    { context: 200 },
    { models: [{ ...base.models[0], gpuLayers: '-1' }] },
  ])
    assert.throws(() => plan({ ...base, ...patch }))
  assert.throws(() => engineFlags(plan(base), { cache: '--host' }))
})
test('applies one generation budget including tool calls without accepting client overrides', () => {
  const req = {
    model: 'test',
    messages: [],
    temperature: 1,
    max_tokens: 9999,
    stream: true,
    id_slot: 1,
    cache_prompt: true,
    tools: ['read'],
  }
  const cold = constrain(req, 'test', 91, true)
  assert.equal(cold.max_tokens, 91)
  assert.equal(cold.temperature, 0)
  assert.equal(cold.cache_prompt, false)
  assert.equal(cold.id_slot, 0)
  assert.equal(cold.stream_options.include_usage, true)
  assert.deepEqual(cold.tools, ['read'])
  assert.equal(constrain(req, 'test', 7, false).cache_prompt, true)
  assert.throws(() => constrain(req, 'elsewhere', 4, true))
})
test('accounts for streaming tools and an independent final usage frame', () => {
  const usage = { prompt_tokens: 75, completion_tokens: 8 }
  const timings = { cache_n: 41, prompt_ms: 15, predicted_ms: 21 }
  const frames = [
    { choices: [{ delta: { tool_calls: [{ function: { name: 'read' } }] } }] },
    { choices: [{ finish_reason: 'tool_calls' }], timings },
    { choices: [], usage },
  ]
  const stats = telemetry(
    frames.map((r) => 'data: ' + JSON.stringify(r)).join('\r\n\r\n') + '\r\ndata: [DONE]',
    true,
  )
  assert.deepEqual(stats, {
    input: 75,
    output: 8,
    cached: 41,
    readMs: 15,
    writeMs: 21,
    tools: ['read'],
    finish: 'tool_calls',
  })
  assert.equal(telemetry(JSON.stringify({ usage, timings }), false).readMs, 15)
})
test('a syntax error never counts as a one-test assignment', () => {
  assert.throws(() => readTap('ok 1 - a\nnot ok 1 - a\n', ['a']), /Duplicate/)
  assert.deepEqual(readTap('not ok 1 - public.mjs\n1..1', ['a', 'b']), [null, null])
  assert.deepEqual(readTap('ok 1 - a\nnot ok 2 - b\n', ['a', 'b']), [true, false])
})
test('bundled task inputs and graders match their recorded fingerprints', async () => {
  await assert.rejects(manifest('../test'), /Invalid task/)
  for (const task of [...sample.tasks, ...regression.tasks]) {
    assert.deepEqual(await manifest(task.id), task)
  }
})
test('matrix validates the task fingerprint and rejects duplicate and warm starts', () => {
  assert.equal(validateTrials(sample), sample)
  for (const edit of [
    (r) => r.attempts.push(r.attempts[0]),
    (r) => (r.attempts[0].fingerprint = 'other'),
    (r) => (r.attempts[0].wallMs = r.policy.seconds * 1000 + 1),
    (r) => (r.attempts[0].calls[0].readMs = -7),
    (r) => (r.attempts[0].calls[0].writeMs = '120'),
    (r) => (r.attempts[0].calls[0].cached = 1),
    (r) => r.attempts[0].hidden.pop(),
    (r) => (r.attempts[0].edits['unknown.mjs'] = 'bogus'),
    (r) => (r.attempts[0].calls[0].output = 2049),
  ]) {
    const other = structuredClone(sample)
    edit(other)
    assert.throws(() => validateTrials(other))
  }
})
test('median includes failures in latency, no partial or duplicate full credit', () => {
  assert.equal(median([5, 10, 20, 91]), 15)
  assert.equal(median([]), null)
  const first = structuredClone(sample.attempts[0])
  first.public.fill(true)
  first.hidden.fill(true)
  const second = { ...first, round: 2, status: 'budget', wallMs: first.wallMs + 1000 }
  const rows = summarize({ ...sample, attempts: [first, second] }, first.taskId)
  const found = rows.find((r) => r.attempts.length)
  assert.equal(found.solved, 1)
  assert.equal(found.reliable, 0)
  assert.equal(found.medianMs, first.wallMs + 500)
  assert.equal(found.checks, first.public.length + first.hidden.length)
})
test('bounded line alignment preserves additions, deletions and unchanged lines', () => {
  const lines = lineDiff('a\r\nb\r\nc\n', 'a\nB\nc\n')
  assert.deepEqual(lines, [
    ['same', 'a'],
    ['del', 'b'],
    ['add', 'B'],
    ['same', 'c'],
  ])
  assert.equal(lineDiff('a\n'.repeat(5000), 'a\n'.repeat(5000))[0][0], 'file')
})
test('only complete solutions delivered before the user deadline count', () => {
  const rows = [
    {
      attempts: [
        { solved: false, wallMs: 2 },
        { solved: true, wallMs: 20000 },
        { solved: true, wallMs: 20001 },
      ],
    },
  ]
  assert.equal(withinBudget(rows, 20)[0].onTime, 1)
  assert.equal(withinBudget(rows, 19)[0].onTime, 0)
  assert.equal(withinBudget(rows, 21)[0].onTime, 2)
})
