import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (name) => readFileSync(new URL('../docs/research/' + name, import.meta.url), 'utf8')
const study = JSON.parse(read('paired-summary.json'))
const page = read('paired-results.md')
const linux = JSON.parse(read('linux-summary.json'))
const clients = { opencode: 'OpenCode', aider: 'Aider' }
const seconds = (ms) => (ms / 1000).toFixed(1)

test('the reviewed public snapshot has no added fields or changed observations', () => {
  // Pin only the reviewed public fields. This cannot authenticate the original run.
  const digest = createHash('sha256').update(JSON.stringify(study)).digest('hex')
  assert.equal(digest, '5ce672211fcf2abe0d63e8c49a4110063a4b23fe321b118e1cc3a327891729c7')
})

test('the two environments have identical tasks, clients and budgets', () => {
  assert.deepEqual(linux.tasks, study.tasks)
  assert.deepEqual(linux.clients, study.clients)
  assert.deepEqual(linux.policy, study.policy)
  assert.equal(createHash('sha256').update(JSON.stringify(linux)).digest('hex'),
    '5462d865dd18614ca04ee982e5292ba1b8197bf701e5faad1ee4e94ed1e09e59')
  const recipe = readFileSync(new URL('../coding/variants.example.json', import.meta.url),'utf8')
  assert.equal(createHash('sha256').update(recipe.replaceAll('\r\n','\n')).digest('hex'), linux.gauge.recipeSha256)
  assert.deepEqual(JSON.parse(recipe).models,linux.models.map(({id,gpuLayers}) => ({id,gpuLayers})))
})

test('all 60 attempts reproduce the Windows table, including losses and repeated tasks', () => {
  checkTable(study, page, 6)
})

test('the Linux comparison counts every attempt and distinguishes missing grades', () => {
  const report = read('linux-repairs.md')
  checkTable(linux, report, 8)
  const trials = linux.results.flatMap(r => Object.values(r.attempts).flat())
  for (const [state,visible,hidden] of trials) {
    const ungraded = ['truncated','budget','syntaxError'].includes(state)
    assert.equal(visible === null,ungraded)
    assert.equal(hidden === null,ungraded)
  }
  const count = state => trials.filter(t => t[0] === state).length
  assert.ok(report.includes(`${count('budget')} ran out of budget, ${count('truncated')} were cut off and ${count('syntaxError')} returned`))
})

function checkTable(study, page, pairCount) {
  const rows = page.split(/\r?\n/).filter(line => /^\| (Qwen|Gemma)/.test(line))
  const seen = new Set()
  const expected = []
  let visiblePasses = 0
  let hiddenMisses = 0
  for (const { model, client, attempts } of study.results) {
    const file = study.models.find((m) => m.id === model)
    assert.ok(file && clients[client])
    seen.add(model + '/' + client)
    assert.deepEqual(Object.keys(attempts),study.tasks.map(t => t.id))
    const times = []
    let solved = 0
    let repeated = 0
    let lossMs = 0
    for (const task of study.tasks) {
      const rounds = attempts[task.id]
      assert.equal(rounds.length, 2)
      let passes = 0
      for (const [state, visible, hidden, ms] of rounds) {
        assert.ok(Number.isSafeInteger(ms) && ms > 0)
        for (const [n,max] of [[visible,task.public],[hidden,task.heldOut]]) {
          assert.ok(n === null || (Number.isSafeInteger(n) && n >= 0 && n <= max))
        }
        times.push(ms)
        if (visible === task.public) {
          visiblePasses++
          if (hidden < task.heldOut) hiddenMisses++
        }
        if (state === 'changed' && visible === task.public && hidden === task.heldOut) passes++
        else lossMs += ms
      }
      assert.notEqual(passes, 1, 'pass or loss differed between rounds')
      solved += passes
      if (passes === 2) repeated++
    }
    times.sort((a, b) => a - b)
    assert.equal(times.length, 10)
    const median = seconds((times[4] + times[5]) / 2)
    const total = seconds(times.reduce((a, b) => a + b, 0))
    expected.push(
      `| ${file.title} ${file.quant} | ${clients[client]} | ${repeated}/5 | ${solved}/10 | ${median} s | ${total} s |`,
    )
    if (model === 'q4-35' && client === 'opencode') {
      assert.ok(page.includes(`four misses cost ${seconds(lossMs)} seconds`))
    }
  }
  assert.equal(seen.size, pairCount)
  assert.equal(expected.length, pairCount)
  assert.deepEqual(rows.sort(), expected.sort())
  assert.ok(page.includes(`${hiddenMisses} of ${visiblePasses} attempts`))
}
