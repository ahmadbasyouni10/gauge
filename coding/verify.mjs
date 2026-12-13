import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile, copyFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import sample from '../web/coding-sample.mjs'
import regression from '../web/transfer-sample.mjs'
import review from '../web/review-sample.mjs'
import { validateTrials, score } from '../web/coding-data.mjs'
import { manifest, readTap } from './pack.mjs'
import { grade } from './runner.mjs'

// Only the reviewed examples shipped in this checkout may run. Imported reports remain data.
if (process.argv.length !== 2) throw Error('This verifier takes no arguments.')
if (!process.env.GAUGE_TOOLS) throw Error('Set GAUGE_TOOLS as described in coding/INSTALL.md.')
const runs = resolve(import.meta.dirname, '../runs')
await mkdir(runs, { recursive: true })
const dir = await mkdtemp(join(runs, 'verify-'))
let graded = 0,
  skipped = 0,
  correct = 0,
  checks = 0
for (const data of [sample, regression, review]) {
  const report = validateTrials(data)
  for (const task of report.tasks) {
    assert.deepEqual(await manifest(task.id), task, 'Task contents or tests have changed')
    const root = join(import.meta.dirname, 'tasks', task.id)
    for (const row of report.attempts.filter((a) => a.taskId === task.id)) {
      if (report === review && row.client === 'aider') {
        const saved = sample.attempts.find(
          (a) =>
            a.taskId === row.taskId &&
            a.round === row.round &&
            a.model === row.model &&
            a.client === row.client,
        )
        assert.deepEqual(row, saved)
        continue
      }
      if (row.status !== 'complete') {
        assert.equal(score(row, task).earned, 0)
        skipped++
        continue
      }
      const name = [task.id, row.model, row.client, row.round].join('-')
      const job = join(dir, name)
      await mkdir(job)
      for (const file of task.editable) {
        const original = await readFile(join(root, 'fixture', file), 'utf8')
        await writeFile(join(job, file), row.edits[file] ?? original, { flag: 'wx' })
      }
      await copyFile(join(root, 'fixture/public.mjs'), join(job, 'public.mjs'))
      await copyFile(join(root, 'hidden.mjs'), join(job, 'hidden.mjs'))
      let clean = true
      for (const suite of ['public', 'hidden']) {
        const names = task.tests[suite]
        const result = grade(job, suite, names.length)
        await writeFile(join(dir, name + '-' + suite + '.tap'), result.log)
        assert.equal(result.error, undefined, name)
        assert.deepEqual(readTap(result.log, names), row[suite], name + ' ' + suite)
        clean &&= result.ok
        checks += names.length
      }
      assert.equal(clean && Object.keys(row.edits).length > 0, score(row, task).solved, name)
      graded++
      if (clean && Object.keys(row.edits).length) correct++
    }
    console.log(task.id, 'verified')
  }
}
console.log({ graded, correct, checks, skipped })
console.log('Local transcripts', dir)
