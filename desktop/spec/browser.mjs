import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { basename, extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const example = JSON.parse(readFileSync(new URL('rtx3060.json', import.meta.url), 'utf8'))
// Preserve the original measurements, but use the same current Auto quote
// for this file on both Home and Explore. Rust checks every placement.
const placements = JSON.parse(readFileSync(new URL('catalog-placements.json', import.meta.url)))
export function placement(id) {
  if (!Object.hasOwn(placements,id)) throw new Error(`Refresh catalog placements for ${id}`)
  return structuredClone(placements[id])
}
const catalog = JSON.parse(readFileSync(new URL('../../native/data/models.json', import.meta.url)))
const {model} = example.setup
const current = catalog.models.find(file=>file.id===model.id)
assert.deepEqual(current.files.map(f=>f.sha256),model.files.map(f=>f.sha256))
Object.assign(example.setup,placement(model.id),{model:current})
example.catalogDate = catalog.asOf
example.indexed = catalog.models.length
example.fits = catalog.models.filter(file=>!placements[file.id].blocked).length
const types = {'.html':'text/html', '.css':'text/css', '.js':'text/javascript',
  '.woff2':'font/woff2', '.svg':'image/svg+xml', '.json':'application/json'}

export const fixture = () => structuredClone(example)
// Synthetic outcomes exercise display and navigation only. Native tests
// decide grades. None of these fixtures are bundled in the app.
export function checked(grade = 'cooking', level = 'quick') {
  const original = fixture().setup.last
  const names = ['Chat follow-up','Follow instructions','Extract JSON','Call a tool','Calculate totals','Find two records']
  const expected = {quick:3,standard:5,deep:6}[level]
  const failed = grade === 'cooked'
  const checks = names.slice(0,failed ? 3 : expected).map((name,i) => ({
    name, passed: !failed || i === 0,
    detail: i === 1 && failed ? '<img src=x onerror=alert(1)>' : 'Fixture response',
  }))
  return {...original, id: 'test-'+level, checks, checkLevel:level, checkMs:900,
    verdict:{grade,expected,passed:checks.filter(c=>c.passed).length,
      reason:failed ? 'failed' : grade === 'simmering' ? 'slow' : 'passed'},
    decode: grade === 'simmering' ? 5 : 35, elapsedMs:12000, hasTrace:true,
    reportedLayers:original.layers}
}

export const launch = () => chromium.launch({
  channel: process.env.GAUGE_BROWSER, headless: true,
  args: process.env.GAUGE_HARDWARE_RENDER ? [] : ['--disable-gpu'],
})

export async function screenshot(page, path) {
  // A fixed dialog covers the viewport, even when the underlying page is taller.
  const fullPage = !await page.locator('dialog[open]').count()
  if (fullPage) {
    // After a resize, Edge can capture the card before its offscreen canvas
    // has been composited. Playwright waits for stable frames even with a paused clock.
    for (const canvas of await page.locator('canvas.medium:visible').elementHandles()) {
      try { await canvas.waitForElementState('stable') }
      finally { await canvas.dispose() }
    }
  }
  return page.screenshot({path, fullPage, animations:'disabled'})
}

// Run the normal fixture command and hold only its reply. Other calls, including
// a second request for the same command, stay free to overtake it.
export async function holdNextReply(page, command) {
  const gate = await page.evaluateHandle(command => {
    const bridge = window.__TAURI__.core
    const invoke = bridge.invoke
    const pending = {}
    bridge.invoke = async (name, args) => {
      if (name !== command) return invoke(name, args)
      bridge.invoke = invoke
      const result = await invoke(name, args)
      return new Promise((resolve, reject) => {
        pending.release = (value = result) => resolve(value)
        pending.fail = reject
      })
    }
    return pending
  }, command)
  return {
    wait: () => page.waitForFunction(pending => !!pending.release, gate),
    release: value => gate.evaluate((pending, value) => pending.release(value), value),
    fail: reason => gate.evaluate((pending, reason) => pending.fail(reason), reason),
  }
}

export async function open(browser, options = {}) {
  const home = options.data || fixture()
  const page = await browser.newPage({
    viewport: {width: 1220, height: 820}, reducedMotion: options.motion || 'reduce',
    timezoneId: 'America/New_York', locale: 'en-US',
  })
  // Start at the recorded time and advance polls only when the test asks.
  if (options.manualClock) {
    await page.clock.install({time:new Date(home.machine.at-60000)})
    await page.clock.pauseAt(new Date(home.machine.at))
  }
  page.setDefaultTimeout(4500)
  const errors = []
  const external = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== 'http://gauge.local') {
      external.push(url.origin)
      return route.abort()
    }
    const name = basename(url.pathname) || 'index.html'
    return route.fulfill({path: resolve(dist, name), contentType: types[extname(name)]})
  })
  // This adapter is only in the test process. The application never reads a fixture.
  await page.addInitScript(({home, options}) => {
    window.commands = []
    window.data = home
    window.index = options.index
    window.stage = options.initial || {stage: 'idle'}
    let worker = 0
    const activeId = () => window.stage.sessionId ?? String(worker)
    window.__TAURI__ = {core: {invoke: async (name, args) => {
      window.commands.push({name,args:structuredClone(args)})
      if (options.smoke === 'display' && (name === 'home' || name === 'sample')) home.machine.at = Date.now()
      switch (name) {
        case 'home': {
          if (options.hold) await new Promise(resolve => { window.release = resolve })
          if (options.initialError) {
            const message = options.initialError
            delete options.initialError
            throw new Error(message)
          }
          const picked = window.index?.rows.find(r=>r.setup.model.id===args.choices.selected)
          const setup = picked && !window.swapped ? {...picked.setup,context:args.choices.context} : home.setup
          const choices = options.smoke === 'smallTrial' && picked ? {...args.choices,layers:0} : args.choices
          return structuredClone({...home, choices, setup})
        }
        case 'browse': {
          if (!window.index) throw 'Index unavailable'
          const page = structuredClone({...window.index,choices:args.choices})
          for (const row of page.rows) row.setup.context = args.choices.context
          return page
        }
        case 'rendered': return args.completed ? null : options.smoke ?? null
        case 'board': return structuredClone(options.board ?? {tests:0,elsewhere:0,rows:[]})
        case 'edit_status': return window.pendingEdit ?? null
        case 'sample': return structuredClone(home.machine)
        case 'simulate': {
          if (!options.simulated) throw new Error('No simulation fixture')
          return structuredClone({...options.simulated, choices:args.choices})
        }
        case 'history_page': {
          const runs = window.archive ?? home.history
          const start = args.after === null ? 0 : runs.findIndex(r=>r.id===args.after)+1
          const slice = runs.slice(start,start+40)
          const next = start+slice.length < runs.length ? slice.at(-1).id : null
          return structuredClone({runs:slice,next,skipped:0,reviewable:home.reviewable ?? {}})
        }
        case 'replay': {
          if (options.traceError) throw new Error('Unavailable recording')
          return structuredClone(home.history.find(row => row.id === args.id)?.trace || home.setup.last?.trace || null)
        }
        case 'start': {
          if (options.refusal) throw new Error(options.refusal)
          worker++
          window.stage = args.offer.job === 'test'
            ? {stage: 'verify', fraction: 0.25} : {stage: 'ready', output: ''}
          return
        }
        case 'stop':
          if (args?.sessionId === activeId()) window.stage = {stage:'cancelled'}
          return
        case 'status':
          if (window.disconnected) throw new Error('Transport stopped')
          return structuredClone({sessionId:activeId(),...window.stage})
        case 'send':
          if (args.sessionId !== activeId()) throw new Error('This chat has ended.')
          window.stage = {stage: 'ready', sessionId:activeId(), output: args.text, replyId: args.replyId}
          return
        case 'choose_folder': return {added:0, duplicates:1, skipped:0}
        default: throw new Error('Unexpected command ' + name)
      }
    }}}
  }, {home, options})
  await page.goto('http://gauge.local/')
  if (options.smoke === 'display') await page.locator('.inspector[data-live=true]').waitFor()
  else if (options.smoke === 'trial') await page.locator('[data-action=cancel]').waitFor()
  else if (['defaultTrial','smallTrial','explore'].includes(options.smoke)) {
    // The automatic trial can leave Home before the test can observe it.
    await page.waitForFunction(()=>window.commands.some(c=>c.name==='start'||(c.name==='rendered'&&c.args.completed)))
  }
  else if (!options.hold && !options.initialError && !options.initial) await page.locator('.decision').waitFor()
  await page.evaluate(() => document.fonts.ready)
  const action = name => page.locator(`[data-action="${name}"]`).first()
  const capture = async (name,{viewport=false}={}) => {
    if (!process.env.GAUGE_SHOTS) return
    const dir = resolve(process.env.GAUGE_SHOTS)
    await mkdir(dir, {recursive: true})
    const path = resolve(dir, name + '.png')
    if (viewport) await page.screenshot({path,animations:'disabled'})
    else await screenshot(page,path)
  }
  const close = async () => {
    await page.close()
    assert.deepEqual(errors, [])
    assert.deepEqual(external, [])
  }
  return {page, action, capture, close}
}

// Observe both targets before the document guard runs. A layout change that
// moves the second control away must not turn this into a passing test.
export async function gestureHits(trigger,gesture,at={}) {
  const page = trigger.page()
  await page.evaluate(()=>{
    window.hits=[]
    window.addEventListener('click',e=>{
      const button = e.target.closest('button,input')
      if (button) window.hits.push([button.dataset.action ?? button.dataset.index ?? button.dataset.publish ?? button.type,e.detail])
    },true)
  })
  if (gesture==='double click') {
    await trigger.dblclick({...at,delay:70})
  } else {
    // Independent clicks can both have detail 1 when a new element appears.
    const box = await trigger.boundingBox()
    const x = box.x+(at.position?.x ?? box.width/2)
    const y = box.y+(at.position?.y ?? box.height/2)
    await page.mouse.click(x,y)
    await page.waitForTimeout(100)
    await page.mouse.click(x,y)
  }
  return page.evaluate(()=>window.hits)
}
