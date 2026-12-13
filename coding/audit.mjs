import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sample from '../web/coding-sample.mjs'
import review from '../web/review-sample.mjs'
import { grade } from './runner.mjs'

// These probes were written after inspection. Keep them out of the frozen benchmark.
if (!process.env.GAUGE_TOOLS) throw Error('Set GAUGE_TOOLS as described in coding/INSTALL.md.')
const root = import.meta.dirname
const runs = join(root, '../runs')
await mkdir(runs, { recursive: true })
const out = await mkdtemp(join(runs, 'audit-'))
const reference = await readFile(join(root, 'tasks/pool/reference/pool.mjs'), 'utf8')
const candidates = new Map([['reference', reference]])
for (const report of [sample, review].filter(Boolean)) {
  for (const row of report.attempts) {
    if (row.taskId !== 'pool' || row.status !== 'complete' || !row.edits['pool.mjs']) continue
    candidates.set(row.model + '-' + row.client + '-' + row.round, row.edits['pool.mjs'])
  }
}
for (const [name, code] of candidates) {
  const dir = join(out, name)
  await mkdir(dir)
  await writeFile(join(dir, 'pool.mjs'), code)
  await copyFile(join(root, 'audit/probe.mjs'), join(dir, 'probe.mjs'))
  const result = grade(dir, 'probe', 2)
  await writeFile(join(out, name + '.tap'), result.log)
  if (result.error || (name === 'reference' && !result.ok)) throw Error('Audit failed. Inspect ' + out)
  console.log(
    name,
    ...[1, 2].map((n) => (new RegExp('^ok ' + n + ' - ', 'm').test(result.log) ? 'pass' : 'miss')),
  )
}
console.log('Local transcripts', out)
