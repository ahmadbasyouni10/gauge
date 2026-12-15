import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve, join } from 'node:path'
import { policy, StudyError } from './runner.mjs'
import { score, validateTrials, validInterruption } from '../web/coding-data.mjs'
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

// The controlled study must distinguish a real failing suite from a failed
// sandbox launch or a truncated transcript. Node reports a module-load error
// as one failed file, with none of the assigned cases executed.
export function checkedTap(tap, names, suite) {
  const checks = readTap(tap, names)
  const fileFailure =
    checks.every((v) => v === null) &&
    tap.split(/\r?\n/).includes('not ok 1 - ' + suite + '.mjs') &&
    /^  error:/m.test(tap)
  const total = fileFailure ? 1 : names.length
  const passed = checks.filter(Boolean).length
  const count = (prefix) => {
    const lines = tap.split(/\r?\n/).filter((s) => s.startsWith(prefix))
    return lines.length === 1 ? lines[0].slice(prefix.length) : null
  }
  if (
    !tap.startsWith('TAP version 13') ||
    (!fileFailure && checks.includes(null)) ||
    count('1..') !== String(total) ||
    count('# tests ') !== String(total) ||
    count('# pass ') !== String(passed) ||
    (tap.match(/^(?:not ok|ok) \d+ - /gm) || []).length !== total ||
    !/^# duration_ms [\d.]+\s*$/m.test(tap)
  )
    throw new StudyError('Incomplete grader transcript.')
  return checks
}

function requireMeasurement(row) {
  const { status, calls, wallMs } = row
  if (status === 'grader timeout') throw new StudyError('The grading sandbox timed out.')
  if (status === 'grader error') throw new StudyError('The grading sandbox failed.')
  if (status === 'client error') throw new StudyError('The isolated client failed.')
  if (row.interruptedMs !== undefined) {
    if (!validInterruption(row, policy) || wallMs !== row.elapsedMs)
      throw new StudyError('Invalid interrupted request.')
  } else if (!calls.length) throw new StudyError('The client sent no requests.')
  const used = calls.reduce((n, c) => n + c.output, 0)
  if (
    !['complete', 'out of scope', 'missing file', 'budget', 'truncated', 'timeout'].includes(status) ||
    (calls.length && calls[0].cached !== 0) ||
    calls.some((c) => !['stop', 'length', 'tool_calls'].includes(c.finish)) ||
    (status === 'complete' && calls.at(-1)?.finish === 'length') ||
    (status === 'truncated' && calls.at(-1)?.finish !== 'length') ||
    (status === 'budget' && calls.length !== policy.calls && used !== policy.tokens) ||
    (status === 'timeout' && wallMs < policy.seconds * 1000) ||
    (status !== 'timeout' && wallMs > policy.seconds * 1000)
  )
    throw new StudyError('No usable client measurement.')
}

export async function readAttempt(dir, task, round, model, client, strict = false) {
  const row = await json(join(dir, 'result.json'))
  if (strict) requireMeasurement(row)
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
  if (row.interruptedMs !== undefined) entry.interruptedMs = row.interruptedMs
  for (const suite of ['public', 'hidden']) {
    const names = task.tests[suite]
    if (row.status !== 'complete') {
      entry[suite] = names.map(() => null)
      continue
    }
    const tap = await read(join(dir, suite + '.tap'))
    entry[suite] = strict ? checkedTap(tap, names, suite) : readTap(tap, names)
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

export async function pack(rootDir, config, { partial = false, strict = false } = {}) {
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
            report.attempts.push(await readAttempt(dir, task, round, model.id, client.id, strict))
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
