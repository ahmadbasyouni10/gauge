export function createPool(limit) {
  let active = 0
  const pending = []

  async function start(job) {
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

  return function submit(run) {
    return new Promise((resolve, reject) => {
      const job = { run, resolve, reject }
      if (active < limit) start(job)
      else pending.push(job)
    })
  }
}
