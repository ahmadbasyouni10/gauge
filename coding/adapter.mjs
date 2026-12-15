// The native controller owns the lock, model files, runtime and cancellation.
// Each child receives one request via stdin. Only a block or edit sees a private key.
import { lstat, readFile, mkdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { grade, policy, runEdit, runTrial, StudyError, validateConnection, verifyClients } from './runner.mjs'
import { scheduleStudy, placement } from './study.mjs'
import { checkedTap, manifest, pack, readAttempt } from './pack.mjs'
import { validateTrials } from '../web/coding-data.mjs'

const label = (s) =>
  typeof s === 'string' && s.trim().length > 0 && s.length <= 256 && !/[\p{Cc}\p{Cf}\\/]/u.test(s)
const writeNew = (path, data) => writeFile(path, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
const blockPath = (dir, block) => join(dir, block.model.id + '-r' + block.round)

// The report groups attempts by client. The runner interleaves them. Bind
// the same rows and settings in either order, without hashing credentials.
function completion(study, entries) {
  const hash = createHash('sha256').update(JSON.stringify([study, policy]))
  for (const row of entries.map((entry) => JSON.stringify(entry)).sort())
    hash.update('\n').update(row)
  return hash.digest('hex') + '\n'
}

export function describe(config) {
  const schedule = scheduleStudy(config)
  const { hardware, environment, engine, arguments: args, tasks } = config
  if (
    ![hardware, environment, engine].every(label) ||
    !Array.isArray(args) ||
    args.length > 128 ||
    args.some((arg, i) =>
      !label(arg) ||
      /(?:^-(?:a|m)$|^--(?:api-key|alias|model|host|port)(?:$|[=-])|[a-f0-9]{32})/i.test(arg) ||
      (['--ctx-size', '-c'].includes(arg) && args[i + 1] !== String(schedule.context)),
    )
  )
    throw new StudyError('Invalid study metadata.')
  const models = config.models.map((m) => {
    if (
      !label(m.title) ||
      !label(m.variant) ||
      m.files !== undefined ||
      !Array.isArray(m.sha256) ||
      !m.sha256.length ||
      m.sha256.length > 128 ||
      !m.sha256.every((s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s))
    )
      throw new StudyError('Invalid model metadata.')
    return {
      id: 'gauge-' + m.id,
      title: m.title,
      variant: m.variant,
      sha256: m.sha256,
      extra: placement(m),
    }
  })
  const { clients, rounds } = schedule
  const study = { hardware, environment, engine, arguments: args, models, clients, tasks, rounds }
  return { schedule, study }
}

async function preflight() {
  console.error('Checking isolated clients.')
  verifyClients()
  console.error('Checking the grading sandbox.')
  const dir = join(import.meta.dirname, 'tasks', 'intervals', 'fixture')
  const task = await manifest('intervals')
  const result = grade(dir, 'public', 3)
  if (
    result.error ||
    result.observed !== 3 ||
    result.passed !== 1 ||
    !isDeepStrictEqual(checkedTap(result.log, task.tests.public, 'public'), [true, false, false])
  )
    throw new StudyError('Grading preflight failed.')
}

export async function adapter(request, signal) {
  signal?.throwIfAborted()
  const { action, config, directory, model, round, connection } = request
  if (action === 'edit') {
    try {
      return await runEdit(request, signal)
    } catch (err) {
      signal?.throwIfAborted()
      if (err instanceof StudyError) throw err
      throw new StudyError('The private edit failed.')
    }
  }
  const { schedule, study } = describe(config)
  if (!isAbsolute(directory) || !(await lstat(directory)).isDirectory())
    throw Error('Expected a study directory.')
  const file = join(directory, 'manifest.json')
  if (action === 'prepare') {
    await Promise.all(study.tasks.map(manifest))
    await preflight()
    signal?.throwIfAborted()
    await writeNew(file, study)
    return
  }
  if (!isDeepStrictEqual(JSON.parse(await readFile(file, 'utf8')), study))
    throw new StudyError('Study settings changed.')
  if (action === 'pack') {
    const report = await pack(directory, study, { strict: true })
    for (const block of schedule.blocks) {
      const file = join(blockPath(directory, block), 'complete')
      const marker = await lstat(file)
      const entries = report.attempts.filter(
        (row) => row.round === block.round && row.model === 'gauge-' + block.model.id,
      )
      if (
        !marker.isFile() ||
        marker.size !== 65 ||
        (await readFile(file, 'utf8')) !== completion(study, entries)
      )
        throw new StudyError('Incomplete or changed study block.')
    }
    signal?.throwIfAborted()
    await writeNew(join(directory, 'coding.json'), report)
    console.error('Packed', report.attempts.length, 'attempts.')
    return
  }
  if (action !== 'block') throw Error('Invalid action.')
  validateConnection(connection)
  const block = schedule.blocks.find((b) => b.round === round && b.model.id === model)
  if (!block) throw Error('Unknown block.')
  const out = blockPath(directory, block)
  const id = 'gauge-' + model
  const tasks = await Promise.all(study.tasks.map(manifest))
  const entries = []
  await mkdir(out)
  for (const { taskId, client } of block.attempts) {
    signal?.throwIfAborted()
    console.error(model, 'round', round, taskId, client)
    await runTrial({ taskId, client, model: id, out, signal, context: schedule.context, connection })
    const task = tasks.find((t) => t.id === taskId)
    const dir = join(out, taskId + '-' + client)
    const entry = await readAttempt(dir, task, round, id, client, true)
    validateTrials({ ...study, schema: 'gauge.coding.v1', tasks, policy, attempts: [entry] })
    entries.push(entry)
    console.error(entry.status, entry.wallMs + 'ms', entry.calls.length, 'calls')
  }
  signal?.throwIfAborted()
  await writeFile(join(out, 'complete'), completion(study, entries), { flag: 'wx' })
}

if (import.meta.main) {
  const ctrl = new AbortController()
  const cancel = () => ctrl.abort()
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  try {
    let input = ''
    const decoder = new TextDecoder('utf8', { fatal: true })
    for await (const part of process.stdin) {
      input += decoder.decode(part, { stream: true })
      if (input.length > 256 * 1024) throw Error('Oversized adapter request.')
    }
    const reply = await adapter(JSON.parse(input + decoder.decode()), ctrl.signal)
    if (reply) process.stdout.write(JSON.stringify(reply) + '\n')
  } catch (err) {
    // Parsing, transport and sandbox errors can contain arbitrary data.
    if (ctrl.signal.aborted) console.error('Study cancelled.')
    else console.error(err instanceof StudyError ? err.message : 'Study step failed.')
    process.exitCode = 1
  }
}
