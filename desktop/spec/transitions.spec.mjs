import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import {readFileSync} from 'node:fs'
import {open} from './browser.mjs'
import {revisedBlock} from '../dist/prediction.js'

const fixture = () => JSON.parse(readFileSync(new URL('recorded-splits.json', import.meta.url), 'utf8'))
async function holdNextQuote(page) {
  await page.evaluate(() => {
    const bridge = window.__TAURI__.core
    const invoke = bridge.invoke
    bridge.invoke = async (name, args) => {
      if (name === 'home') {
        bridge.invoke = invoke
        const result = await invoke(name, args)
        await new Promise(resolve => { window.continueQuote = resolve })
        return result
      }
      return invoke(name, args)
    }
  })
}

test('a changed budget can withdraw an offer but cannot grant a new one', () => {
  const h = fixture()
  const m = structuredClone(h.machine)
  assert.equal(revisedBlock(h,m),null)
  assert.equal(revisedBlock(h,{...m,busy:true}),'busy')
  assert.equal(revisedBlock(h,{...m,ramAvailable:null}),'memoryUnknown')
  assert.equal(revisedBlock(h,{...m,ramAvailable:64}),'memory')
  assert.equal(revisedBlock(h,{...m,gpus:[]}),'gpuUnknown')
  assert.equal(revisedBlock(h,{...m,diskAvailable:1}),'disk')
  m.gpus[0].free = h.setup.gpuNeeded+h.setup.reserveGpu
  assert.equal(revisedBlock(h,m),null)
  m.gpus[0].free--
  assert.equal(revisedBlock(h,m),'gpu')
  h.setup.blocked = 'disk'
  assert.equal(revisedBlock(h,h.machine),null)
})

test('Home withdraws a stale offer and the preview quotes the displayed file again', async () => {
  const {page,action,capture,close} = await open(browser,{data:fixture()})
  await page.evaluate(() => {
    const {machine,projection} = window.data
    machine.at += 120000
    const g = machine.gpus[0]
    g.free = 512*1024**2
    g.used = 11*1024**3
    projection.points.at(-1).blocked = 'gpu'
  })
  await action('refresh').waitFor({timeout:8000})
  assert.equal(await action('test').count(),0)
  assert.equal(await action('chat').count(),0)
  await capture('offer-changed')
  await page.locator('button[data-action="machine"]').click()
  assert.match(await page.locator('#video .available').textContent(),/over budget/)
  assert.equal(await page.locator('#apply').isDisabled(),true)
  const requests = await page.evaluate(()=>window.commands.filter(c=>c.name==='home').map(c=>c.args.choices))
  assert.equal(requests.at(-1).selected,'q35-9')
  await close()
})

async function recordXray({page, action, capture}, showEntry = false) {
  // The generic bridge opens chat for non-test jobs. Keep the untimed
  // recording pending until the test supplies a stop or a worker failure.
  await page.evaluate(() => {
    const bridge = window.__TAURI__.core
    const invoke = bridge.invoke
    bridge.invoke = async (name,args) => {
      const result = await invoke(name,args)
      if (name === 'start' && args.offer.job === 'xray') {
        window.stage = {stage:'load', job:'xray', fraction:null}
      }
      return result
    }
  })
  await action('setup').click()
  const dialog = page.getByRole('dialog')
  const start = dialog.getByRole('button',{name:'Run X-ray'})
  if (showEntry) {
    await dialog.getByRole('heading',{name:'Space to run'}).evaluate(el=>el.scrollIntoView({block:'start'}))
    const button = await start.boundingBox()
    assert(button.y >= 0 && button.y+button.height <= page.viewportSize().height)
    await capture('xray-setup-fixture')
  }
  await start.click()
  await page.getByRole('heading',{name:'Recording a forward pass'}).waitFor()
  await action('cancel').waitFor()
  assert.equal(await page.locator('progress').getAttribute('value'),null)
  assert.equal(await page.locator('progress').isVisible(),false)
  assert.match(await page.locator('.kicker').innerText(),/Untimed X-ray/i)
  assert.equal(await page.locator('dialog[open], .chat, .xray').count(),0)
}

test('a pending priority change cannot open details or launch the older setup', async t => {
  const ui = await open(browser,{data:fixture()})
  const {page,action,capture} = ui
  t.after(ui.close)
  await holdNextQuote(page)
  await page.locator('[data-value=quiet]').click()
  await page.waitForFunction(()=>window.continueQuote !== undefined)
  assert.ok(await action('setup').isDisabled())
  assert.ok(await action('test').isDisabled())
  assert.equal(await page.locator('main').getAttribute('aria-busy'),'true')
  assert.equal(await page.locator('[data-value=quiet]').getAttribute('aria-pressed'),'true')
  assert.match(await page.locator('.kicker').innerText(),/Checking quiet mode/i)
  await capture('preference-pending-fixture')
  await action('setup').dispatchEvent('click')
  assert.equal(await page.locator('dialog[open]').count(),0)
  await page.evaluate(()=>window.continueQuote())
  await page.locator('[data-value=quiet][aria-pressed=true]').waitFor()
  await recordXray(ui,true)
  const launches = await page.evaluate(()=>window.commands.filter(c=>c.name==='start'))
  assert.equal(launches.length,1)
  assert.equal(launches[0].args.offer.job,'xray')
  assert.equal(launches[0].args.offer.choices.priority,'quiet')
  await capture('xray-recording-fixture')
  await action('cancel').press('Enter')
  await page.getByRole('heading',{name:'X-ray cancelled'}).waitFor()
  assert.match(await page.getByRole('alert').innerText(),/No graph was saved/)
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='stop').length),1)
  await capture('xray-cancelled-fixture')
  await action('home').click()
  await page.locator('[data-value=quiet][aria-pressed=true]').waitFor()
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),1)
})

