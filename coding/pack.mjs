import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve, join } from 'node:path'
import { policy } from './runner.mjs'
import { score, validateTrials } from '../web/coding-data.mjs'
const root = import.meta.dirname
const read = (file) => readFile(file, 'utf8')
const json = async (file) => JSON.parse(await read(file))
const sha = (text) => createHash('sha256').update(text).digest('hex')
const plainId = (s) => typeof s === 'string' && /^[a-z0-9][a-z0-9_-]{0,35}$/.test(s)

export async function manifest(id) {
  if (!plainId(id)) throw Error('Invalid task ID')
  const path = join(root, 'tasks', id)
  const task = await json(join(path, 'task.json'))
  const inputs = {}
  for (const file of [...task.editable, 'public.mjs'])
    inputs[file] = await read(join(path, 'fixture', file))
  const hidden = await read(join(path, 'hidden.mjs'))
  const fingerprint = sha(JSON.stringify([task, inputs, hidden]))
  const titles = (src) => [...src.matchAll(/^test\('([^']+)'/gm)].map((m) => m[1])
  const tests = { public: titles(inputs['public.mjs']), hidden: titles(hidden) }
  delete inputs['public.mjs']
  return { ...task, before: inputs, tests, fingerprint }
}

export function readTap(tap, names) {
  const rows = [...tap.matchAll(/^(not ok|ok) (\d+) - (.+)$/gm)]
  if (new Set(rows.map((m) => Number(m[2]))).size !== rows.length)
    throw Error('Duplicate test number in TAP')
  return names.map((name, i) => {
    const actual = rows.find((m) => +m[2] === i + 1 && m[3].trim() === name)
    return actual ? actual[1] === 'ok' : null
  })
}

async function attempt(dir, task, round, model, client) {
  const row = await json(join(dir, 'result.json'))
  if (
    row.model !== model ||
    row.client !== client ||
    row.taskId !== task.id ||
    row.fingerprint !== task.fingerprint
  )
    throw Error('Mismatched run at ' + dir)
  const edits = {}
  if (row.status === 'complete')
    for (const file of row.changed) {
      if (!Object.hasOwn(task.before, file)) throw Error('Unlisted edit')
      edits[file] = await read(join(dir, 'grade', file))
    }
  const entry = {
    model,
    client,
    taskId: task.id,
    round,
    fingerprint: task.fingerprint,
    started: row.started,
    wallMs: row.wallMs,
    calls: row.calls,
    status: row.status,
    edits,
  }
  for (const suite of ['public', 'hidden']) {
    const names = task.tests[suite]
    if (row.status !== 'complete') {
      entry[suite] = names.map(() => null)
      continue
    }
    const tap = await read(join(dir, suite + '.tap'))
    entry[suite] = readTap(tap, names)
    if (!entry[suite].every((v) => v !== null)) {
      entry.error =
        tap.match(/error: (.*)/)?.[1]?.slice(0, 140) || 'The test process did not finish every case.'
      if (!tap.trim()) entry.status = 'grader error'
    }
    if (entry[suite].filter(Boolean).length !== row[suite].passed)
      throw Error('Unexpected test name or count in ' + dir)
  }
  if (score(entry, task).solved !== row.pass)
    throw Error('Process exit and per-test results disagree in ' + dir)
  return entry
}

export async function pack(rootDir, config, { partial = false } = {}) {
  const { models, clients, rounds } = config
  if (
    ![...models, ...clients].every((m) => plainId(m.id)) ||
    !config.tasks.every(plainId) ||
    !Number.isSafeInteger(rounds) ||
    rounds < 1 ||
    rounds > 100
  )
    throw Error('Invalid manifest')
  const tasks = await Promise.all(config.tasks.map(manifest))
  const report = { ...config, schema: 'gauge.coding.v1', tasks, policy, attempts: [] }
  for (let round = 1; round <= rounds; round++)
    for (const model of models) {
      const stem = model.id.replace(/^gauge-/, '')
      for (const client of clients)
        for (const task of tasks) {
          const dir = join(rootDir, stem + '-r' + round, task.id + '-' + client.id)
          try {
            report.attempts.push(await attempt(dir, task, round, model.id, client.id))
          } catch (err) {
            if (partial && err.code === 'ENOENT') continue
            throw err
          }
        }
    }
  return validateTrials(report)
}

if (import.meta.main) {
  const args = process.argv.slice(2).filter((v) => !v.startsWith('--'))
  if (args.length !== 3) throw Error('Expected runs directory, manifest and new JSON path')
  const report = await pack(resolve(args[0]), await json(args[1]), {
    partial: process.argv.includes('--partial'),
  })
  await writeFile(args[2], JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  console.log('Packed ' + report.attempts.length + ' attempts.')
}
