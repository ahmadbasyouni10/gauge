import assert from 'node:assert/strict'
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { checkGap, orders, schedule, study, validate } from './protocol.mjs'
import { compare, report } from './report.mjs'
import { collect } from './run.mjs'

// No subprocess or driver calls. These files stand in for the two installed binaries.
const binaries = {A: import.meta.filename, B: new URL('protocol.mjs', import.meta.url)}
const plan = study('q35-9', binaries)
const rates = effect => [...schedule.slice(2)].map((arm,i) =>
  40 * Math.exp(.002*i) * (arm === 'B' ? effect(Math.floor(i/4)) : 1))

function example(i, at = 1000) {
  const hasTrace = schedule[i] === 'B'
  return {
    id: `local-${at}-${plan.identity.slice(0,12)}`, at, identity: plan.identity,
    quant: plan.quant, method: 'llama-server · writing v1', threads: 8,
    cpu: 'Fixture CPU', gpu: 'Fixture GPU', backend: 'cuda', build: 'b13171-win-cuda',
    context: 4096, layers: 33, cpuExperts: 0, depth: 0, cache: 'f16',
    prompt: 45, output: 128, repeats: 1, decode: 52, prefill: 450, elapsedMs: 700,
    apps: ['browser', 'voice chat'], hasTrace,
    trace: hasTrace ? {startedAt:at-600, promptMs:100, doneMs:600,
      samples:[{ms:5}], deltaMs:[500]} : undefined,
  }
}

test('balanced launch order cancels linear drift on the log scale', () => {
  assert.equal(schedule.length, 82)
  assert.equal(orders.filter(o => o === 'ABBA').length, 10)
  const result = compare(rates(() => .995))
  assert.equal(result.verdict, 'equivalent')
  assert.ok(Math.abs(result.desktopChangePercent + .5) < 1e-9)
  assert.equal(compare(rates(() => 1.01)).verdict, 'inconclusive')
  assert.equal(compare(rates(() => .99)).verdict, 'inconclusive')
  assert.equal(compare(rates(() => .97)).verdict, 'outside margin')
  assert.equal(compare(rates(() => 1.03)).verdict, 'outside margin')
})

test('a close average cannot hide wide uncertainty or a missing run', () => {
  const mixed = rates(i => i % 2 ? .95 : 1/.95)
  const result = compare(mixed)
  assert.ok(Math.abs(result.desktopChangePercent) < 1e-9)
  assert.equal(result.verdict, 'inconclusive')
  assert.deepEqual(result, compare(mixed))
  assert.throws(() => compare(mixed.slice(1)))
  assert.throws(() => compare(mixed.with(10, NaN)))
  assert.throws(() => compare(rates(() => Number.MAX_VALUE)))
})

for (const file of ['overhead-3060','overhead-wsl','overhead-0.4']) {
  test(`${file} reproduces the public comparison in launch order`, () => {
    const saved = JSON.parse(readFileSync(new URL(`../../docs/research/${file}.json`,import.meta.url)))
    assert.deepEqual(saved.orders,orders)
    assert.equal(saved.observations.length,schedule.length)
    const inputs = saved.observations.map((row,i) => {
      assert.equal(row.trial,`${String(i+1).padStart(2,'0')}-${schedule[i]}`)
      assert.equal(row.warmup,i < 2)
      if (i) assert(row.at > saved.observations[i-1].at)
      return row.tokensPerSecond
    })
    const computed = compare(inputs.slice(2))
    assert.equal(computed.verdict,saved.verdict)
    assert.deepEqual(computed.marginPercent,saved.marginPercent)
    const readings = r => [r.geometricTokensPerSecond.cli,r.geometricTokensPerSecond.desktop,
      r.desktopChangePercent,...r.pairedBootstrap95Percent,...r.blockChangesPercent]
    const expected = readings(saved)
    assert.equal(readings(computed).length,expected.length)
    readings(computed).forEach((v,i)=>assert.ok(Math.abs(v-expected[i]) < 1e-10))
  })
}

