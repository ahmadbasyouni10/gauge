import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const study = JSON.parse(read('docs/research/chat-summary.json'))
const page = read('docs/research/chat-results.md')
const { models } = JSON.parse(read('native/data/models.json'))
const { files, checks } = study
const gib = (bytes) => (bytes / 2 ** 30).toFixed(2)

test('the reviewed public fields and five single-file identities match', () => {
  const digest = createHash('sha256').update(JSON.stringify(study)).digest('hex')
  assert.equal(digest, 'c23c0ab6642b2c8f24ff73805b94196d5ccdb4314207fe2716a60786e5928582')
  assert.equal(new Set(files.map((file) => file.modelSha256)).size, 5)
  const runs = files.flatMap((file) => file.runs)
  assert.equal(runs.length, 7)
  assert.equal(new Set(runs.map((run) => run.inputSha256)).size, runs.length)
  for (const file of files) {
    const matches = models.filter((m) => m.files.some((f) => f.sha256 === file.modelSha256))
    assert.equal(matches.length, 1)
    const [model] = matches
    assert.equal(model.files.length, 1)
    assert.equal(file.title, model.title)
    assert.equal(file.quant, model.quant)
    assert.equal(file.filename, model.files[0].name)
    assert.equal(file.bytes, model.files[0].bytes)
    assert.equal(file.requestedLayers, model.layers + 1)
    assert.equal(file.reportedLayers, file.requestedLayers)
    assert.ok(file.promptTokens > 0 && file.promptTokens + study.output <= study.context)
  }
})

test('all seven trials stopped at the first eligible miss and left retrieval ungraded', () => {
  assert.equal(study.checkLevel, 'deep')
  assert.deepEqual(checks, [
    'Chat follow-up', 'Follow instructions', 'Extract JSON',
    'Call a tool', 'Calculate totals', 'Find two records',
  ])
  const missesByCheck = {
    'Follow instructions': ['wordsOrFormat'],
    'Extract JSON': ['invalidObject'],
    'Call a tool': ['toolCallCount'],
    'Calculate totals': ['wrongCount', 'invalidObject'],
  }
  const rows = []
  for (const file of files) {
    const label = `${file.title} ${file.quant}`
    const latest = file.runs.at(-1)
    for (const run of file.runs) {
      const { outcomes, tokensPerSecond, checkMs } = run
      assert.match(run.inputSha256, /^[a-f0-9]{64}$/)
      assert.equal(new Date(run.atUtc).toISOString().slice(0, 10), study.dateUtc)
      assert.ok(tokensPerSecond > 0 && run.firstMs > 0 && checkMs > 0)
      assert.equal(outcomes.length, checks.length)
      let attempted = 0
      const misses = []
      for (const [i, outcome] of outcomes.entries()) {
        if (attempted >= 3 && misses.length >= 2) {
          assert.equal(outcome, null)
          continue
        }
        attempted++
        if (outcome === 'pass') continue
        assert.ok(missesByCheck[checks[i]]?.includes(outcome))
        misses.push(checks[i])
      }
      assert.equal(misses.length, 2)
      assert.equal(outcomes.at(-1), null)
      const passed = attempted - misses.length
      assert.deepEqual(run.verdict, { grade: 'cooked', reason: 'failed', passed, expected: checks.length })
      const speed = `${tokensPerSecond.toFixed(1)} tokens/s`
      if (run !== latest) {
        assert.ok(run.atUtc < latest.atUtc)
        assert.deepEqual(outcomes, latest.outcomes)
        assert.ok(page.includes(`${label} wrote ${speed}`))
        continue
      }
      const cells = [
        label, gib(file.bytes) + ' GiB', speed, (checkMs / 1000).toFixed(3) + ' s',
        `${passed}/${attempted}`, misses.join(', '),
      ]
      rows.push('| ' + cells.join(' | ') + ' |')
    }
  }
  assert.deepEqual(page.split(/\r?\n/).filter((line) => line.startsWith('| ')).slice(2), rows)
})

test('the fastest sample and the cost of the second 9B file match the comparison', () => {
  const prompts = files.map((file) => file.promptTokens)
  assert.ok(page.includes(`prompt took ${Math.min(...prompts)} to ${Math.max(...prompts)} tokens`))
  assert.ok(page.includes(`generated ${study.output} tokens`))
  assert.ok(page.includes(study.build) && page.includes(study.environment))
  const fastest = Math.max(...files.flatMap((file) => file.runs.map((r) => r.tokensPerSecond)))
  const [small, q4, q5] = files.filter((file) => file.title.startsWith('Qwen3.5'))
  assert.equal(small.runs[0].tokensPerSecond, fastest)
  assert.ok(page.includes(`${small.title} wrote fastest at ${fastest.toFixed(1)} tokens/s`))
  assert.ok(page.includes(`${q5.quant} file took ${gib(q5.bytes - q4.bytes)} GiB more space than ${q4.quant}`))
  assert.deepEqual(small.runs[0].outcomes, q4.runs[0].outcomes)
  assert.deepEqual(small.runs[0].outcomes, q5.runs[0].outcomes)
  assert.equal(small.runs[0].outcomes[4], 'wrongCount')
  assert.equal(files.find((f) => f.title === 'Gemma 4 E4B').runs[0].outcomes[4], 'invalidObject')
  assert.ok(files.find((f) => f.title === 'Qwen2.5 Coder 7B').runs.every((r) => r.outcomes[4] === null))
})
