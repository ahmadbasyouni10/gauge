import { lstat, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { validate } from '../web/data.mjs'
import { loadTrace } from './trace.mjs'

async function readRun(folder, id) {
  try {
    const path = join(folder, id, 'result.json')
    const info = await lstat(path)
    if (!info.isFile() || info.size > 8_000_000) return null
    const data = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''))
    validate(data)
    const telemetry = await loadTrace(join(folder, id))
    if (telemetry) data.meta.telemetry = telemetry
    return { ...data, id }
  } catch {
    // A cancelled or in-progress run must not hide previous valid measurements.
    return null
  }
}

export async function history(folder) {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  const ids = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .reverse()
  const runs = []
  for (let i = 0; i < ids.length && runs.length < 60; i += 20) {
    const page = await Promise.all(ids.slice(i, i + 20).map((id) => readRun(folder, id)))
    runs.push(...page.filter(Boolean))
  }
  return runs.slice(0, 60)
}
