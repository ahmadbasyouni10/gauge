import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const raw = read('docs/research/windows-checks.json')
const study = JSON.parse(raw)
const { files, checks } = study
const page = read('docs/research/windows-checks.md')
const linux = JSON.parse(read('docs/research/chat-summary.json'))
const { models } = JSON.parse(read('native/data/models.json'))
const fields = (value, names) => assert.deepEqual(Object.keys(value).sort(), names.split(/\s+/).sort())

test('only the reviewed fields and five installed Windows trials are public', () => {
  fields(study, `dateUtc environment commit cliSha256 build vramBytes cpu gpu threads context cache
    cpuExperts method depth output repeats checkLevel checks files`)
  assert.equal(files.length, 5)
  for (const key of ['inputSha256', 'modelSha256']) {
    assert.equal(new Set(files.map((f) => f[key])).size, files.length)
  }
  for (const f of files) {
    fields(f, `title quant modelSha256 atUtc inputSha256 requestedLayers reportedLayers promptTokens
      tokensPerSecond firstMs loadMs checkMs elapsedMs outcomes verdict`)
    assert.match(f.inputSha256, /^[a-f0-9]{64}$/)
    const model = models.find((m) => m.files.length === 1 && m.files[0].sha256 === f.modelSha256)
    assert.deepEqual([f.title, f.quant], [model.title, model.quant])
    assert.equal(f.requestedLayers, model.layers + 1)
    assert.equal(f.reportedLayers, f.requestedLayers)
    assert.ok(Number.isFinite(f.tokensPerSecond) && f.tokensPerSecond > 0)
    assert.equal(new Date(f.atUtc).toISOString().slice(0, 10), study.dateUtc)
    for (const ms of [f.firstMs, f.loadMs, f.checkMs, f.elapsedMs]) assert.ok(Number.isInteger(ms) && ms > 0)
    assert.ok(f.elapsedMs > f.loadMs + f.firstMs + f.checkMs)
  }
  // Pin the complete reviewed text, including any duplicate keys JSON.parse could hide.
  assert.equal(createHash('sha256').update(raw).digest('hex'),
    'becee4bee809768ee8f32fd35ad475654c525b89517578ce669592092e55579c')
})

test('the Windows table follows the loader, timing and first eligible Deep stop', () => {
  assert.equal(study.checkLevel, 'deep')
  assert.deepEqual(checks, linux.checks)
  const date = new Date(study.dateUtc).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'UTC' })
  assert.ok(page.includes(`${date} UTC`))
  assert.ok(page.includes(study.commit.slice(0, 7)) && page.includes(study.build))
  assert.ok(page.includes(`over ${study.output} tokens`))
  const fastest = files.reduce((a, b) => a.tokensPerSecond > b.tokensPerSecond ? a : b)
  assert.ok(page.includes(`${fastest.title} wrote fastest at ${fastest.tokensPerSecond.toFixed(1)} tokens/s`))
  const rows = files.map((f) => {
    const peer = linux.files.find((other) => other.modelSha256 === f.modelSha256)
    assert.equal(f.promptTokens, peer.promptTokens)
    for (const run of peer.runs) assert.deepEqual(f.outcomes, run.outcomes)
    const attempted = f.outcomes.findIndex((outcome) => outcome === null)
    const misses = f.outcomes.flatMap((outcome, i) => outcome && outcome !== 'pass' ? [checks[i]] : [])
    assert.equal(misses.length, 2)
    assert.ok(attempted >= 3 && attempted < checks.length)
    assert.equal(checks[attempted - 1], misses.at(-1))
    assert.ok(f.outcomes.slice(attempted).every((outcome) => outcome === null))
    const passed = attempted - misses.length
    assert.deepEqual(f.verdict, { grade: 'cooked', reason: 'failed', passed, expected: 6 })
    const cells = [
      `${f.title} ${f.quant}`, `${f.reportedLayers}/${f.requestedLayers}`,
      `${f.tokensPerSecond.toFixed(1)} tokens/s`, `${(f.checkMs / 1000).toFixed(3)} s`,
      `${passed}/${attempted}`, misses.join(', '),
    ]
    return '| ' + cells.join(' | ') + ' |'
  })
  assert.deepEqual(page.split(/\r?\n/).filter((line) => line.startsWith('| ')).slice(2), rows)
})
