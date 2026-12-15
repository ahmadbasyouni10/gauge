import assert from 'node:assert/strict'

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
