import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { fixture, open, checked, holdNextReply } from './browser.mjs'

test('the included CPU engine has no download or X-ray action',async t => {
  const data = fixture()
  Object.assign(data.setup,{bundledCpu:true,backend:'cpu',gpu:null,layers:0,installed:true,
    runtimeId:'b13171-win-static-'+'a'.repeat(64),runtimeBytes:0,modelBytes:0,gpuNeeded:0,
    ramNeeded:6*1024**3,loadingRam:undefined, last:null})
  data.machine.gpus = []
  data.history = []
  const {page,action,capture,close} = await open(browser,{data})
  t.after(close)
  await action('test').waitFor()
  assert.match(await page.locator('.decision .reason').innerText(),/engine included/)
  assert.match(await page.locator('.test-cost').innerText(),/Already downloaded/)
  await capture('included-cpu')
  await action('setup').click()
  assert.equal(await action('xray').count(),0)
  await page.getByText('CPU engine fingerprint').click()
  const engine = page.locator('details').filter({has:page.getByText('CPU engine fingerprint')})
  assert.equal(await engine.locator('.hash').innerText(),data.setup.runtimeId)
  await page.setViewportSize({width:320,height:760})
  await capture('included-cpu-proof')
  assert(await page.getByRole('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth))
  await page.keyboard.press('Escape')
  await action('test').click()
  await action('cancel').waitFor()
  const {offer} = await page.evaluate(()=>window.commands.find(c=>c.name==='start').args)
  assert.equal(offer.runtime, data.setup.runtimeId)
  assert.equal(offer.runtimeBytes, 0)
})

test('a damaged included engine cannot start a download',async t=>{
  const data = fixture()
  data.setup.bundledCpu = true
  data.setup.blocked = 'cpuPackage'
  const {page,action,close} = await open(browser,{data})
  t.after(close)
  assert.equal(await action('test').count(),0)
  assert.match(await page.locator('.reason').innerText(),/Reinstall Gauge/)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

test('a missing Windows library never promises an engine outside the package',async t=>{
  const data = fixture()
  Object.assign(data.setup,{blocked:'vcRuntime',bundledCpu:false,backend:'cpu',gpu:null,layers:0,last:null})
  const {page,action,close} = await open(browser,{data})
  t.after(close)
  await action('setup').press('Enter')
  const text = await page.getByRole('dialog').innerText()
  assert.match(text,/Visual C\+\+ v14 Redistributable/)
  assert.doesNotMatch(text,/included processor engine/i)
  assert.equal(await action('processor').count(),0)
  assert.equal(await action('test').count(),0)
})

test('one answer from local readings before questions, with the right prior evidence', async () => {
  const {page, action, capture, close} = await open(browser, {hold:true})
  await page.getByRole('status').filter({hasText:'Checking available memory'}).waitFor()
  await capture('loading')
  await page.evaluate(() => window.release())
  await action('test').waitFor()
  assert.equal(await page.getByRole('heading', {level:1}).innerText(), 'Qwen3.5 9B')
  assert.match(await page.locator('.evidence').innerText(), /52\.3 tokens\/s/)
  assert.doesNotMatch(await page.locator('main').innerText(), /Q4_K_M|99 layers|untested|view file/i)
  assert.equal(await page.locator('main .primary').count(), 1)
  await capture('home')
  await page.locator('main [data-action=record]').click()
  const dialog = page.getByRole('dialog')
  assert.match(await dialog.innerText(), /432\.2 tokens\/s/)
  assert.match(await dialog.innerText(), /105 ms/)
  await capture('measurement')
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.action), 'record')
  await action('history').click()
  await capture('history')
  const rows = dialog.locator('.history [data-action="record"]')
  const before = await rows.count()
  await action('results').click()
  await dialog.getByRole('status').filter({hasText:'1 already saved'}).waitFor()
  assert.equal(await rows.count(),before)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  await capture('history-duplicate-import-fixture')
  await page.locator('dialog .history [data-action="record"]').nth(2).click()
  assert.match(await dialog.innerText(), /cache format/)
  assert.match(await dialog.innerText(), /The test didn’t record a conversation limit\./)
  assert.match(await dialog.innerText(), /52\.4 tokens\/s/)
  await capture('different-settings')
  await page.keyboard.press('Escape')
  await action('setup').click()
  assert.match(await dialog.innerText(), /Q4_K_M/)
  await capture('setup')
  await action('models').click()
  const missing = dialog.getByText(/No matching model here/)
  await missing.waitFor()
  await dialog.getByRole('heading',{name:'See the model work, step by step'}).evaluate(el=>el.scrollIntoView({block:'start'}))
  const feedback = await missing.boundingBox()
  assert(feedback.y >= 0 && feedback.y + feedback.height <= page.viewportSize().height)
  assert(await action('models').isEnabled())
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  await capture('model-folder-empty-fixture')
  await page.keyboard.press('Escape')
  await action('theme').click()
  await capture('light')
  await close()
})

test('small windows, high zoom, keyboard focus and optional preferences', async () => {
  const {page, action, capture, close} = await open(browser)
  for (const [width,height] of [[1440,900],[1220,820],[940,720],[800,700],[610,410],[480,540],[380,800],[320,640]]) {
    await page.setViewportSize({width,height})
    const {max, pageWidth, pageHeight, actionBottom, small} = await page.evaluate(() => {
      const doc = document.documentElement
      return {max:doc.scrollWidth, pageWidth:doc.clientWidth, pageHeight:doc.scrollHeight,
        actionBottom:document.querySelector('.primary').getBoundingClientRect().bottom,
        small:[...document.querySelectorAll('button')].filter(b => b.offsetHeight && (b.offsetHeight < 24 || b.offsetWidth < 24)).map(b => b.outerHTML.slice(0,80))}
    })
    assert(max <= pageWidth, `${width}px overflow`)
    assert.deepEqual(small,[])
    if (width === 1220 || width === 1440) assert(pageHeight <= height)
    if (height >= 540) assert(actionBottom <= height)
    if (width <= 610) await capture('home-' + width)
  }
  const speed = page.getByRole('button',{name:'Speed',exact:true})
  await speed.focus()
  await page.keyboard.press('Space')
  await page.locator('[data-value="speed"][aria-pressed="true"]').waitFor()
  assert.equal(await speed.evaluate(e => e === document.activeElement), true)
  const p = await speed.boundingBox()
  assert(p.y >= 0 && p.y + p.height <= 640)
  await action('reserve').click()
  await page.reload()
  await page.locator('[data-value="speed"][aria-pressed="true"]').waitFor()
  assert(await action('reserve').isChecked())
  await close()
})

test('fresh profile gets a transfer quote without starting a download', async () => {
  const data = fixture()
  data.history = []
  data.measured = 0
  data.setup.last = null
  data.setup.installed = false
  data.setup.modelBytes = data.setup.model.files[0].bytes
  const {page, action, capture, close} = await open(browser, {data})
  assert.equal(await action('test').innerText(), 'Download & test')
  assert.match(await page.locator('.test').innerText(), /5\.3\sGiB download/)
  assert.equal(await action('chat').count(), 0)
  assert.equal(await page.evaluate(() => window.commands.some(c=>c.name==='start')),false)
  await capture('first-run')
  await action('history').click()
  await page.getByText('Nothing on the stove.').waitFor()
  await capture('empty-history')
  await action('results').click()
  await page.getByText(/1 already saved/).waitFor()
  await page.keyboard.press('Escape')
  await action('test').click()
  await action('cancel').waitFor()
  const offer = await page.evaluate(() => window.commands.find(c=>c.name==='start').args.offer)
  assert.equal(offer.modelBytes, data.setup.modelBytes)
  assert.equal(offer.diskNeeded, data.setup.diskNeeded)
  assert.ok(offer.diskNeeded > 0)
  assert.equal(offer.layers, data.setup.layers)
  assert.equal(offer.threads, data.setup.threads)
  assert.equal(offer.backend,'cuda')
  assert.equal(offer.model, data.setup.model.id)
  assert(!('url' in offer) && !('path' in offer))
  await close()
})

test('replacing a rejected model asks for the same parts and returns to a fresh quote', async t=>{
  const {page,action,close,capture}=await open(browser)
  t.after(close)
  await action('test').click()
  await action('cancel').waitFor()
  const {id,identity}=await page.evaluate(()=>{
    window.stage={stage:'failed',interruption:'modelCopy',error:'Do not leak raw details'}
    const invoke=window.__TAURI__.core.invoke
    const responses=[null,{added:0},{added:1}]
    window.__TAURI__.core.invoke=async(name,args)=>{
      const reply=await invoke(name,args)
      if (name==='choose_folder') return responses.shift()
      return reply
    }
    const m=window.data.setup.model
    return {id:m.id,identity:m.files.map(f=>f.sha256).join('.')}
  })
  const replace=action('replace-copy')
  await replace.waitFor()
  assert.doesNotMatch(await page.locator('main').innerText(),/raw details/)
  await capture('wrong-copy')
  await replace.press('Enter')
  assert.equal(await page.locator('.folder-status').innerText(),'')
  await page.setViewportSize({width:320,height:690})
  await replace.click()
  await page.getByText(/No complete copy/).waitFor()
  await capture('wrong-copy-small')
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await replace.click()
  await action('test').waitFor()
  const calls=await page.evaluate(()=>window.commands)
  const pick=calls.filter(c=>c.name==='choose_folder')
  assert.equal(pick.length,3)
  for (const c of pick) assert.deepEqual(c.args,{source:'models',replacing:identity})
  assert.equal(calls.filter(c=>c.name==='home').at(-1).args.choices.selected,id)
  assert.equal(calls.filter(c=>c.name==='start').length,1)
  assert.equal(await action('test').innerText(),'Test this model')
  assert.match(await page.locator('.test-cost').innerText(),/Already downloaded/)
  await capture('model-replacement-quote-fixture')
})

test('an occupied engine folder offers a separate quote without starting work',async t=>{
  const data = fixture()
  const miss=checked('cooked')
  data.history=[miss]
  Object.assign(data.setup,{blocked:'runtimeCopy',runtimeId:'',diskNeeded:0,last:miss})
  const {page,action,capture,close} = await open(browser,{data})
  t.after(close)
  assert.equal(await action('test').count(),0)
  assert.equal(await action('chat').count(),0)
  assert.match(await page.locator('.evidence').innerText(),/Earlier Quick chat test/)
  await page.locator('.evidence').click()
  assert.doesNotMatch(await page.getByRole('dialog').innerText(),/Different from the setup on Home/)
  await page.keyboard.press('Escape')
  await capture('engine-blocked')
  await action('setup').click()
  const info=await page.getByRole('dialog').innerText()
  assert.doesNotMatch(info,/llama.cpp ·\s*\n|Additional disk space\s+0/)
  assert.match(info,/Additional disk space\s+Unknown/)
  await page.keyboard.press('Escape')
  await page.evaluate(()=>{
    const invoke=window.__TAURI__.core.invoke
    window.__TAURI__.core.invoke=async(name,args)=>{
      const result=await invoke(name,args)
      if (name==='home' && args.choices.repairEngine) Object.assign(result.setup,{
        blocked:null,alternateEngine:true,failedChecks:true,checkRunId:result.setup.last.id,
        runtimeBytes:128*1024**2,diskNeeded:512*1024**2,runtimeId:result.setup.last.build})
      return result
    }
  })
  const quote = await holdNextReply(page,'home')
  await action('repair-engine').press('Enter')
  await quote.wait()
  assert.equal(await page.locator('main [role=status]').innerText(),'Checking space for a separate engine…')
  assert.equal(await action('test').count(),0)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  await capture('engine-checking-fixture')
  await quote.release()
  await action('test').waitFor()
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  assert.match(await page.locator('.reason').innerText(),/separate copy.*missed an answer/)
  assert.equal(await action('test').innerText(),'Download engine & test')
  assert.match(await page.locator('.test').innerText(),/Model already on disk. Download up to 128\sMiB/)
  assert.match(await page.locator('.evidence').innerText(),/Cooked/)
  await capture('engine-quote')
  await page.setViewportSize({width:320,height:690})
  await capture('engine-quote-small')
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await action('test').click()
  await action('cancel').waitFor()
  const offer=await page.evaluate(()=>window.commands.find(c=>c.name==='start').args.offer)
  assert.equal(offer.choices.repairEngine,true)
  assert.equal(offer.choices.selected,data.setup.model.id)
  assert.equal(offer.alternateEngine,true)
  assert.equal(offer.runtimeBytes,128*1024**2)
  assert.equal(offer.diskNeeded,512*1024**2)
  await page.evaluate(()=>{window.stage={stage:'failed',interruption:'runtimeCopy'}})
  await page.getByText(/Couldn’t verify the second copy/).waitFor()
  assert.equal(await action('repair-engine').count(),0)
  await capture('engine-repair-failed')
  await action('home').click()
  await action('reset').click()
  await action('repair-engine').waitFor()
  const choices=await page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args.choices)
  assert.equal(choices.repairEngine,false)
})

test('a bad engine digest at launch leads to a quote rather than a second transfer',async t=>{
  const {page,action,capture,close}=await open(browser)
  t.after(close)
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(()=>{window.stage={stage:'failed',interruption:'runtimeCopy',error:'PRIVATE'}})
  await action('repair-engine').waitFor()
  assert.doesNotMatch(await page.locator('main').innerText(),/PRIVATE/)
  await capture('engine-unverified')
  await page.evaluate(()=>{window.data.setup.blocked='repairBlocked'})
  await action('repair-engine').click()
  const reason=page.locator('#offer-reason').filter({hasText:/either engine folder/})
  await reason.waitFor()
  assert((await page.locator('#announce').textContent()).includes(await reason.textContent()))
  assert.equal(await action('test').count(),0)
  assert.equal(await action('repair-engine').count(),0)
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),1)
  await capture('engine-no-repair')
})

