export function createPool(limit) {
  let active = 0
  const pending = []

  async function start(job) {
    job.signal?.removeEventListener('abort', job.cancel)
    active++
    try {
      job.resolve(await job.run())
    } catch (error) {
      job.reject(error)
    } finally {
      active--
      if (pending.length) start(pending.shift())
    }
  }

  return function submit(run, { priority = 0, signal } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason)
      const job = { run, resolve, reject, priority, signal }
      job.cancel = () => {
        const index = pending.indexOf(job)
        if (index < 0) return
        pending.splice(index, 1)
        reject(signal.reason)
      }
      if (active < limit) start(job)
      else {
        pending.push(job)
        pending.sort((a, b) => b.priority - a.priority)
        signal?.addEventListener('abort', job.cancel, { once: true })
      }
    })
  }
}
