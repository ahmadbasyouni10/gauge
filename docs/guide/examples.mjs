import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

// The pin covers the reviewed, public export. It cannot verify that the
// private run happened. Nothing from a private working directory is read.
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function reviewed(read, name, digest) {
  const file = 'docs/research/' + name + '.json'
  const data = JSON.parse(read(file))
  assert.equal(sha(data), digest, 'Review the public fields and explanations before updating ' + file)
  return {file, ...data}
}

export const questionNames = source => Array.from(source.matchAll(/\(Task::\w+, "([^"]+)", \d+\),/g), m => m[1])

export function chatStudies(read, catalog, questions) {
  const windows = reviewed(read, 'windows-checks', 'bddc714d79b228806cc87054419351d9797f3ea54ca249dff1b80876ded7d760')
  const linux = reviewed(read, 'chat-summary', 'c23c0ab6642b2c8f24ff73805b94196d5ccdb4314207fe2716a60786e5928582')
  return [windows,linux].map(data => {
    assert.equal(data.checkLevel, 'deep')
    assert.deepEqual(data.checks, questions, 'Review these trials against the current chat suite')
    // Windows records one run per file. Linux keeps repeats. Resolve bytes
    // separately by digest, never by a shared title or another study's row.
    const trials = data.files.flatMap(file => {
      const model = catalog.models.find(m => m.files.length === 1 && m.files[0].sha256 === file.modelSha256)
      assert(model && file.title === model.title && file.quant === model.quant)
      const {bytes} = model.files[0]
      if (data === linux) assert.equal(file.bytes, bytes)
      const {title, quant, modelSha256, requestedLayers, reportedLayers, promptTokens} = file
      return (data === linux ? file.runs : [file]).map(run => {
        const {atUtc, tokensPerSecond, firstMs, checkMs, outcomes, verdict} = run
        assert.equal(atUtc.slice(0,10), data.dateUtc)
        assert.equal(outcomes.length, questions.length)
        const attempted = outcomes.filter(code => code !== null)
        assert.deepEqual(outcomes.slice(0,attempted.length), attempted)
        assert.equal(attempted.filter(code => code === 'pass').length, verdict.passed)
        assert.equal(verdict.expected, questions.length)
        return {title, quant, modelSha256, bytes, requestedLayers, reportedLayers, promptTokens,
          atUtc, tokensPerSecond, firstMs, checkMs, outcomes, verdict}
      })
    })
    const {file, dateUtc, gpu, environment, build, commit, threads, context, cache, output} = data
    return {file, dateUtc, gpu, environment, build, commit, threads, context, cache, output, trials}
  })
}

export function jobStudy(read, catalog, questions) {
  const data = reviewed(read, 'tasks', '21a7dbb99078cd69b0af15944ceaa81edfb1ebd2bc49ebba4a5e5aee450b391d')
  const {file, day, hardware, runtime, jobs, models, trials, revision} = data
  assert.equal(data.schema, 1)
  assert.equal(runtime.method, 'llama-server · writing v1')
  assert.equal(runtime.output, 128)
  const limits = read('native/src/verdict.rs').matchAll(/const (MIN_RATE|FAST_RATE|FIRST_MS): \w+ = ([\d._]+);/g)
  assert.deepEqual(Object.fromEntries(Array.from(limits, ([,key,value]) => [key,Number(value.replaceAll('_',''))])),
    {MIN_RATE:3, FAST_RATE:15, FIRST_MS:2000}, 'Review the job grading rules')
  // The first question comes from chat. Match both its index and the
  // subsequent pair against the ordered suite before naming any answers.
  const focused = read('native/src/checks/focused.rs')
  const suites = focused.matchAll(/const (\w+): Suite = \[\s*SUITE\[(\d+)\],([\s\S]*?)\];/g)
  assert.deepEqual(jobs, Object.fromEntries(Array.from(suites, ([,name,index,body]) =>
    [name.toLowerCase(), [questions[index], ...questionNames(body)]])))
  assert.deepEqual(Object.keys(jobs), ['json','tools','math','recall'])
  assert.equal(models.length, 5)
  const pairs = []
  for (const model of models) {
    const pinned = catalog.models.find(m => m.id === model.id)
    assert.deepEqual(model.sha256, pinned.files.map(part => part.sha256))
    assert.equal(model.title, pinned.title)
    assert.equal(model.quant, pinned.quant)
    assert.equal(model.gpuLayers, pinned.layers + 1)
    for (const job of Object.keys(jobs)) pairs.push(model.id + '/' + job)
  }
  assert.equal(new Set(pairs).size, 20)
  const order = trials.map(run => run.model + '/' + run.job)
  const first = order.slice(0,pairs.length)
  assert.deepEqual(first.toSorted(), pairs.toSorted())
  assert.deepEqual(order.slice(pairs.length), first.toReversed(), 'Run 2 must repeat each pair in reverse order')
  const grader = read('native/src/checks/grade.rs')
  for (const [i, run] of trials.entries()) {
    assert.equal(run.round, i < pairs.length ? 1 : 2)
    assert.equal(new Date(run.at).toISOString().slice(0,10), day)
    assert(i === 0 || run.at > trials[i-1].at)
    for (const n of [run.at, run.prompt, run.firstMs, run.checkMs, run.loadMs, run.elapsedMs]) {
      assert(Number.isSafeInteger(n) && n > 0)
    }
    assert(run.elapsedMs >= run.loadMs + run.firstMs + run.checkMs)
    assert(Number.isFinite(run.decode) && run.decode > 0)
    assert.equal(run.checks.length, 3)
    assert.equal(run.checks.length, jobs[run.job].length)
    for (const {passed, detail} of run.checks) {
      assert.equal(typeof passed, 'boolean')
      const reason = detail.replace(/ \d+ records, \d+ prompt tokens\.$/, '')
      assert(grader.includes('"' + reason + '"'), 'Unknown grader note for ' + run.job)
    }
    // Validate the recorded grade with the unrounded writing sample.
    // The public record omits replies, so this cannot rescore them.
    const missed = run.checks.some(check => !check.passed)
    assert.equal(run.grade, missed || run.decode < 3 ? 'cooked'
      : run.decode < 15 || run.firstMs > 2000 ? 'simmering' : 'cooking')
  }
  return {file, day, hardware, runtime, jobs, models, trials, revision}
}

export function pairedStudies(read, catalog) {
  const windows = reviewed(read, 'paired-summary', '5ce672211fcf2abe0d63e8c49a4110063a4b23fe321b118e1cc3a327891729c7')
  const linux = reviewed(read, 'linux-summary', '5462d865dd18614ca04ee982e5292ba1b8197bf701e5faad1ee4e94ed1e09e59')
  for (const key of ['tasks','clients','policy']) assert.deepEqual(windows[key], linux[key])
  return [windows,linux].map(data => {
    const recipe = data === windows ? 'coding/compare.example.json' : 'coding/variants.example.json'
    const plan = JSON.parse(read(recipe))
    assert.deepEqual(plan.models, data.models.map(({id,gpuLayers,cpuExpertLayers}) =>
      cpuExpertLayers ? {id,gpuLayers,cpuExperts:cpuExpertLayers} : {id,gpuLayers}))
    assert.deepEqual(plan.tasks, data.tasks.map(t => t.id))
    assert.deepEqual(plan.clients, ['opencode','aider'])
    assert.equal(plan.rounds, 2, 'Review the two-round table')
    assert.equal(plan.rounds, data.policy.rounds)
    for (const key of ['context','threads']) assert.equal(plan[key], data.runtime[key])
    checkPairs(data, read, catalog, plan)
    // Keep executable pins and sensor summaries in the linked public files.
    const {file, dateUtc, clients, models, tasks, policy, results} = data
    const {environment, gpu, driver} = data.hardware
    const {build, cuda, context, threads, cache, workingSetMiB} = data.runtime
    return {recipe, file, dateUtc, clients, models, tasks, policy, results,
      windows:data === windows, revision:data.gauge.revision, hardware:{environment, gpu, driver},
      runtime:{build, cuda, context, threads, cache, workingSetMiB}}
  })
}

function checkPairs(data, read, catalog, plan) {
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
  assert.equal(results.length, models.length * plan.clients.length)
  for (const model of models) for (const client of plan.clients) {
    const matches = results.filter(r => r.model === model.id && r.client === client)
    assert.equal(matches.length, 1)
    assert.deepEqual(Object.keys(matches[0].attempts), plan.tasks)
    for (const task of tasks) {
      const attempts = matches[0].attempts[task.id]
      assert.equal(attempts.length, plan.rounds)
      for (const [state, visible, hidden, ms] of attempts) {
        assert(Number.isSafeInteger(ms) && ms > 0)
        if (['budget','truncated','syntaxError'].includes(state)) {
          assert.deepEqual([visible,hidden], [null,null])
          continue
        }
        assert(['changed','unchanged','tokenLimit'].includes(state))
        assert(Number.isInteger(visible) && visible >= 0 && visible <= task.public)
        assert(Number.isInteger(hidden) && hidden >= 0 && hidden <= task.heldOut)
        if (state === 'tokenLimit') assert.equal(visible + hidden, 0)
      }
    }
  }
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
