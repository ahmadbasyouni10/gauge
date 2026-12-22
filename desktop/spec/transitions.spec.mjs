import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import {readFileSync} from 'node:fs'
import {holdNextReply, open} from './browser.mjs'
import {revisedBlock} from '../dist/prediction.js'
import {blocked} from '../dist/format.js'

const fixture = () => JSON.parse(readFileSync(new URL('recorded-splits.json', import.meta.url), 'utf8'))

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
  assert.equal(revisedBlock(h,{...h.machine,busy:true}),'busy')
})

const GiB = 1024**3

test('a one-byte installed memory shortfall cannot be solved by closing apps',()=>{
  const data=fixture()
  const s=data.setup
  s.blocked='memory'
  s.ramNeeded=data.machine.ramTotal-s.reserveRam+1
  assert.match(blocked(data),/Total memory was 1 byte short at the last check\. Closing apps wouldn’t help\. Try a smaller model\./)
})

async function advance(page, updates) {
  const next = await page.evaluate(changes=>{
    const m = window.data.machine
    m.at+=2000
    Object.assign(m,changes)
    return new Date(m.at).toISOString()
  },updates)
  await page.clock.fastForward(2100)
  await page.waitForFunction(stamp=>document.querySelector('#sample')?.dateTime===stamp,next)
}

for (const pool of ['shared','graphics']) {
  test('the '+pool+' estimate stays true when only the reserve remains',async t=>{
    const data = fixture()
    const s = data.setup
    if (pool==='shared') {
      Object.assign(s,{backend:'metal',ramNeeded:6*GiB,gpuNeeded:0,reserveGpu:0})
      Object.assign(data.machine,{platform:'macos',unified:true,ramTotal:128*GiB,ramAvailable:96*GiB})
      Object.assign(data.machine.gpus[0],{backend:'metal',free:null,used:null})
    }
    const {page,action,close} = await open(browser,{data,manualClock:true})
    t.after(close)
    const changes = (n)=>pool==='shared' ? {ramAvailable:s.ramNeeded+s.reserveRam+n} :
      {gpus:[{...data.machine.gpus[0],free:s.gpuNeeded+s.reserveGpu+n,
        used:data.machine.gpus[0].total-s.gpuNeeded-s.reserveGpu-n}]}
    await action('test').focus()
    const reason = page.locator('#offer-reason')
    const quoted = await reason.innerText()
    await advance(page,changes(0))
    assert.equal(await reason.innerText(),quoted)
    assert.match(quoted,pool==='shared' ? /6\.0\sGiB of shared memory/ : /6\.2\sGiB of graphics memory/)
    assert.doesNotMatch(quoted,/left after loading|90\.0\sGiB/)
    assert(await action('test').evaluate(el=>el===document.activeElement && !el.disabled))
    await advance(page,changes(-1))
    assert.equal(await action('test').count(),0)
    assert.match(await page.locator('.decision .kicker').textContent(),pool==='shared' ? /Shared memory was low/ : /Graphics memory was low/)
    assert.match(await reason.innerText(),/1 byte short/)
    await advance(page,{busy:true,appsKnown:true,apps:['browser','game']})
    assert.match(await reason.innerText(),/game or heavy graphics/)
    assert.equal(await action('processor').count(),0)
    await action('open-apps').press('Enter')
    const panel=page.getByRole('dialog')
    assert.match(await panel.innerText(),/Browser, Game[\s\S]+Wait until the game/)
    assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  })
}

