import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const raw = read('native/data/rigs.json')
const rigs = JSON.parse(raw)
const { models } = JSON.parse(read('native/data/models.json'))
const study = JSON.parse(read('docs/research/windows-checks.json'))

function fields(value, names) {
  assert.deepEqual(Object.keys(value).sort(), names.split(/\s+/).sort())
}

function day(value) {
  assert.match(value, /^\d{4}-\d\d-\d\d$/)
  assert.equal(new Date(value).toISOString().slice(0, 10), value)
}

test('public reports use only reviewed fields and exact catalog file identities', () => {
  // JSON.parse would silently discard an earlier copy of a repeated field.
  assert.equal(raw.replace(/\s/g, ''), JSON.stringify(rigs).replace(/\s/g, ''))
  fields(rigs, 'schema asOf reports')
  assert.equal(rigs.schema, 1)
  day(rigs.asOf)
  assert.ok(Array.isArray(rigs.reports))
  for (const entry of rigs.reports) {
    fields(entry, 'source report')
    assert.ok(['project', 'community'].includes(entry.source))
    const r = entry.report
    fields(r, `schema day model identity build hardware threads context layers cpuExperts cache
      prompt output decodeMilli firstMs level checks`)
    assert.equal(r.schema, 1)
    day(r.day)
    assert.ok(r.day <= rigs.asOf)
    const model = models.find((m) => m.id === r.model)
    assert.ok(model, r.model)
    assert.match(r.identity, /^[a-f0-9]{64}(?:\.[a-f0-9]{64})*$/)
    assert.equal(r.identity, model.files.map((file) => file.sha256).join('.'))
    fields(r.hardware, 'family pool memoryGiB')
    assert.ok(['graphics', 'shared', 'system'].includes(r.hardware.pool))
    for (const text of [r.hardware.family, r.build, r.cache, r.level]) assert.equal(typeof text, 'string')
    for (const n of [r.threads, r.context, r.layers, r.cpuExperts, r.prompt, r.output, r.decodeMilli]) {
      assert.ok(Number.isSafeInteger(n))
    }
    for (const n of [r.hardware.memoryGiB, r.firstMs]) assert.ok(n === null || Number.isSafeInteger(n))
    assert.ok(Array.isArray(r.checks) && r.checks.every((pass) => typeof pass === 'boolean'))
  }
})

test('each project report is one published Windows trial with skipped checks omitted', () => {
  const project = rigs.reports.filter((entry) => entry.source === 'project')
  assert.equal(study.files.length, 5)
  assert.equal(project.length, study.files.length)
  // A later review may remove the last community report.
  assert.ok(rigs.asOf >= study.dateUtc)
  assert.ok(rigs.asOf <= new Date().toISOString().slice(0, 10))
  for (const f of study.files) {
    const model = models.find((m) => m.files.length === 1 && m.files[0].sha256 === f.modelSha256)
    assert.ok(model, f.modelSha256)
    assert.deepEqual([model.title, model.quant], [f.title, f.quant])
    const matches = project.filter(({ report }) => report.identity === f.modelSha256)
    assert.equal(matches.length, 1, model.id)
    const attempted = f.outcomes.filter((outcome) => outcome !== null)
    assert.deepEqual(f.outcomes.slice(0, attempted.length), attempted)
    assert.equal(f.outcomes.length, study.checks.length)
    assert.deepEqual(matches[0].report, {
      schema: 1,
      day: new Date(f.atUtc).toISOString().slice(0, 10),
      model: model.id,
      identity: f.modelSha256,
      build: study.build,
      hardware: {
        family: study.gpu.replace(/^NVIDIA /, ''),
        pool: 'graphics',
        memoryGiB: study.vramBytes / 2 ** 30,
      },
      threads: study.threads,
      context: study.context,
      layers: f.reportedLayers,
      cpuExperts: study.cpuExperts,
      cache: study.cache,
      prompt: f.promptTokens,
      output: study.output,
      decodeMilli: Math.round(f.tokensPerSecond * 1000),
      firstMs: f.firstMs,
      level: study.checkLevel,
      checks: attempted.map((outcome) => outcome === 'pass'),
    })
  }
})
