import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkGap, name, orders, requireTrial, schedule, sha, validate } from './protocol.mjs'

const mean = xs => xs.reduce((a,b) => a+b, 0) / xs.length
const change = logRatio => Math.expm1(logRatio) * 100
const repeats = 20_000

// Keep each four-run block intact and preserve the two order counts.
function interval(effects) {
  const strata = ['ABBA', 'BAAB'].map(order => effects.filter((_,i) => orders[i] === order))
  let seed = 0x7ad191ef
  function draw(xs) {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return xs[Math.floor((seed >>> 0) / 2**32 * xs.length)]
  }
  const bootstrap = new Float64Array(repeats)
  for (let n = 0; n < repeats; n++) {
    let total = 0
    for (const group of strata) for (let j = 0; j < group.length; j++) total += draw(group)
    bootstrap[n] = change(total / effects.length)
  }
  bootstrap.sort()
  return [bootstrap[repeats * .025 - 1], bootstrap[repeats * .975]]
}

export function compare(rates) {
  requireTrial(rates.length === orders.length*4 && rates.every(n => Number.isFinite(n) && n > 0),
    'Expected all timed rates.')
  const logs = rates.map(Math.log)
  const effects = orders.map((order, index) => {
    const [first, second, third, fourth] = logs.slice(index*4, index*4+4)
    const innerMinusOuter = ((second-first) + (third-fourth)) / 2
    return order === 'ABBA' ? innerMinusOuter : -innerMinusOuter
  })
  const [low, high] = interval(effects)
  requireTrial(effects.every(v => Number.isFinite(change(v))), 'Invalid speed ratio.')
  const speed = arm => Math.exp(mean(logs.filter((_,i) => schedule[i+2] === arm)))
  // A point or endpoint at the margin cannot establish strict equivalence.
  const epsilon = 1e-10
  const verdict = low > -1+epsilon && high < 1-epsilon ? 'equivalent'
    : high < -1-epsilon || low > 1+epsilon ? 'outside margin' : 'inconclusive'
  return {
    geometricTokensPerSecond: {cli: speed('A'), desktop: speed('B')},
    desktopChangePercent: change(mean(effects)),
    pairedBootstrap95Percent: [low, high], marginPercent: [-1, 1], verdict,
    blockChangesPercent: effects.map(change),
  }
}

export function report(directory) {
  const read = file => readFileSync(join(directory, file))
  const manifest = read('plan.json')
  const plan = JSON.parse(manifest)
  const {digest, launches} = JSON.parse(read('completed.json'))
  const segment = value => typeof value === 'string' && /^[a-zA-Z0-9._-]{1,170}$/.test(value)
    && !value.startsWith('.') && !value.endsWith('.')
  const hex = /^[a-f0-9]{64}$/
  requireTrial(digest === sha(manifest) && plan.protocol === 'gauge.overhead.v1' && plan.schedule === schedule &&
    segment(plan.model) && segment(plan.quant) &&
    typeof plan.identity === 'string' && plan.identity.split('.').every(h => hex.test(h)) &&
    [plan.cli, plan.desktop].every(h => typeof h === 'string' && hex.test(h)) &&
    Array.isArray(launches) && launches.length === schedule.length, 'Incomplete or changed study.')
  const runs = []
  for (let i = 0; i < schedule.length; i++) {
    const launch = launches[i]
    const raw = read(name(i)+'.json')
    requireTrial(sha(raw) === launch.sha256, `${name(i)} · Changed report.`)
    checkGap(i, launch.start, launches[i-1])
    const run = JSON.parse(raw)
    validate(plan, i, run, launch, runs[0])
    runs.push(run)
  }
  const {backend, build, gpu, cpu, context, cache, layers, threads, apps, prompt, output, method, cpuExperts, depth} = runs[0]
  return {
    protocol: plan.protocol, model: plan.model, quant: plan.quant, identity: plan.identity,
    binaries: {cli: plan.cli, desktop: plan.desktop}, device: sha(JSON.stringify([cpu,gpu])),
    backend, build, method, context, cache, layers, cpuExperts, threads, apps, depth, prompt, output, orders,
    ...compare(runs.slice(2).map(r => r.decode)),
    observations: runs.map((run, i) => ({
      trial: name(i), warmup: i < 2, at: run.at, tokensPerSecond: run.decode,
      temperatureC: Number.isFinite(run.temperature) ? run.temperature : null,
    })),
  }
}

if (import.meta.main) {
  try {
    requireTrial(process.argv.length === 3, 'Usage: node tools/overhead/report.mjs <directory>')
    console.log(JSON.stringify(report(process.argv[2]), null, 2))
  } catch (e) {
    console.error((e.code || e instanceof SyntaxError) ? 'Study missing or incomplete.' : e.message)
    process.exitCode = 1
  }
}