test('a Windows loading warning follows the sensor without replacing the quote or focus',async t=>{
  const data=fixture()
  data.setup.loadingRam=6*GiB
  const {page,action,close}=await open(browser,{data,manualClock:true})
  t.after(close)
  const warning=page.locator('#offer-load')
  const button=action('test')
  await button.focus()
  await button.evaluate(el=>window.testAction=el)
  await advance(page,{ramAvailable:7*GiB})
  assert.match(await warning.innerText(),/less than the .*reserve/)
  assert.match(await button.getAttribute('aria-describedby'),/offer-load/)
  await advance(page,{ramAvailable:5*GiB})
  assert.match(await warning.innerText(),/Closing apps can help/)
  await advance(page,{ramAvailable:9*GiB})
  assert.equal(await warning.textContent(),'')
  assert(await warning.isHidden())
  assert(await button.evaluate(el=>el===window.testAction && el===document.activeElement))
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='home').length),1)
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
  await page.locator('#side [data-place=machine]').click()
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
    await dialog.getByRole('heading',{name:'Memory and disk space'}).evaluate(el=>el.scrollIntoView({block:'start'}))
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
  const color = button => button.evaluate(el=>getComputedStyle(el).backgroundColor)
  const ready = await color(action('test'))
  const quote = await holdNextReply(page,'home')
  await page.locator('[data-value=quiet]').click()
  await quote.wait()
  assert.ok(await action('setup').isDisabled())
  assert.ok(await action('test').isDisabled())
  assert.equal(await page.locator('main').getAttribute('aria-busy'),'true')
  assert.equal(await page.locator('[data-value=quiet]').getAttribute('aria-pressed'),'true')
  assert.match(await page.locator('.kicker').innerText(),/Checking quiet mode/i)
  assert.notEqual(await color(action('test')),ready)
  assert.equal(await color(action('test')),await color(page.locator('#side [aria-current=page]')))
  await capture('preference-pending-fixture')
  await action('setup').dispatchEvent('click')
  assert.equal(await page.locator('dialog[open]').count(),0)
  await quote.release()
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
  await page.getByRole('heading',{name:'X-ray stopped'}).waitFor()
  assert.equal(await page.getByRole('alert').innerText(),error)
  assert.equal(await page.locator('.xray,.result,.chat,[data-action=cancel]').count(),0)
  await capture('xray-failed-fixture')
  await action('home').press('Enter')
  await action('test').waitFor()
  assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').map(c=>c.args.offer.job)),['xray'])
})

test('a pending file request cannot apply an old file or supersede a return Home',async()=>{
  const {page,action,capture,close} = await open(browser,{data:fixture()})
  await page.locator('#side [data-place=machine]').click()
  const quote = await holdNextReply(page,'home')
  await page.locator('#preview-file').selectOption('q25-05')
  await quote.wait()
  await capture('checking-preview')
  for (const selector of ['#auto','#apply']) {
    assert.equal(await page.locator(selector).isDisabled(),true)
    await page.locator(selector).dispatchEvent('click')
  }
  assert.equal(await page.locator('#apply').isDisabled(),true)
  await action('home').click()
  await page.locator('.decision').waitFor()
  await quote.release()
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
  assert.ok(await page.locator('.decision').isVisible())
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  await close()
})

test('live readings do not discard a manual draft',async()=>{
  const {page,close} = await open(browser,{data:fixture()})
  await page.locator('#side [data-place=machine]').click()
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
  await page.locator('#side [data-place=machine]').click()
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
    const canvas = document.querySelector('#video canvas')
    const ctx = canvas.getContext('2d')
    // Only the heated slots and fans are this red. The gold contacts stay well below.
    window.glows = () => {
      const {data} = ctx.getImageData(0,0,canvas.width,canvas.height)
      for (let i=0;i<data.length;i+=4) if (data[i+3]>200 && data[i]>data[i+1]+60) return true
      return false
    }
  })
  await page.locator('#pace').selectOption('0.1')
  await rail.fill(String(t.promptMs+100))
  await page.locator('#play').click()
  await page.waitForFunction(()=>window.glows())
  await rail.press('Home')
  assert.equal(await page.evaluate(()=>window.glows()),false)
  await page.locator('#play').click()
  await page.waitForTimeout(150)
  assert.equal(await page.evaluate(()=>window.glows()),false)
  await rail.fill(String(t.doneMs - 100))
  await page.locator('#play').click()
  await page.waitForFunction(()=>window.glows())
  await page.getByRole('button',{name:'Replay',exact:true}).waitFor()
  await page.locator('#play').click()
  assert.equal(await page.evaluate(()=>window.glows()),false)
  await close()
})