test('part of a file reduces disk needed but cannot promise a smaller download',async t=>{
  const data=fixture()
  Object.assign(data.setup,{installed:false,modelBytes:data.setup.model.files[0].bytes,
    resumableBytes:1024**3,diskNeeded:data.setup.model.files[0].bytes-1024**3+64*1024**2})
  const {page,action,capture,close}=await open(browser,{data})
  t.after(close)
  assert.match(await page.locator('.test').innerText(),/Up to 5\.3\sGiB download/)
  await action('setup').click()
  const info=page.getByRole('dialog')
  await info.getByText(/of model data is already on disk/).scrollIntoViewIfNeeded()
  assert.match(await info.innerText(),/server may still send the whole file/)
  await capture('partial-download')
})

test('a cancelled or failed transfer never becomes measured', async () => {
  const data = fixture()
  data.setup.installed = false
  data.setup.modelBytes = data.setup.model.files[0].bytes
  const {page, action, capture, close} = await open(browser,{data})
  await action('test').click()
  await page.locator('progress[value]').waitFor()
  await capture('verifying')
  await action('cancel').click()
  await page.getByText('Test cancelled').waitFor()
  await capture('cancelled')
  await action('home').click()
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(() => { window.stage = {stage:'failed', retryDownload:true, error:'Download interrupted. Retry to resume.'} })
  await page.getByText(/Download interrupted/).waitFor()
  await capture('interrupted')
  assert.equal(await action('chat').count(), 0)
  const count = await page.evaluate(() => window.commands.filter(c => c.name === 'stop').length)
  assert.equal(count,1)
  assert.match(await page.locator('main .kicker').innerText(),/Quick chat test/i)
  assert.match(await page.locator('main .note').innerText(),/Up to 5\.3\sGiB to download.*About 1 min after download/)
  await page.getByRole('button',{name:'Retry download & test',exact:true}).click()
  await page.locator('progress[value]').waitFor()
  const offers = await page.evaluate(() => window.commands.filter(c=>c.name==='start').map(c=>c.args.offer))
  assert.equal(offers.length,3)
  assert.deepEqual(offers[2],offers[1])
  await page.evaluate(()=>{window.stage = {stage:'failed',error:'Check free space.'}})
  await page.getByText('Check free space.').waitFor()
  assert.equal(await page.getByRole('button',{name:'Retry download'}).count(),0)
  assert.equal(await action('test').count(),0)
  await capture('transfer-no-retry-fixture')
  await close()
})

