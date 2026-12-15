import { createHash } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { open } from './browser.mjs'
import { defaults, ranges } from '../dist/fluid.js'

const viewport = {width: 1440, height: 900}
const usage = 'node spec/motion.mjs --data <absolute recommendation.json> --out <new folder> (--record | --frames) [--light] [--headed] [--tune mass=1.2,tension=0.8]'
const hardware = process.env.GAUGE_HARDWARE_RENDER === '1'
const flag = {type: 'boolean'}
const arg = {type: 'string'}

function check(value, why) {
  if (!value) throw new Error(why)
}

async function source(file) {
  check(isAbsolute(file), 'Use the absolute path to a fresh gauge recommend capture.')
  const info = await stat(file)
  check(info.isFile() && info.size <= 64 * 1024 ** 2, 'Use a regular JSON file up to 64 MiB.')
  const raw = await readFile(file)
  let home
  try { home = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')) }
  catch { throw new Error('Cannot parse the captured recommendation.') }
  const {machine, projection, setup} = home ?? {}
  check(Number.isSafeInteger(machine?.at) && machine.at > 0 && setup?.model?.id &&
    Array.isArray(projection?.points) && Array.isArray(home.history), 'Expected a dated gauge recommend capture.')
  check(!machine.unified && projection.points.length > 1, 'Use a model with a separate graphics memory pool.')
  check(!machine.busy, 'The captured reading reports a busy machine. Capture again after the workload ends.')
  return {home, digest: createHash('sha256').update(raw).digest('hex')}
}

function tuning(text) {
  if (!text) return {}
  const values = {}
  for (const pair of text.split(',')) {
    const [key, value, ...suffix] = pair.split('=')
    check(!suffix.length && value?.trim() && Object.hasOwn(ranges, key) && !Object.hasOwn(values, key),
      'Use each named solver control at most once.')
    const [min, max, step] = ranges[key]
    const n = Number(value)
    const offset = (n-min)/step
    check(n >= min && n <= max && Math.abs(Math.round(offset)-offset) < 1e-6,
      `Use ${key} between ${min} and ${max} in steps of ${step}.`)
    values[key] = n
  }
  return values
}

async function prepare(page, light, values) {
  await page.setViewportSize(viewport)
  if (light) await page.locator('[data-action="theme"]').click()
  await page.locator('button[data-action="machine"]').click()
  await page.locator('#layers').waitFor()
  await page.bringToFront()
  if (Object.keys(values).length) {
    await page.keyboard.press('Control+Shift+d')
    const panel = page.locator('#tuning')
    await panel.waitFor()
    check(await panel.locator('select').inputValue() === '', 'Choose the captured computer before recording.')
    for (const [key, value] of Object.entries(values)) {
      const input = panel.locator(`input[name="${key}"]`)
      await input.fill(String(value))
      check(Number(await input.inputValue()) === value, 'The panel rejected a requested setting.')
    }
    await panel.locator('[data-close]').click()
    await panel.waitFor({state:'hidden'})
  }
  await page.evaluate(() => document.fonts.ready)
  await sleep(500)
  return page.evaluate(() => {
    const slider = document.querySelector('#layers')
    const rect = slider.getBoundingClientRect()
    if (document.hidden || rect.bottom > innerHeight || rect.top < 0 || document.documentElement.scrollWidth > innerWidth)
      throw new Error('The full slider must be visible.')
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) throw new Error('Motion is disabled.')
    if (/([A-Z]:\\|\/(Users|home)\/|@\S+\.\w+)/i.test(document.body.innerText))
      throw new Error('Check the displayed hardware labels for personal information.')
    const canvases = [...document.querySelectorAll('.medium')]
    const renderers = canvases.map(canvas => {
      if (canvas.dataset.renderer !== 'webgl2') return {api: canvas.dataset.renderer}
      const gl = canvas.getContext('webgl2')
      const info = gl?.getExtension('WEBGL_debug_renderer_info')
      return {api: 'webgl2', device: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null}
    })
    const stats = window.motionStats = {hidden: false, contextLost: false, input: [], stalls: []}
    // Observe the main thread without recording script URLs or call sites.
    for (const type of ['longtask', 'long-animation-frame']) {
      if (!PerformanceObserver.supportedEntryTypes.includes(type)) continue
      new PerformanceObserver(list => {
        for (const e of list.getEntries()) {
          stats.stalls.push({type, start:e.startTime, ms:e.duration,
            scriptMs:e.scripts?.map(s=>s.duration), renderStart:e.renderStart})
        }
      }).observe({type})
    }
    document.addEventListener('visibilitychange', () => { stats.hidden ||= document.hidden })
    for (const canvas of canvases) canvas.addEventListener('webglcontextlost', () => { stats.contextLost = true })
    slider.addEventListener('input', event => {
      if (event.isTrusted) stats.input.push([performance.now(), slider.valueAsNumber])
    })
    const inset = 12 // Half the native thumb width specified in BIBLE.
    return {renderers, max: Number(slider.max), initial: slider.valueAsNumber,
      left: rect.left + inset, span: rect.width - 2*inset, y: rect.top + rect.height/2}
  })
}

