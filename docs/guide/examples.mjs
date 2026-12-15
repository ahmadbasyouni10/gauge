import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

// The pin covers the reviewed, public export. It cannot verify that the
// private run happened. Nothing from a private working directory is read.
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function pairedStudy(read, catalog) {
  const file = 'docs/research/paired-summary.json'
  const data = JSON.parse(read(file))
  assert.equal(sha(data), '5ce672211fcf2abe0d63e8c49a4110063a4b23fe321b118e1cc3a327891729c7',
    'Review the public coding record, its privacy and the worked examples before updating them')
  const { models, tasks, results } = data
  for (const model of models) {
    const pinned = catalog.models.find(m => m.id === model.id)
    assert.deepEqual(model.sha256, pinned.files.map(part => part.sha256))
    for (const key of ['title','quant','revision']) assert.equal(model[key], pinned[key])
  }
  for (const task of tasks) {
    // Reproduce the ordered task fingerprint in coding/pack.mjs without
    // importing the client runner or executing any fixture or submission.
    const dir = 'coding/tasks/' + task.id + '/'
    const spec = JSON.parse(read(dir + 'task.json'))
    const inputs = Object.fromEntries([...spec.editable, 'public.mjs']
      .map(name => [name, read(dir + 'fixture/' + name)]))
    const hidden = read(dir + 'hidden.mjs')
    assert.equal(task.sha256, sha([spec, inputs, hidden]), 'Review the changed task ' + task.id)
    assert.equal(inputs['public.mjs'].match(/^test\(/gm).length, task.public)
    assert.equal(hidden.match(/^test\(/gm).length, task.heldOut)
  }
  assert.deepEqual(data.attemptFields, ['submission','publicPassed','heldOutPassed','wallMs'])
  assert.deepEqual(tasks.map(t => t.id), ['intervals','lru','pages','pool','csv'])
  assert.equal(results.length, 6)
  for (const model of models) for (const client of ['opencode','aider']) {
    const matches = results.filter(r => r.model === model.id && r.client === client)
    assert.equal(matches.length, 1)
    for (const task of tasks) {
      const attempts = matches[0].attempts[task.id]
      assert.equal(attempts.length, 2)
      for (const [state, visible, hidden, ms] of attempts) {
        assert(['changed','unchanged','tokenLimit'].includes(state))
        assert(Number.isInteger(visible) && visible >= 0 && visible <= task.public)
        assert(Number.isInteger(hidden) && hidden >= 0 && hidden <= task.heldOut)
        assert(Number.isSafeInteger(ms) && ms > 0)
        if (state === 'tokenLimit') assert.equal(visible + hidden, 0)
      }
    }
  }
  return {file, ...data}
}

// This fixture is an archived Home response. Keep local run IDs and the rest
// of the host inventory out of the reader. Never match a trial by title.
export function recording(read, variant) {
  const file = 'desktop/spec/recorded-splits.json'
  const {machine, setup, history, projection} = JSON.parse(read(file))
  const {last, context, cache, threads, layers, gpu, runtimeId: build} = setup
  const card = machine.gpus.find(g => g.name === gpu && g.backend === setup.backend)
  const max = variant.layers + 1
  assert(card && !machine.unified && !machine.busy)
  assert.equal(setup.model.files.map(f => f.sha256).join('.'), variant.sha256)
  assert.equal(layers, max)
  assert.equal(projection.points.length, max+1)
  assert.equal(last.id, projection.points[max].measurement)
  const records = new Map(history.map(run => [run.id, run]))
  const points = projection.points.map((point, n) => {
    const {gpuNeeded, ramNeeded, reserveGpu, reserveRam, measurement} = point
    assert.equal(point.blocked, null, 'Review the split example for a newly blocked setting')
    const placed = Math.floor(variant.bytes*n/max)
    const kv = context*variant.kvBytes
    const mib = 2**20
    assert.equal(gpuNeeded, n ? placed+kv+768*mib : 0)
    assert.equal(ramNeeded, n ? variant.bytes-placed+384*mib : variant.bytes+kv+512*mib)
    assert(gpuNeeded+reserveGpu <= card.free && ramNeeded+reserveRam <= machine.ramAvailable)
    const budget = {gpuNeeded, ramNeeded, reserveGpu, reserveRam}
    if (!measurement) return budget
    const r = records.get(measurement)
    assert(r && r.layers === n && r.identity === variant.sha256)
    assert(r.context === context && r.cache === cache && r.threads === threads && r.cpuExperts === 0)
    assert(r.method === 'llama-server · writing v1' && r.depth === 0 && r.prompt === last.prompt && r.output === last.output)
    assert(r.cpu === machine.cpu && r.decode > 0 && Number.isFinite(r.decode) && Number.isSafeInteger(r.at))
    assert.deepEqual(r.apps,machine.apps)
    if (n) assert(r.build === build && r.gpu === gpu && r.backend === setup.backend)
    else assert(r.backend === 'cpu' && !r.gpu)
    return {...budget, rate: r.decode, at: r.at, build: r.build}
  })
  assert.equal(points[max].rate, last.decode)
  assert.deepEqual(last.checks, [], 'Review the quality claim in the writing example')

  const {startedAt, promptMs, doneMs, samples, load, tokenMs, placement, modelBuffers} = last.trace
  const ordered = xs => xs.length && xs.every((ms,i) =>
    Number.isSafeInteger(ms) && ms >= (i ? xs[i-1] : 0) && ms <= doneMs)
  assert(Number.isSafeInteger(startedAt) && startedAt < last.at)
  assert(ordered(samples.map(s => s.ms)) && samples[0].ms === 0 && samples.at(-1).ms === doneMs)
  assert(ordered(load.map(s => s.ms)) && load.every(p => p.fraction >= 0 && p.fraction <= 1))
  assert(ordered(tokenMs) && tokenMs[0] >= promptMs && tokenMs.length === last.output)
  assert(placement.gpuLayers === max && placement.totalLayers === max && placement.ms <= promptMs)
  assert(modelBuffers.hostMib > 0 && modelBuffers.deviceMib > 0)
  const trace = {
    startedAt, promptMs, doneMs, tokenMs,
    samples: samples.map(({ms, temperature, vramUsed, utilization}) => ({ms, temperature, vramUsed, utilization})),
    load: load.map(({ms,fraction}) => ({ms,fraction})),
    reportedAt: placement.ms, hostMib: modelBuffers.hostMib, deviceMib: modelBuffers.deviceMib,
    prompt: last.prompt, prefill: last.prefill, firstMs: last.firstMs,
  }
  return {file, points, context, cache, threads, gpu, build, trace, at: machine.at,
    apps:machine.apps, gpuFree:card.free, ramFree:machine.ramAvailable}
}

// Only the reviewed shapes and counts leave the original, untimed graph.
export function graph(asset, recording, variant) {
  const file = 'docs/guide/xray.json'
  const g = JSON.parse(asset('xray.json'))
  assert(/^[0-9a-f]{64}$/.test(g.sourceSha256) && Number.isFinite(Date.parse(g.archivedAt)))
  assert.equal(g.setup.identity,variant.sha256)
  assert.equal(g.setup.layers,variant.layers+1)
  for (const key of ['gpu','build','threads','context','cache']) assert.equal(g.setup[key],recording[key])
  assert(g.prefill.omitted === 0 && g.decode.omitted === 0 && g.promptTokens === 6)
  assert.equal(g.prefill.count,g.decode.count)
  assert.deepEqual(g.examples.map(n => n.op), ['GET_ROWS','GATED_DELTA_NET','FLASH_ATTN_EXT','MUL_MAT'])
  for (const node of g.examples) {
    for (const pass of ['prefill','decode']) {
      assert(node.index >= 0 && node.index < g[pass].count)
      assert(node[pass].length === 4 && node[pass].every(n => Number.isSafeInteger(n) && n > 0))
    }
  }
  assert.equal(g.examples[0].prefill[1],g.promptTokens)
  assert.equal(g.examples[0].decode[1],1)
  return {file, ...g}
}