test('a completed test opens chat and treats model output as inert text', async () => {
  const {page, action, capture, close} = await open(browser)
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(() => { window.stage = {stage:'generate',fraction:null} })
  await page.getByRole('heading',{name:'Measuring writing speed'}).waitFor()
  await capture('timing')
  assert.equal(await page.locator('svg.device').count(),0)
  await page.evaluate(() => { window.stage = {stage:'complete',run:window.data.setup.last} })
  await action('chat').waitFor()
  await capture('finished')
  await action('chat').click()
  const field = page.getByRole('textbox',{name:'Message'})
  await field.waitFor()
  await capture('chat-ready')
  await page.evaluate(()=>{
    const bridge = window.__TAURI__.core
    const invoke = bridge.invoke
    bridge.invoke = async (name,args) => {
      const result = await invoke(name,args)
      if (name === 'send') {
        window.stage.output = 'For the bike ride\n\n* Two water bottles\n* One bike bell'
        bridge.invoke = invoke
      }
      return result
    }
  })
  await field.fill('Turn this packing note into a list for the bike ride. Two water bottles and one bike bell.')
  await field.press('Enter')
  const answer = page.getByRole('log').getByRole('group',{name:fixture().setup.model.title})
  await answer.filter({hasText:'For the bike ride'}).waitFor()
  assert.equal(await answer.locator('.bullet').count(),2)
  const send = page.getByRole('button',{name:'Send message'})
  assert(await send.isDisabled())
  assert.equal(await field.inputValue(),'')
  await capture('chat-complete-fixture')
  await field.fill('**Answer** <img src=x onerror=alert(1)> ```js\nalert(1)\n```')
  assert(await send.isEnabled())
  await page.keyboard.press('Enter')
  await page.locator('#messages pre').waitFor()
  assert.equal(await page.locator('#messages strong').innerText(), 'Answer')
  assert.equal(await page.locator('#messages img').count(),0)
  assert.match(await page.locator('#messages').innerText(), /onerror=alert/)
  await action('cancel').click()
  await action('test').waitFor()
  assert.equal(await page.locator('#messages').count(),0)
  await close()
})