// Drive the native range with real mouse events. The browser sets the layer count.
async function sweep(page, rail, auto) {
  const {max, initial, left, span, y} = rail
  const x = n => left + span * n / max
  let current = initial
  const move = async (layers, duration) => {
    const start = performance.now()
    for (;;) {
      const t = Math.min(1, (performance.now() - start) / duration)
      const fraction = t*t*(3-2*t)
      await page.mouse.move(x(current + fraction*(layers-current)), y)
      if (t === 1) break
      await sleep(4)
    }
    current = layers
  }
  await page.mouse.move(x(initial), y)
  await page.mouse.down()
  try {
    if (!initial) await move(Math.ceil(max/3), 500)
    await move(0, 1350)
    await sleep(420)
    await move(Math.round(max*.74), 900)
    await move(Math.round(max*.2), 460)
    await move(max, 235)
    await sleep(1050)
    await move(auto, 710)
  } finally {
    await page.mouse.up()
  }
}

async function phase(page, task) {
  await page.evaluate(() => new Promise(resolve => {
    const times = []
    const tick = timestamp => {
      times.push(timestamp)
      handle = requestAnimationFrame(tick)
      if (times.length === 1) resolve()
    }
    let handle = requestAnimationFrame(tick)
    window.finishPhase = () => new Promise(done => requestAnimationFrame(() => {
      cancelAnimationFrame(handle)
      done(times)
    }))
  }))
  await task()
  const timestamps = await page.evaluate(() => window.finishPhase())
  check(timestamps.length > 2, 'No usable frame sample.')
  const intervalsMs = timestamps.slice(1).map((ts,i) => ts-timestamps[i])
  check(intervalsMs.every(ms => ms > 0), 'The frame clock did not advance.')
  const sorted = [...intervalsMs].sort((a,b) => a-b)
  const elapsedMs = timestamps.at(-1)-timestamps[0]
  const fps = 1000*intervalsMs.length/elapsedMs
  const percentile = f => sorted[Math.ceil(sorted.length*f)-1]
  return {elapsedMs, fps, p50Ms: percentile(.5), p95Ms: percentile(.95), p99Ms: percentile(.99),
    maxMs: sorted.at(-1), above25Ms: sorted.filter(x => x > 25).length,
    above50Ms: sorted.filter(x => x > 50).length, intervalsMs}
}

async function capture(page, out, sweep) {
  const path = join(out, 'motion.webm')
  const fps = 60
  await page.screencast.start({path, size: viewport, fps, quality: 95})
  try {
    await sleep(720)
    await sweep()
    await sleep(4300)
  } finally {
    await page.screencast.stop()
  }
  const {size} = await stat(path)
  check(size > 0, 'No WebM output.')
  return {encodedFps: fps, bytes: size}
}

async function run({data, out, frames, record, light, headed, tune}) {
  check(data && out && !!frames !== !!record, usage)
  const values = tuning(tune)
  const {home, digest} = await source(data)
  await mkdir(out)
  const browser = await chromium.launch({channel: process.env.GAUGE_BROWSER, headless: !headed,
    args: hardware ? [] : ['--disable-gpu']})
  try {
    const {page, close} = await open(browser, {data: home, motion: 'no-preference'})
    const rail = await prepare(page, light, values)
    const {auto, points} = home.projection
    check(rail.max === points.length-1 && rail.renderers.length === 2 && rail.renderers.every(r => r.api),
      'The two vessels did not load.')
    const report = {mode: record ? 'video' : 'frame-cadence', startedAt: new Date().toISOString(),
      sourceAt: new Date(home.machine.at).toISOString(), sourceSHA256: digest,
      browser: browser.version(), headed: !!headed, hardwareRequested: hardware,
      viewport, tuning: {...defaults, ...values}, renderers: rail.renderers, theme: light ? 'light' : 'dark'}
    const drag = () => sweep(page, rail, auto)
    if (record) {
      report.video = await capture(page, out, drag)
    } else {
      await sleep(4000)
      report.idle = await phase(page, () => sleep(10000))
      report.drag = await phase(page, drag)
      report.settle = await phase(page, () => sleep(4300))
    }
    const {hidden, contextLost, input, stalls} = await page.evaluate(() => window.motionStats)
    check(!hidden && !contextLost, 'Visibility or graphics context was lost. The sample cannot be compared.')
    report.visibleThroughout = true
    const layers = new Set(input.map(([,n]) => n))
    check(layers.has(0) && layers.has(rail.max) && input.at(-1)?.[1] === auto, 'The pointer missed a slider endpoint.')
    report.stalls = stalls.filter(e=>e.start+e.ms>=input[0][0])
      .map(e=>({type:e.type, ms:e.start-input[0][0], duration:e.ms, scripts:e.scriptMs,
        rendering:e.renderStart ? e.start+e.ms-e.renderStart : undefined}))
    report.inputs = input.map(([ms, layer]) => ({ms: ms - input[0][0], layer}))
    report.overBudget = [...layers].some(n => ['gpu', 'memory'].includes(points[n].blocked))
    await close()
    await writeFile(join(out,'motion.json'), JSON.stringify(report, null, 2)+'\n', {flag:'wx'})
    const {inputs, idle, drag: moving, settle, ...summary} = report
    console.log(JSON.stringify({...summary, changes:inputs.length, idleFps:idle?.fps,
      dragFps:moving?.fps, settleFps:settle?.fps}, null, 2))
  } finally {
    await browser.close()
  }
}

try {
  const {values} = parseArgs({options:{data:arg, out:arg, frames:flag, record:flag, light:flag, headed:flag, tune:arg}})
  await run(values)
} catch (error) {
  console.error(error.code ? error.code + ' · ' + usage : error.message)
  process.exitCode = 1
}