test('a missing X-ray pass returns to Home without opening a partial graph', async t => {
  const ui = await open(browser,{data:fixture()})
  const {page,action,capture} = ui
  t.after(ui.close)
  await recordXray(ui)
  const error = "The runtime didn't report both forward passes. No trace was saved."
  await page.evaluate(error=>{window.stage={stage:'failed',job:'xray',error}},error)
  await page.getByRole('heading',{name:'Could not finish'}).waitFor()
  assert.equal(await page.getByRole('alert').innerText(),error)
  assert.equal(await page.locator('.xray,.result,.chat,[data-action=cancel]').count(),0)
  await capture('xray-failed-fixture')
  await action('home').press('Enter')
  await action('test').waitFor()
  assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').map(c=>c.args.offer.job)),['xray'])
})

test('a pending file request cannot apply an old file or supersede a return Home',async()=>{
  const {page,action,capture,close} = await open(browser,{data:fixture()})
  await page.locator('button[data-action=machine]').click()
  await holdNextQuote(page)
  await page.locator('#preview-file').selectOption('q25-05')
  await page.waitForFunction(()=>window.continueQuote !== undefined)
  await capture('checking-preview')
  for (const selector of ['#auto','#apply']) {
    assert.equal(await page.locator(selector).isDisabled(),true)
    await page.locator(selector).dispatchEvent('click')
  }
  assert.equal(await page.locator('#apply').isDisabled(),true)
  await action('home').click()
  await page.locator('.decision').waitFor()
  await page.evaluate(()=>window.continueQuote())
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
  assert.ok(await page.locator('.decision').isVisible())
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  await close()
})

test('live readings do not discard a manual draft',async()=>{
  const {page,close} = await open(browser,{data:fixture()})
  await page.locator('button[data-action=machine]').click()
  await page.locator('#layers').press('ArrowLeft')
  await page.evaluate(()=>window.data.setup.layers = 32)
  await page.locator('[data-mode=live]').click()
  await page.locator('.inspector[data-live=true]').waitFor()
  await page.locator('[data-mode=preview]').click()
  assert.equal(await page.locator('#layers').inputValue(),'32')
  const quotes = await page.evaluate(()=>window.commands.filter(c=>c.name==='home').slice(-2))
  assert.deepEqual(quotes.map(c=>[c.args.choices.selected,c.args.choices.layers]),[['q35-9',32],['q35-9',32]])
  await close()
})

test('a gap in telemetry cannot connect two readings',async()=>{
  const {page,close} = await open(browser,{data:fixture()})
  await page.locator('button[data-action=machine]').click()
  await page.locator('[data-mode=live]').click()
  await page.locator('.inspector[data-live=true]').waitFor()
  const path = await page.evaluate(async()=>{
    const {Signal} = await import('/instruments.js')
    const panel = document.querySelector('.telemetry').cloneNode(true)
    const graph = new Signal(panel)
    const gpu = window.data.machine.gpus[0]
    const read = (ms,utilization) => graph.sample({...gpu,ms,utilization})
    read(0,10)
    read(2000,25)
    graph.interrupt()
    read(6000,90)
    const atGap = panel.querySelector('path').getAttribute('d')
    read(8000,40)
    return [atGap,panel.querySelector('path').getAttribute('d')]
  })
  assert.doesNotMatch(path[0],/L/)
  assert.match(path[1],/L/)
  await close()
})

test('heat cannot survive a seek to a missing or cold sensor',async()=>{
  const data = fixture()
  const t = data.setup.last.trace
  t.thermalLimit = 95
  for (const s of t.samples) s.temperature = s.ms < t.promptMs ? null : 93
  const {page,action,close} = await open(browser,{data,motion:'no-preference'})
  await action('record').click()
  await action('replay').click()
  const rail = page.locator('#playhead')
  await rail.waitFor()
  await page.evaluate(()=>{
    const canvas = document.querySelector('#video .spray')
    const ctx = canvas.getContext('2d')
    window.hasInk = () => ctx.getImageData(0,0,canvas.width,canvas.height).data.some(v=>v!==0)
  })
  await page.locator('#pace').selectOption('0.1')
  await rail.fill(String(t.promptMs+100))
  await page.locator('#play').click()
  await page.waitForFunction(()=>window.hasInk())
  await rail.press('Home')
  assert.equal(await page.evaluate(()=>window.hasInk()),false)
  await page.locator('#play').click()
  await page.waitForTimeout(150)
  assert.equal(await page.evaluate(()=>window.hasInk()),false)
  await rail.fill(String(t.doneMs - 100))
  await page.locator('#play').click()
  await page.waitForFunction(()=>window.hasInk())
  await page.getByRole('button',{name:'Replay',exact:true}).waitFor()
  await page.locator('#play').click()
  assert.equal(await page.evaluate(()=>window.hasInk()),false)
  await close()
})
