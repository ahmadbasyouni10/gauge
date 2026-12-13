import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { duration, get, validate } from '../web/data.mjs'

const binary = process.argv[2]
if (!binary) throw new Error('Usage: node verify.mjs PATH_TO_GAUGE')
const gauge = (...args) => JSON.parse(execFileSync(resolve(binary), args, { encoding: 'utf8' }))
const baseline = JSON.parse(readFileSync(new URL('../Baseline.json', import.meta.url), 'utf8'))
const folder = mkdtempSync(join(tmpdir(), 'gauge-interop-'))
try {
  const raw = join(folder, 'raw.json')
  const snapshot = join(folder, 'before.json')
  const rows = baseline.rows.map((row) => ({
    ...row,
    model_filename: '/private/example/' + row.model_filename,
    unrecognized_field: 'do not publish',
  }))
  writeFileSync(raw, JSON.stringify(rows.reverse()))
  writeFileSync(snapshot, JSON.stringify(gauge('doctor')))
  const imported = gauge('ingest', '--input', raw, '--snapshot', snapshot, '--profile', 'desktop')
  const result = validate(imported)
  assert.equal(result.rows.length, baseline.rows.length)
  assert.equal(result.meta.source, 'import')
  assert.equal(result.meta.sha256, null)
  assert.equal(duration(get(result, 0, 0)), duration(get(baseline, 0, 0)))
  assert.equal(duration(get(result, 16384, 128)), duration(get(baseline, 16384, 128)))
  assert.doesNotMatch(JSON.stringify(result), /private\/example|do not publish/)
  console.log('Gauge accepted the imported benchmark and reproduced both test durations.')
} finally {
  rmSync(folder, { recursive: true, force: true })
}