test('missing sensors leave a reachable memory check on a narrow Home',async t=>{
  const data = fixture()
  data.setup.blocked = 'memoryUnknown'
  data.machine.ramAvailable = null
  const {page,action,capture,close} = await open(browser,{data})
  t.after(close)
  await page.setViewportSize({width:320,height:640})
  assert.match(await page.locator('.decision .kicker').textContent(),/Free memory was unknown/)
  assert.match(await page.locator('.reason').innerText(),/free RAM.*system monitor/)
  const retry = action('refresh')
  assert.equal(await retry.innerText(),'Check again')
  assert.ok(await retry.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight && document.documentElement.scrollWidth<=innerWidth))
  await capture('memory-reading-unavailable-fixture')
  await retry.press('Enter')
  await page.waitForFunction(()=>window.commands.filter(c=>c.name==='home').length===2)
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
  assert.equal(await action('test').count(),0)
  assert.equal(await action('chat').count(),0)
})

test('missing sensors, low storage, busy desktop and incomplete records stay explicit', async () => {
  for (const [kind, text] of [
    ['disk',/disk space\. The last check was about 64 MiB short/],
    ['memory',/was free at the last check\. Close other apps if needed/],
    ['busy',/heavy graphics workload was running at the last check/],
    ['gpuUnknown',/last check couldn’t confirm the graphics card was ready for this test/],
  ]) {
    const data = fixture()
    if (kind === 'busy') data.machine.busy = true
    else data.setup.blocked = kind
    if (kind === 'disk') data.machine.diskAvailable = 64
    if (kind === 'memory') data.machine.ramAvailable = 32
    const {page,action,capture,close} = await open(browser,{data})
    assert.equal(await action('test').count(),0)
    assert.equal(await action('chat').count(),0)
    assert.match(await page.locator('.reason').innerText(),text)
    await capture(kind)
    await close()
  }
  const data = fixture()
  data.machine.gpus[0].temperature = null
  data.machine.gpus[0].used = null
  data.setup.last = data.history[2]
  const {page,action,capture,close} = await open(browser,{data})
  assert.equal(await page.locator('.instrument .assembly').getAttribute('data-level'),'unknown')
  assert.match(await page.locator('.evidence').innerText(),/Imported speed test .*52\.4 tokens\/s\s+This test didn’t check answers\./s)
  assert.equal(await action('chat').count(),0)
  await capture('partial')
  await close()
})

