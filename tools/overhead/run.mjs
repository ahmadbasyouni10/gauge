import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { checkGap, gap, name, requireTrial, schedule, sha, study, timeout, validate } from './protocol.mjs'
import { report } from './report.mjs'

const usage = 'node tools/overhead/run.mjs --profile <existing> --model <id> --cli <exe> --desktop <exe> --out <new>'
const options = Object.fromEntries(['profile','model','cli','desktop','out'].map(key => [key, {type:'string'}]))
const json = data => JSON.stringify(data, null, 2)+'\n'

function command(arm, profile, model, output) {
  const env = {...process.env}
  for (const key of Object.keys(env)) {
    if (/^(GAUGE_(HOME|REPORT|TRACE)|WEBVIEW2_USER_DATA_FOLDER)$/i.test(key)) delete env[key]
  }
  env.GAUGE_HOME = profile
  if (arm === 'A') {
    env.GAUGE_TRACE = '0'
    return {args:['test', '--speed-only', '--model', model, '--output', output], env}
  }
  env.GAUGE_TRACE = '1'
  env.GAUGE_REPORT = output
  if (process.platform === 'win32') env.WEBVIEW2_USER_DATA_FOLDER = join(profile, 'WebView2')
  return {args:['--measure-installed', model], env}
}

function execute(file, {args, env}, signal) {
  return new Promise((accept, reject) => {
    const child = spawn(file, args, {
      env, cwd: env.GAUGE_HOME, stdio: ['ignore','ignore','inherit'], shell: false,
      signal, timeout, killSignal: 'SIGKILL', windowsHide: !env.GAUGE_REPORT,
    })
    child.once('error', e => reject(new Error(`Launch failed (${e.code ?? 'unknown'}).`)))
    child.once('close', (code, reason) => {
      if (code === 0) accept()
      else reject(new Error(`Launch stopped (${reason || code}).`))
    })
  })
}

export async function collect({cli, desktop, profile, model, out}, signal, launch = execute, delay = sleep) {
  const binaries = {A: realpathSync(cli), B: realpathSync(desktop)}
  profile = realpathSync(profile)
  out = resolve(out)
  requireTrial(statSync(profile).isDirectory() && Object.values(binaries).every(f => statSync(f).isFile()) &&
    binaries.A !== binaries.B, 'Give an existing profile and two installed executables.')
  const plan = study(model, binaries)
  const manifest = json(plan)
  mkdirSync(out, {mode:0o700})
  const write = (file, data) => writeFileSync(join(out, file), json(data), {flag:'wx', mode:0o600})
  write('plan.json', plan)
  const launches = []
  let reference
  try {
    for (const [i, arm] of [...schedule].entries()) {
      if (i) await delay(gap, undefined, {signal})
      signal.throwIfAborted()
      const path = join(out, name(i)+'.json')
      const cmd = command(arm, profile, model, path)
      if (launch === execute) console.error(name(i), i < 2 ? 'warmup' : 'timed')
      const start = Date.now()
      checkGap(i, start, launches.at(-1))
      await launch(binaries[arm], cmd, signal)
      const end = Date.now()
      const raw = readFileSync(path)
      const run = JSON.parse(raw)
      const receipt = {start, end, sha256:sha(raw)}
      validate(plan, i, run, receipt, reference)
      reference ??= run
      launches.push(receipt)
    }
    requireTrial(json(study(model, binaries)) === manifest, 'Binaries or model catalog changed.')
    write('completed.json', {digest:sha(manifest), launches})
    const result = report(out)
    write('summary.json', result)
    return result
  } catch (error) {
    const invalid = error.code || error instanceof SyntaxError
    const reason = signal.aborted ? 'Cancelled.' : invalid ? 'Missing or malformed file.' : error.message
    const stage = launches.length === schedule.length ? 'Review' : name(launches.length)
    write('stopped.json', {stage, reason, launches})
    throw new Error(`${stage} · ${reason}`)
  }
}

if (import.meta.main) {
  const controller = new AbortController()
  process.once('SIGINT', () => controller.abort())
  process.once('SIGTERM', () => controller.abort())
  try {
    const {values} = parseArgs({options})
    requireTrial(Object.keys(options).every(key => values[key]), usage)
    const result = await collect(values, controller.signal)
    process.stdout.write(json(result))
  } catch (error) {
    console.error(error.code ? `${error.code}. ${usage}` : error.message)
    process.exitCode = 1
  }
}
