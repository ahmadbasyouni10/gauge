import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const study = JSON.parse(read('docs/research/chat-summary.json'))
const debugRaw = read('docs/research/chat-debug.json')
const debug = JSON.parse(debugRaw)
const report = read('docs/research/chat-results.md')
const [page, debugPage] = report.split(/^## Debug build /m)
const { models } = JSON.parse(read('native/data/models.json'))
const { files, checks } = study
const gib = (bytes) => (bytes / 2 ** 30).toFixed(2)

function checkFiles({ files, output, context }, fileCount, runCount) {
  assert.equal(files.length, fileCount)
  assert.equal(new Set(files.map((file) => file.modelSha256)).size, fileCount)
  const runs = files.flatMap((file) => file.runs)
  assert.equal(runs.length, runCount)
  assert.equal(new Set(runs.map((run) => run.inputSha256)).size, runs.length)
  for (const file of files) {
    assert.ok(file.runs.length > 0)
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
    assert.ok(file.promptTokens > 0 && file.promptTokens + output <= context)
  }
}

test('the reviewed public fields and five single-file identities match', () => {
  const digest = createHash('sha256').update(JSON.stringify(study)).digest('hex')
  assert.equal(digest, 'c23c0ab6642b2c8f24ff73805b94196d5ccdb4314207fe2716a60786e5928582')
  checkFiles(study, 5, 7)
})

test('all seven trials stopped at the first eligible miss and left retrieval ungraded', () => {
  assert.equal(study.checkLevel, 'deep')
  assert.deepEqual(checks, [
    'Chat follow-up', 'Follow instructions', 'Extract JSON',
    'Call a tool', 'Calculate totals', 'Find two records',
  ])
  checkTrials(study, page, {
    'Follow instructions': ['wordsOrFormat'],
    'Extract JSON': ['invalidObject'],
    'Call a tool': ['toolCallCount'],
    'Calculate totals': ['wrongCount', 'invalidObject'],
  }, [2, 2, 2, 2, 2])
})

function checkTrials({ files, checks, dateUtc }, page, missesByCheck, missesPerFile) {
  const rows = []
  for (const [index, file] of files.entries()) {
    const label = `${file.title} ${file.quant}`
    const latest = file.runs.at(-1)
    for (const run of file.runs) {
      const { outcomes, tokensPerSecond, checkMs } = run
      assert.match(run.inputSha256, /^[a-f0-9]{64}$/)
      assert.equal(new Date(run.atUtc).toISOString().slice(0, 10), dateUtc)
      assert.ok(Number.isFinite(tokensPerSecond) && tokensPerSecond > 0)
      assert.ok([run.firstMs, checkMs].every((ms) => Number.isSafeInteger(ms) && ms > 0))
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
      assert.equal(misses.length, missesPerFile[index])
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
  assert.deepEqual(page.split(/\r?\n/).filter((line) => line.startsWith('| ')), [
    '| Model file | Size | Writing | Check time | Passed / attempted | Missed checks |',
    '| --- | ---: | ---: | ---: | ---: | --- |',
    ...rows,
  ])
}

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

test('the four debug trials have separate, reviewed inputs and match the Linux setup', () => {
  // Pin the complete public file, including any duplicate keys hidden by JSON.parse.
  assert.equal(createHash('sha256').update(debugRaw).digest('hex'),
    '9b03d54270a9ecdf6346a546e358dfc34094d660999cc8fa9d82046d84149cf8')
  assert.equal(debug.profile, 'debug')
  assert.match(debug.commit, /^[a-f0-9]{40}$/)
  assert.match(debug.cliSha256, /^[a-f0-9]{64}$/)
  assert.deepEqual(debug.guestApps, [])
  for (const key of ['dateUtc', 'environment', 'cpu', 'gpu', 'build', 'threads', 'context', 'cache',
    'cpuExperts', 'method', 'depth', 'output', 'repeats', 'checkLevel', 'checks']) {
    assert.deepEqual(debug[key], study[key], key)
  }
  checkFiles(debug, 4, 4)
  const prior = new Set(files.flatMap((file) => file.runs.map((r) => r.inputSha256)))
  for (const file of debug.files) {
    const [run] = file.runs
    assert.ok(!prior.has(run.inputSha256))
    assert.ok(Number.isSafeInteger(run.loadMs) && run.loadMs > 0)
  }
  assert.ok(report.includes('(chat-debug.json)') && report.includes('(chat-summary.json)'))
  assert.ok(debugPage.includes(debug.commit.slice(0, 7)))
  assert.ok(debugPage.includes(debug.build) && debugPage.includes(debug.environment))
  const date = new Date(debug.dateUtc).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'UTC' })
  assert.ok(debugPage.includes(`${date} UTC`))
})

test('the debug table includes three misses when the first three checks all failed', () => {
  checkTrials(debug, debugPage, {
    'Chat follow-up': ['shelfOrFormat'],
    'Follow instructions': ['wordsOrFormat'],
    'Extract JSON': ['invalidObject', 'correctValuesInCodeBlock'],
    'Call a tool': ['messageInsteadOfCall'],
  }, [3, 2, 2, 3])
  const [granite, smol, ministral, phi] = debug.files
  assert.ok(debugPage.includes(`Granite wrote ${granite.runs[0].tokensPerSecond.toFixed(1)} tokens/s`))
  assert.equal(granite.runs[0].outcomes[2], 'invalidObject')
  for (const file of [smol, ministral, phi]) {
    assert.equal(file.runs[0].outcomes[2], 'correctValuesInCodeBlock')
  }
  assert.equal(smol.runs[0].outcomes[3], 'messageInsteadOfCall')
  for (const file of [granite, ministral, phi]) assert.equal(file.runs[0].outcomes[3], null)
  assert.ok(debug.files.every((file) => file.runs[0].outcomes[4] === null))
  assert.ok(debugPage.includes(`${ministral.runs[0].atUtc.slice(11, 19)} UTC`))
  const prompts = debug.files.map((file) => file.promptTokens)
  assert.ok(debugPage.includes(`prompt took ${Math.min(...prompts)} to ${Math.max(...prompts)} tokens`))
  assert.ok(debugPage.includes(`generated ${debug.output} tokens`))
})
