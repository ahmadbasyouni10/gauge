import assert from 'node:assert/strict'
import {test, before, after} from 'node:test'
import {readFileSync} from 'node:fs'
import {launch, open} from './browser.mjs'

const data = JSON.parse(readFileSync(new URL('recorded-splits.json', import.meta.url), 'utf8'))
let browser
before(async () => { browser = await launch() })
after(async () => { await browser?.close() })

async function result(page) {
  const done = await page.waitForFunction(() =>
    window.commands.find(c => c.name === 'rendered' && c.args.completed)?.args, null, {timeout: 22000})
  return done.jsonValue()
}

test('ordinary Home leaves the display probe unloaded', async () => {
  const {page, close} = await open(browser, {data})
  await page.waitForFunction(() => window.commands.some(c => c.name === 'rendered'))
  assert.ok(!await page.evaluate(() =>
    performance.getEntriesByType('resource').some(r => r.name.endsWith('/display.js'))))
  await close()
})

test('a model title and Check again are insufficient evidence of an actionable offer', async t => {
  for (const kind of ['busy','disk','runtimeUnavailable','noFit']) {
    const denied = structuredClone(data)
    if (kind === 'busy') denied.machine.busy = true
    else if (kind === 'noFit') denied.fits = 0
    else denied.setup.blocked = kind
    const {page,close} = await open(browser,{data:denied})
    t.after(close)
    await page.waitForFunction(()=>window.commands.some(c=>c.name==='rendered'))
    const ready = await page.evaluate(()=>window.commands.find(c=>c.name==='rendered').args.ready)
    assert.equal(ready,false,kind)
    assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  }
})

test('the fresh CPU trial clicks the indicated file and declines an excessive offer', async t => {
  for (const modelBytes of [5_681_000_000, 6_000_000_001, 0]) {
    const fresh = structuredClone(data)
    fresh.history = []
    fresh.machine.apps = ['browser','voice chat']
    Object.assign(fresh.setup, {bundledCpu:true, backend:'cpu', gpu:null, layers:0, runtimeBytes:0,
      installed:modelBytes===0, modelBytes, last:null, runtimeId:'b13171-win-static-'+'1'.repeat(64)})
    const {page, close} = await open(browser, {smoke:'defaultTrial', data:fresh})
    t.after(close)
    const steps = await page.evaluate(()=>window.commands.filter(c=>c.name==='start'))
    if (modelBytes===0 || modelBytes>6_000_000_000) {
      assert.equal(steps.length,0)
      assert.equal(await page.evaluate(()=>window.commands.find(c=>c.name==='rendered' && c.args.completed).args.ready),false)
    } else {
      await page.locator('[data-action=cancel]').waitFor()
      assert.equal(steps.length,1)
      const {offer} = steps[0].args
      assert.deepEqual(offer.apps, fresh.machine.apps)
      assert.equal(offer.model, fresh.setup.model.id)
      assert.equal(offer.modelBytes, modelBytes)
      assert.equal(offer.choices.selected,null)
      assert.equal(offer.choices.layers,null)
      assert.equal(offer.choices.level,'quick')
    }
  }
})

test('the existing trial route still presses Test once', async () => {
  const {page, close} = await open(browser, {smoke: 'trial', data})
  const offers = await page.evaluate(() =>
    window.commands.filter(c => c.name === 'start').map(c => c.args.offer))
  assert.deepEqual(offers.map(offer => offer.job), ['test'])
  assert.deepEqual(offers[0].apps, data.machine.apps)
  await close()
})

test('display mode follows Live sample updates without starting a workload', async () => {
  const {page, close} = await open(browser, {smoke: 'display', data})
  const {ready, display} = await result(page)
  assert.equal(ready, true)
  assert.equal(display.metric, 'requestAnimationFrame')
  assert.ok(display.visibleThroughout && display.focusedThroughout && display.live)
  assert.ok(display.elapsedMs >= 10000)
  assert.ok(display.intervalsMs.every(ms => ms > 0))
  assert.ok(Math.abs(display.intervalsMs.reduce((a,b) => a+b, 0) - display.elapsedMs) < .001)
  assert.equal(display.callbacksPerSecond, display.intervalsMs.length * 1000 / display.elapsedMs)
  assert.ok(display.readingsUnixMs.length >= 3)
  assert.ok(display.readingsUnixMs.at(-1) > display.startedAtUnixMs)
  assert.equal(display.reducedMotion, true)
  assert.deepEqual(display.viewportCssPx, [1220, 820])
  assert.deepEqual(display.surfaces.map(s => s.id), ['system', 'video'])
  assert.ok(display.surfaces.every(s => s.renderer === '2d' && !s.device && s.widthPx > 0 && s.heightPx > 0))
  const calls = await page.evaluate(() => window.commands.map(c => c.name))
  assert.ok(calls.includes('sample') && !calls.includes('start') && !calls.includes('simulate'))
  await close()
})

test('loss of foreground invalidates the whole measurement', async () => {
  const {page, close} = await open(browser, {smoke: 'display', data})
  await page.waitForFunction(() => window.commands.filter(c => c.name === 'sample').length >= 2, null, {timeout: 8000})
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  const {ready, display} = await result(page)
  assert.equal(ready, false)
  assert.equal(display, undefined)
  await close()
})

test('a paused sensor produces no display report', async () => {
  const {page, close} = await open(browser, {smoke: 'display', data})
  await page.evaluate(() => {window.data.machine.unavailable = true})
  const {ready, display} = await result(page)
  assert.equal(ready, false)
  assert.equal(display, undefined)
  await close()
})