test('a missing Linux library names the Ubuntu package before offering a download', async () => {
  const data = fixture()
  data.machine.platform = 'linux'
  data.setup.blocked = 'libgomp.so.1'
  data.setup.installed = false
  data.setup.modelBytes = data.setup.model.files[0].bytes
  const {page, action, capture, close} = await open(browser, {data})
  assert.match(await page.locator('.reason').innerText(), /libgomp\.so\.1.*Ubuntu.*libgomp1/)
  assert.equal(await action('test').count(), 0)
  assert.equal(await action('chat').count(), 0)
  await capture('linux-openmp')
  await page.evaluate(() => { window.data.setup.blocked = null })
  await action('refresh').click()
  await action('test').waitFor()
  assert.equal(await action('test').innerText(), 'Download & test')
  assert.equal(await page.evaluate(() => window.commands.some(c => c.name === 'start')), false)
  await close()
})

test('initial discovery errors offer recovery and never imply lack of memory', async t => {
  const {page, action, capture, close} = await open(browser, {initialError:'Cannot open saved tests.'})
  t.after(close)
  await action('refresh').waitFor()
  await page.getByRole('heading',{name:'Can’t open test history'}).waitFor()
  assert.match(await page.getByRole('alert').innerText(),/which models already passed/)
  assert.doesNotMatch(await page.locator('main').innerText(),/Error:|memory|VRAM/)
  assert.equal(await action('refresh').innerText(),'Check again')
  await capture('storage-error')
  await action('refresh').press('Enter')
  await page.locator('.decision').waitFor()
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='home').length),2)
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})
