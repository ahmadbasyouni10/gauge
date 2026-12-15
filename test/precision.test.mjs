import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const raw = read('docs/research/precision.json')
const study = JSON.parse(raw)
const { setup, files, groups } = study
const page = read('docs/research/precision.md')
const { models } = JSON.parse(read('native/data/models.json'))
const included = groups.filter(g => g.use === 'comparison')
const retained = included.flatMap(g => g.runs)
const seconds = ms => (ms / 1000).toFixed(3) + ' s'
const gib = bytes => (bytes / 2 ** 30).toFixed(2) + ' GiB'
const median = (runs, key) => runs.map(r => r[key]).sort((a, b) => a - b)[1]

test('the reviewed export identifies three files at one revision and one Linux release', () => {
  // Pin the complete public text, including duplicate keys that JSON.parse would drop.
  assert.equal(createHash('sha256').update(raw).digest('hex'),
    'd287c0e95c6738ff193f42a1afb63924021e86a39d9c91eda779b0100a3de3a8')
  assert.equal(study.profile, 'release')
  assert.match(study.commit, /^[a-f0-9]{40}$/)
  assert.match(study.cliSha256, /^[a-f0-9]{64}$/)
  assert.deepEqual(files.map(f => f.id), ['q35-4', 'q35-4-q5_k_m', 'q35-4-q8_0'])
  assert.deepEqual(files.map(f => f.quant), ['Q4_K_M', 'Q5_K_M', 'Q8_0'])
  assert.equal(new Set(files.map(f => f.sha256)).size, 3)
  for (const file of files) {
    const match = models.filter(m => m.files.length === 1 && m.files[0].sha256 === file.sha256)
    assert.equal(match.length, 1)
    const [model] = match
    assert.deepEqual([model.title, model.repo, model.revision], [study.title, study.repo, study.revision])
    assert.deepEqual([model.id, model.quant, model.files[0].bytes], [file.id, file.quant, file.bytes])
    assert.equal(setup.requestedLayers, model.layers + 1)
  }
  assert.equal(setup.reportedLayers, setup.requestedLayers)
  assert.deepEqual([setup.method, setup.depth, setup.promptTokens, setup.output, setup.repeats],
    ['llama-server · writing v1', 0, 45, 128, 1])
  assert.deepEqual(setup.guestApps, [])
  const date = new Date(study.dateUtc).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'UTC' })
  for (const text of [date + ' UTC', study.commit.slice(0, 7), study.title, setup.environment, setup.build,
    gib(setup.guestRamBytes), setup.promptTokens + '-token prompt', 'generated ' + setup.output + ' tokens']) {
    assert.ok(page.includes(text), text)
  }
})

test('the whole first group stays exploratory and the replacement keeps the original order', () => {
  const order = groups.map(g => g.runs.map(r => files.find(f => f.id === r.model).quant[1]).join(''))
  assert.deepEqual(groups.map(g => g.context), [4096, 16384, 16384, 4096, 4096, 16384, 4096])
  assert.deepEqual(order, ['458', '854', '485', '584', '845', '548', '458'])
  assert.equal(groups[0].use, 'exploratory')
  assert.deepEqual(included, groups.slice(1))
  const all = groups.flatMap(g => g.runs)
  assert.equal(new Set(all.map(r => r.inputSha256)).size, 21)
  assert.equal(retained.length, 18)
  assert.ok(page.includes('All ' + retained.length + ' retained runs'))
  for (const [i, run] of all.entries()) {
    assert.match(run.inputSha256, /^[a-f0-9]{64}$/)
    assert.equal(new Date(run.atUtc).toISOString(), run.atUtc)
    assert.ok(run.atUtc.startsWith(study.dateUtc) && (!i || run.atUtc > all[i - 1].atUtc))
    assert.ok(Number.isFinite(run.tokensPerSecond) && run.tokensPerSecond > 0)
    for (const ms of [run.firstMs, run.loadMs, run.checkMs]) assert.ok(Number.isSafeInteger(ms) && ms > 0)
    // Both monotonic offsets are truncated before subtraction. The direct timer truncates once.
    assert.ok([0, 1].includes(run.firstFromOffsetsMs - run.firstMs))
    assert.ok(Number.isSafeInteger(run.vramRiseBytes) && run.vramRiseBytes > 0)
    assert.ok(Number.isSafeInteger(run.guestRamRiseBytes) && run.guestRamRiseBytes >= 0)
    assert.ok(run.vramRiseBytes <= setup.vramBytes && run.guestRamRiseBytes <= setup.guestRamBytes)
  }
})

