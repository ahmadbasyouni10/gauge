import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve, dirname } from 'node:path'
import { parseArgs } from 'node:util'
import { engineFlags, engineVersion, plan, runBlock, sha256 } from './study.mjs'
import { checkClients, remainingBudget, reviewPrompt, policy } from './runner.mjs'
import { pack, manifest } from './pack.mjs'
import { validateTrials } from '../web/coding-data.mjs'
import sample from '../web/coding-sample.mjs'

export function combine(drafts, reviews) {
  const pair = drafts.map((draft) => {
    const review = reviews.find(
      (r) =>
        r.round === draft.round &&
        r.taskId === draft.taskId &&
        r.model === draft.model &&
        r.fingerprint === draft.fingerprint,
    )
    assert.ok(review?.client === 'opencode' && review.calls[0]?.cached === 0, 'Missing or warm review')
    const limits = remainingBudget(draft)
    assert.ok(
      review.calls.length <= limits.calls &&
        review.calls.reduce((s, c) => s + c.output, 0) <= limits.tokens,
    )
    return {
      ...review,
      client: 'review',
      wallMs: draft.wallMs + review.wallMs,
      calls: [...draft.calls, ...review.calls],
      reviewAt: draft.calls.length,
    }
  })
  assert.equal(pair.length, reviews.length)
  return [...drafts, ...pair]
}

async function replay(file, id, execute) {
  const configDir = dirname(resolve(file))
  const settings = JSON.parse(await readFile(file, 'utf8'))
  const model = settings.models.find((m) => m.id === id)
  const original = sample.models.find((m) => m.id === 'gauge-' + id)
  if (!original || !model) throw Error('Select a model in the bundled study and config')
  const drafts = sample.attempts.filter((a) => a.model === original.id && a.client === 'aider')
  const tasks = sample.tasks.map((t) => t.id)
  assert.deepEqual(sample.policy, policy)
  for (const draft of drafts) remainingBudget(draft)
  for (const t of sample.tasks) assert.deepEqual(await manifest(t.id), t)
  const schedule = plan({
    ...settings,
    models: [model],
    clients: ['opencode'],
    tasks,
    rounds: sample.rounds,
  })
  const flags = engineFlags(schedule, settings)
  assert.deepEqual(['-ngl', String(model.gpuLayers), ...flags], sample.arguments)
  assert.deepEqual(model.cpuExperts ? ['--n-cpu-moe', String(model.cpuExperts)] : [], original.extra)
  const meta = {
    hardware: settings.hardware ?? 'Local device',
    environment: process.platform === 'win32' ? 'Windows + WSL2' : 'Linux',
    engine: 'llama.cpp',
    arguments: flags,
    rounds: sample.rounds,
    tasks,
    models: [original],
    clients: schedule.clients,
  }
  for (const block of schedule.blocks)
    for (const job of block.attempts) {
      job.draft = drafts.find((a) => a.round === block.round && a.taskId === job.taskId)
      assert.equal(job.draft?.status, 'complete')
    }
  console.log(drafts.length, 'blind OpenCode reviews of saved Aider drafts, using remaining budgets')
  if (!execute) return
  console.log(checkClients())
  meta.engine = 'llama.cpp ' + engineVersion(resolve(configDir, settings.server))
  const hashes = []
  for (const path of model.files) hashes.push(await sha256(resolve(configDir, path)))
  assert.deepEqual(hashes, original.sha256)
  const root = join(import.meta.dirname, '../runs/coding')
  await mkdir(root, { recursive: true })
  const folder = await mkdtemp(join(root, 'review-'))
  console.log(folder)
  await writeFile(join(folder, 'manifest.json'), JSON.stringify(meta, null, 2))
  const ctrl = new AbortController()
  const cancel = () => ctrl.abort()
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  try {
    for (const block of schedule.blocks) {
      ctrl.signal.throwIfAborted()
      await runBlock({
        folder,
        block,
        manifest: meta,
        exe: resolve(configDir, settings.server),
        configDir,
        signal: ctrl.signal,
      })
    }
  } finally {
    process.off('SIGINT', cancel)
    process.off('SIGTERM', cancel)
  }
  const results = await pack(folder, meta)
  const client = sample.clients.find((c) => c.id === 'aider')
  const report = validateTrials({
    ...results,
    reviewPrompt,
    attempts: combine(drafts, results.attempts),
    clients: [
      client,
      {
        id: 'review',
        title: 'Aider → OpenCode',
        version: client.version + ' / ' + schedule.clients[0].version,
        mode: 'Saved draft and blind review',
      },
    ],
  })
  await writeFile(join(folder, 'coding.json'), JSON.stringify(report, null, 2), { flag: 'wx' })
  console.log('Saved paired review results')
}
if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      config: { type: 'string', default: join(import.meta.dirname, 'study.example.json') },
      model: { type: 'string', default: 'q4' },
      execute: { type: 'boolean' },
    },
  })
  await replay(values.config, values.model, values.execute)
}