test('reject pauses and reversals of the system clock', () => {
  assert.throws(() => checkGap(1, 200_000, {end:1000}), /Interrupted/)
  assert.throws(() => checkGap(1, 100, {end:1000}), /Interrupted/)
  assert.throws(() => validate(plan, 0, example(0), {start:10, end:181_000}), /window/)
})

test('hardware, model, protocol, freshness, trace and app changes invalidate the session', () => {
  const review = patch => validate(plan, 1, {...example(1), ...patch}, {start:100, end:1100}, example(0))
  for (const patch of [
    {gpu:'Other'}, {cpu:'Another'}, {threads:2}, {identity:'other'}, {quant:'Q8'},
    {layers:0}, {backend:'vulkan'}, {context:8192}, {cache:'q8'}, {build:'b123-win-cuda'},
    {cpuExperts:1}, {prompt:20}, {output:127}, {method:'other'}, {at:99}, {at:1200},
    {apps:['browser']}, {apps:['game']}, {hasTrace:false}, {trace:null},
    {elapsedMs:null}, {decode:0}, {prefill:null}, {repeats:2}, {depth:1},
  ]) assert.throws(() => review(patch), JSON.stringify(patch))
  assert.throws(() => validate(plan, 0, example(1), {start:100,end:1100}))
  assert.throws(() => review({trace:{...example(1).trace, deltaMs:[405,376]}}))
  const reported = (gpuLayers,totalLayers) => review({trace:{...example(1).trace, placement:{gpuLayers,totalLayers}}})
  assert.throws(() => reported(31,33), /different layer split/)
  assert.throws(() => reported(33,32), /different layer split/)
  reported(33,33)
  review({apps:['voice chat','browser']})
})

function sandbox(t, fault) {
  const directory = mkdtempDisposableSync(join(tmpdir(), 'Gauge synthetic Ω '))
  t.after(() => directory.remove())
  const profile = directory.path
  const config = {profile, cli:binaries.A, desktop:binaries.B, model:plan.model, out:join(profile,'private-study')}
  let now = 1700000000000, i = 0
  t.mock.method(Date, 'now', () => now)
  const launch = async (_, {env, args}) => {
    const b = schedule[i] === 'B'
    assert.equal(env.GAUGE_TRACE, b ? '1' : '0')
    const path = b ? env.GAUGE_REPORT : args.at(-1)
    assert.equal(basename(path).endsWith('B.json'), b)
    assert.deepEqual(args, b ? ['--measure-installed',plan.model] : ['test','--speed-only','--model',plan.model,'--output',path])
    if (!b) assert.equal(env.GAUGE_REPORT, undefined)
    now += 1200
    const run = example(i, now-200)
    run.cpu = profile
    if (i < 2) run.decode = b ? 1 : 100
    writeFileSync(path, JSON.stringify(run), {flag:'wx'})
    if (fault === i++) throw new Error('fixture stopped after output')
  }
  return {dir:config.out, submit:(signal = new AbortController().signal) => collect(config, signal, launch, async ms => { now += ms })}
}

test('summary replays exactly, excludes warmups, hides paths and detects changed files', async t => {
  const {dir, submit} = sandbox(t)
  const summary = await submit()
  assert.equal(summary.desktopChangePercent, 0)
  assert.equal(summary.observations.length, 82)
  assert.equal(JSON.stringify(summary).includes('Gauge synthetic'), false)
  assert.deepEqual(report(dir), summary)
  await assert.rejects(submit(), /EEXIST/)
  writeFileSync(join(dir,'03-A.json'), '{}')
  assert.throws(() => report(dir), /Changed report/)
})

test('an aborted study leaves an audit record and launches nothing', async t => {
  const {dir, submit} = sandbox(t)
  await assert.rejects(submit(AbortSignal.abort()), /Cancelled/)
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'stopped.json'))).launches, [])
  assert.throws(() => report(dir))
})

test('a failed process never counts a completed-looking file, and cannot retry or overwrite', async t => {
  const {dir, submit} = sandbox(t, 3)
  await assert.rejects(submit(), /fixture stopped after output/)
  assert.equal(JSON.parse(readFileSync(join(dir,'stopped.json'))).launches.length, 3)
  assert.equal(JSON.parse(readFileSync(join(dir,'04-B.json'))).decode, 52)
  assert.throws(() => report(dir))
})
