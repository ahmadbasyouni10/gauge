import assert from 'node:assert/strict'
import { test } from 'node:test'
import { combine } from '../coding/review.mjs'
import { policy, remainingBudget, reviewPrompt } from '../coding/runner.mjs'
import sample from '../web/coding-sample.mjs'
import paired from '../web/review-sample.mjs'
import { reviewEffects, summarize, validateTrials } from '../web/coding-data.mjs'

const draft = sample.attempts.find((a) => a.client === 'aider' && a.model === 'gauge-q4')

test('saved review pairs retain the same starting drafts and reproduce matched changes', () => {
  const rows = summarize(validateTrials(paired))
  const { pairs, repaired, lost, extraMs } = reviewEffects(rows)
  assert.equal(pairs.length, 10)
  assert.deepEqual([repaired, lost, extraMs], [3, 0, 31213.5])
  assert.deepEqual(
    rows.map((r) => [r.solved, r.checks, r.medianMs]),
    [
      [8, 72, 47474],
      [5, 75, 16440.5],
    ],
  )
  for (const pair of pairs) {
    const baseline = sample.attempts.find(
      (a) =>
        a.client === 'aider' &&
        a.model === pair.draft.model &&
        a.round === pair.draft.round &&
        a.taskId === pair.draft.taskId,
    )
    const { visible, held, total, earned, solved, output, input, cached, ...raw } = pair.draft
    assert.deepEqual(raw, baseline)
  }
})
const review = { ...structuredClone(draft), client: 'opencode', wallMs: 16000 }
const report = () => ({
  ...sample,
  reviewPrompt,
  clients: [sample.clients.find((c) => c.id === 'aider'), { id: 'review', title: 'Draft plus review' }],
  models: sample.models.filter((m) => m.id === draft.model),
  tasks: sample.tasks.filter((t) => t.id === draft.taskId),
  rounds: 1,
  attempts: structuredClone(combine([draft], [review])),
})

test('the reviewer receives only what the draft left over', () => {
  assert.deepEqual(remainingBudget(), { tokens: 2048, calls: 8, ms: 180000 })
  const limits = remainingBudget(draft)
  assert.equal(limits.tokens, policy.tokens - draft.calls[0].output)
  assert.equal(limits.calls, policy.calls - 1)
  assert.equal(limits.ms, policy.seconds * 1000 - draft.wallMs)
  assert.throws(() => remainingBudget({ ...draft, wallMs: 180000 }))
  assert.throws(() => remainingBudget({ ...draft, calls: [{ output: 2048 }] }))
  assert.throws(() => remainingBudget({ ...draft, calls: Array(8).fill({ output: 1 }) }))
})

test('a review must match the draft, start cold and account for both stages', () => {
  const [a, b] = validateTrials(report()).attempts
  assert.equal(b.wallMs, a.wallMs + review.wallMs)
  assert.deepEqual(b.calls, [...a.calls, ...review.calls])
  for (const corrupt of [
    (row) => (row.reviewAt = 2),
    (row) => (row.calls[1].cached = 8),
    (row) => (row.calls[0] = { ...row.calls[0], output: 2 }),
    (row) => (row.wallMs = 1),
  ]) {
    const data = report()
    corrupt(data.attempts[1])
    assert.throws(() => validateTrials(data))
  }
  assert.throws(() => combine([a], [{ ...review, round: 2 }]))
  assert.throws(() => combine([a], [{ ...review, calls: [{ cached: 0, output: 2048 }] }]))
})

test('matched effects count gains and losses even when row ranking changes', () => {
  const data = report()
  const compare = () => reviewEffects(summarize(validateTrials(data)))
  assert.equal(compare().extraMs, 16000)
  assert.equal(compare().repaired, 0)
  data.attempts[1].hidden[0] = false
  assert.equal(compare().lost, 1)
  data.attempts[0].hidden[0] = false
  data.attempts[1].hidden[0] = true
  assert.equal(compare().repaired, 1)
  assert.equal(compare().lost, 0)
})
