import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (name) => readFileSync(new URL('../docs/research/' + name, import.meta.url), 'utf8')
const study = JSON.parse(read('paired-summary.json'))
const page = read('paired-results.md')
const clients = { opencode: 'OpenCode', aider: 'Aider' }
const seconds = (ms) => (ms / 1000).toFixed(1)

test('the reviewed public snapshot has no added fields or changed observations', () => {
  // Pin only the reviewed public fields. This cannot authenticate the original run.
  const digest = createHash('sha256').update(JSON.stringify(study)).digest('hex')
  assert.equal(digest, '5ce672211fcf2abe0d63e8c49a4110063a4b23fe321b118e1cc3a327891729c7')
})

test('all 60 attempts reproduce the table, including losses and repeated tasks', () => {
  const rows = page.split(/\r?\n/).filter((line) => line.startsWith('| Qwen'))
  const expected = []
  let visiblePasses = 0
  let hiddenMisses = 0
  for (const { model, client, attempts } of study.results) {
    const file = study.models.find((m) => m.id === model)
    const times = []
    let solved = 0
    let repeated = 0
    let lossMs = 0
    for (const task of study.tasks) {
      const rounds = attempts[task.id]
      assert.equal(rounds.length, 2)
      let passes = 0
      for (const [state, visible, hidden, ms] of rounds) {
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
  assert.equal(expected.length, 6)
  assert.deepEqual(rows.sort(), expected.sort())
  assert.ok(page.includes(`${hiddenMisses} of ${visiblePasses} attempts`))
})