test('all receipts stop on the second miss, leaving recall ungraded', () => {
  assert.equal(setup.checkLevel, 'deep')
  assert.deepEqual(study.checks, [
    'Chat follow-up', 'Follow instructions', 'Extract JSON',
    'Call a tool', 'Calculate totals', 'Find two records',
  ])
  for (const run of groups.flatMap(g => g.runs)) {
    assert.deepEqual(run.outcomes, ['pass', 'thirdInsteadOfFourth', 'pass', 'pass', 'bothCountsWrong', null])
    const passed = run.outcomes.filter(o => o === 'pass').length
    assert.deepEqual(study.commonVerdict, { grade: 'cooked', reason: 'failed', passed, expected: study.checks.length })
  }
})

function measurements(context, file) {
  const sets = included.filter(g => g.context === context)
  const positions = sets.map(g => g.runs.findIndex(r => r.model === file.id))
  assert.deepEqual(positions.sort(), [0, 1, 2])
  const runs = sets.flatMap(g => g.runs).filter(r => r.model === file.id)
  assert.equal(runs.length, 3)
  return runs
}

test('only the three retained runs per setting contribute to each median', () => {
  const rows = [
    '| File | Context limit | First token (s) | Writing | VRAM rise | Guest RAM rise | Check time |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ]
  for (const context of [4096, 16384]) {
    for (const file of files) {
      const runs = measurements(context, file)
      const delays = runs.map(r => r.firstMs)
      const low = (Math.min(...delays) / 1000).toFixed(3)
      const high = (Math.max(...delays) / 1000).toFixed(3)
      const range = low === high ? 'all three' : low + '–' + high
      const cells = [
        file.quant, context.toLocaleString('en-US'), (median(runs, 'firstMs') / 1000).toFixed(3) + ' (' + range + ')',
        median(runs, 'tokensPerSecond').toFixed(1) + ' tokens/s', gib(median(runs, 'vramRiseBytes')),
        gib(median(runs, 'guestRamRiseBytes')), seconds(median(runs, 'checkMs')),
      ]
      rows.push('| ' + cells.join(' | ') + ' |')
    }
  }
  assert.deepEqual(page.split(/\r?\n/).filter(line => line.startsWith('| ')), rows)
  const startup = retained.map(r => r.loadMs)
  assert.ok(page.includes(seconds(Math.min(...startup)) + ' to ' + seconds(Math.max(...startup))))
  for (const file of files) assert.ok(page.includes(file.quant + ' (' + gib(file.bytes) + ')'))
})

test('the first-token, generation and memory comparisons use unrounded measurements', () => {
  const small = files.map(file => measurements(4096, file))
  const large = files.map(file => measurements(16384, file))
  for (const sets of [small, large]) {
    const [q4, q5, q8] = sets.map(runs => median(runs, 'tokensPerSecond'))
    assert.ok(q4 > q5 && q4 > q8)
    const [first4, first5, first8] = sets.map(runs => median(runs, 'firstMs'))
    assert.ok(first8 < first4 && first8 < first5)
  }
  const slowest = runs => Math.max(...runs.map(r => r.firstMs))
  assert.ok(slowest(small[2]) > slowest(small[1]))
  assert.ok(page.includes(seconds(slowest(small[2])) + ' to deliver its first token'))
  const difference = key => median(small[0], key) - median(small[2], key)
  assert.ok(page.includes(gib(files[2].bytes - files[0].bytes) + ' more space'))
  assert.ok(page.includes(seconds(difference('firstMs')) + ' sooner'))
  assert.ok(page.includes(difference('tokensPerSecond').toFixed(1) + ' tokens/s lower'))
  const delta = large.map((runs, i) => median(runs, 'vramRiseBytes') - median(small[i], 'vramRiseBytes'))
  assert.ok(page.includes(gib(Math.min(...delta)) + ' to ' + gib(Math.max(...delta)) + ' higher'))
})
