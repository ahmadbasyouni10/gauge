import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, rename, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { recordTrace, saveTrace } from './trace.mjs'
import { validate } from '../web/data.mjs'

const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max

export function seriesOptions(input) {
  if (!Array.isArray(input?.trials) || !integer(input.trials.length, 1, 5))
    throw Error('Choose one to five trials.')
  const { scenario, repeats, threads, cache, depths } = input
  if (
    !['Desktop', 'Busy', 'Quiet'].includes(scenario) ||
    !integer(repeats, 1, 10) ||
    !integer(threads, 0, 1024) ||
    !['f16', 'q8_0'].includes(cache)
  )
    throw Error('Invalid desktop profile, repeats, threads or cache format.')
  if (
    !Array.isArray(depths) ||
    !integer(depths.length, 1, 6) ||
    depths[0] !== 0 ||
    depths.some((n, i) => !integer(n, 0, 131072) || (i > 0 && depths[i - 1] >= n))
  )
    throw Error('Choose increasing context depths starting at zero.')
  const trials = input.trials.map((item) => {
    const { model, layers, cpuExperts, expectedBytes, expectedHashes } = item ?? {}
    if (
      typeof model !== 'string' ||
      model.length > 500 ||
      !/\.gguf$/i.test(model) ||
      /[\\:,\x00-\x1f]/.test(model) ||
      model.split('/').some((s) => !s || s.startsWith('.'))
    )
      throw Error('Select a model from the local inventory.')
    if (!integer(layers, 0, 999) || !integer(cpuExperts, 0, 999) || (!layers && cpuExperts))
      throw Error('Check GPU layers and CPU expert layers.')
    if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1)
      throw Error('Refresh the file inventory.')
    if (
      expectedHashes != null &&
      (!Array.isArray(expectedHashes) ||
        !integer(expectedHashes.length, 1, 32) ||
        expectedHashes.some((h) => h !== null && (typeof h !== 'string' || !/^[a-f0-9]{64}$/i.test(h))))
    )
      throw Error('Invalid per-file digest list.')
    return { model, layers, cpuExperts, expectedBytes, expectedHashes: expectedHashes?.slice() }
  })
  return { scenario, repeats, threads, cache, depths: depths.slice(), trials }
}

async function saveResult(root, run, samples, scenario, signal) {
  const stamp = new Date().toISOString().replace(/\D/g, '')
  const id =
    stamp.slice(0, 8) +
    '-' +
    stamp.slice(8, 14) +
    '-' +
    stamp.slice(14) +
    '-' +
    scenario +
    '-' +
    randomUUID()
  const folder = join(root, id)
  await mkdir(root, { recursive: true })
  signal.throwIfAborted()
  await mkdir(folder)
  const tmp = join(folder, 'pending.json')
  let owned
  try {
    const file = await open(tmp, 'wx')
    try {
      owned = await file.stat({ bigint: true })
      await file.writeFile(JSON.stringify(run), { signal })
    } finally {
      await file.close()
    }
    // Rename publishes the measurement. A successful rename wins a concurrent cancellation.
    signal.throwIfAborted()
    await rename(tmp, join(folder, 'result.json'))
  } catch (error) {
    const current = owned && (await lstat(tmp, { bigint: true }).catch(() => null))
    if (current?.isFile() && current.dev === owned.dev && current.ino === owned.ino)
      await unlink(tmp).catch(() => {})
    await rmdir(folder).catch(() => {})
    throw error
  }
  await saveTrace(folder, samples)
  return id
}

// One owner for the entire series, including the gap between child processes.
// A client reconnect can observe progress without resubmitting the experiment.
export function createSeries({ folder, measure, inventory, ready, trace = recordTrace }) {
  let active
  async function execute(job, options) {
    const { task, controller } = job
    const { signal } = controller
    const { trials, ...common } = options
    try {
      const files = await inventory()
      for (const trial of trials) {
        const file = files.find((item) => item.path === trial.model)
        if (
          !file?.complete ||
          !integer(file.shards, 1, 32) ||
          file.bytes !== trial.expectedBytes ||
          (trial.expectedHashes && trial.expectedHashes.length !== file.shards)
        )
          throw Error('A model changed or is incomplete. Refresh the inventory before testing.')
      }
      for (const [index, trial] of trials.entries()) {
        signal.throwIfAborted()
        const progress = (job.progress = {
          running: true,
          model: trial.model,
          phase: 'loading',
          message: 'Checking the runtime',
          index: index + 1,
          count: trials.length,
        })
        await ready()
        signal.throwIfAborted()
        const stop = trace(progress)
        let run, samples
        try {
          run = validate(
            await measure({
              ...common,
              ...trial,
              signal,
              onProgress(event) {
                if (!signal.aborted) Object.assign(progress, event)
              },
            }),
          )
        } finally {
          samples = stop()
        }
        signal.throwIfAborted()
        run.meta.series = { id: task.id, index: index + 1, count: trials.length }
        const id = await saveResult(folder, run, samples, common.scenario, signal)
        task.saved.push(id)
      }
      task.state = 'done'
    } catch (error) {
      task.state = signal.aborted ? 'cancelled' : 'failed'
      task.message = signal.aborted
        ? 'Comparison stopped.'
        : error.code
          ? 'Could not read or save the trial. Check local files and available space.'
          : error.message
    } finally {
      active = undefined
    }
  }
  return {
    start(input) {
      if (active) throw Error('Another comparison is running.')
      const options = seriesOptions(input)
      const task = {
        kind: 'series',
        id: randomUUID(),
        state: 'running',
        start: Date.now(),
        saved: [],
        count: options.trials.length,
      }
      const job = (active = {
        task,
        controller: new AbortController(),
        progress: {
          running: true,
          model: options.trials[0].model,
          phase: 'loading',
          message: 'Checking model files',
          index: 1,
          count: options.trials.length,
        },
      })
      job.finished = execute(job, options)
      return task
    },
    cancel() {
      if (!active || active.controller.signal.aborted) return false
      active.progress.message = 'Stopping the comparison'
      active.controller.abort()
      return true
    },
    progress: () => active?.progress,
    settled: () => active?.finished ?? Promise.resolve(),
  }
}
