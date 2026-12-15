import test from 'node:test'
import assert from 'node:assert/strict'
import { candidateReport } from '../web/discovery.mjs'
import { planTrials } from '../web/tournament.mjs'

test('plan export includes ordered trial reasons and byte cost without leaking the installed inventory', () => {
  const variant = {
    name: 'Engine-Q4_K_M',
    quant: 'Q4_K_M',
    bytes: 2e9,
    files: [{ path: 'Engine-Q4_K_M.gguf', bytes: 2e9 }],
  }
  const remote = {
    source: { id: 'lab/Engine', revision: 'c'.repeat(40) },
    variant,
    status: 'candidate',
    estimate: 3.2,
    placement: 'GPU',
  }
  const local = { ...remote, source: { local: true, id: '/private/folder' } }
  const missing = { ...remote, status: 'review', reason: 'Metadata unavailable.' }
  const rows = [missing, remote, local]
  const settings = { downloadGB: 3, models: ['private-inventory.gguf'] }
  const plan = planTrials(rows, settings)
  const data = JSON.parse(JSON.stringify(candidateReport(rows, settings, plan)))
  assert.equal(data.variants.length, plan.picks.length)
  assert.equal(data.variants[0].source, 'local')
  assert.deepEqual(
    data.variants.map((v) => v.selectionReason),
    plan.picks.map((p) => p.reason),
  )
  assert.equal(data.plannedDownloadGB, plan.downloadGB)
  assert.equal(data.options.downloadGB, 3)
  assert.ok(!JSON.stringify(data).includes('private'))
  const full = candidateReport(rows, settings)
  assert.equal(full.variants.length, 3)
  assert.equal(full.variants[0].reasons, missing.reason)
  assert.ok(full.variants[1].files[0].url.includes(remote.source.revision))
})
