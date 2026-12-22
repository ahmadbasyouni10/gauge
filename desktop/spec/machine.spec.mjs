import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { readFileSync } from 'node:fs'
import { holdNextReply, open } from './browser.mjs'
import { catalog, placement } from './catalog-fixture.mjs'
import { capacity, displayGpu, rateAt } from '../dist/split.js'
import { frame } from '../dist/playback.js'
import { estimate, memoryObservation, sampleWarning, loadWarning } from '../dist/prediction.js'
import { warmth } from '../dist/meter.js'

const capture = () => {
  const h = JSON.parse(readFileSync(new URL('recorded-splits.json',import.meta.url),'utf8'))
  // The original recording predates file identities in the preview picker.
  for (const file of h.projection.files) {
    const match = catalog.models.find(m=>m.id===file.id && m.quant===file.quant)
    assert.equal(match.files.reduce((sum,p)=>sum+p.bytes,0),file.bytes)
    file.identity = match.files.map(p=>p.sha256).join('.')
  }
  // Rebuild the current summary from the original loader event.
  const r = h.setup.last
  h.history.find(t => t.id === r.id).reportedLayers = r.trace.placement.gpuLayers
  return h
}

// The title bar stays over the page, so a control under it is out of view.
const underBar = page => page.locator('#bar').evaluate(el=>el.getBoundingClientRect().bottom)

// The native range can report a plain number even with aria-valuetext set.
async function sliderDescription(page) {
  const session = await page.context().newCDPSession(page)
  try {
    const {nodes} = await session.send('Accessibility.getFullAXTree')
    const slider = nodes.find(n=>!n.ignored && n.role.value==='slider' && n.name?.value==='Where the model runs')
    assert.ok(slider)
    return slider.description?.value
  } finally { await session.detach() }
}

test('preview keeps nearby file sizes distinct from each other and the memory estimate',async t=>{
  const data=capture()
  const {tiny}=JSON.parse(readFileSync(new URL('publisher-files.json',import.meta.url)))
  for(const [i,item] of tiny.data.value.files.slice(0,2).entries())
    data.projection.files.push({id:tiny.choices[i].id,title:'Qwen3.5 0.8B',quant:item.quant,
      bytes:item.files[0].bytes,identity:item.files[0].sha256})
  const {action,page,close}=await open(browser,{data})
  t.after(close)
  await action('machine').click()
  const picker=page.getByLabel('Preview a model')
  assert.match(await picker.textContent(),/Q4_K_M · 0\.50\sGiB.*Q4_K_S · 0\.47\sGiB/s)
})

test('a memory budget preserves unreported bytes, the reserve and unknowns', () => {
  const data = {used:100,total:1000,free:850,add:400,reserve:80}
  const c = capacity(data)
  assert.equal(c.fraction,.1)
  assert.equal(c.addition,.4)
  assert.equal(c.reserve,.08)
  assert.equal(c.gap,.05)
  assert.equal(c.residual,50)
  assert.equal(c.deficit,0)
  assert.equal(capacity({...data,add:771}).deficit,1)
  assert.equal(capacity({...data,free:null}).detail,'Free space unknown')
  assert.equal(capacity({...data,used:null}),undefined)
  assert.equal(warmth({temperature:null,thermalLimit:95}),0)
  assert.equal(warmth({temperature:76,thermalLimit:null}) < 1,true)
  assert.equal(warmth({temperature:94,thermalLimit:95}) > .9,true)
})

test('only the part of the reserve that fits is striped, and the budget includes the full target', () => {
  const GiB = 2**30
  const data = {total:12*GiB,used:10*GiB,add:GiB,reserve:.75*GiB}
  for (const free of [0,.25*GiB,data.reserve-1,data.reserve,data.reserve+1,data.reserve+data.add]) {
    const c = capacity({...data,free})
    assert.equal(c.reserveShortfall,Math.max(0,data.reserve-free))
    assert.equal(c.reserve,Math.min(free,data.reserve)/data.total)
    assert.equal(c.addition,Math.max(0,free-data.reserve)/data.total)
    assert.equal(c.usable,data.used+free-data.reserve)
    assert.equal(c.deficit,data.add+data.reserve-free)
  }
  assert.equal(capacity({...data,free:null}).reserveShortfall,null)
})

test('sensor readings require one matching GPU and runtime', () => {
  const h = capture()
  const gpu = displayGpu(h)
  assert.ok(gpu)
  const alias = {...gpu, name:' '+gpu.name.toUpperCase()+' ', index:4}
  h.machine.gpus.push(alias)
  assert.equal(displayGpu(h),undefined)
  alias.backend = 'vulkan'
  assert.deepEqual(displayGpu(h),gpu)
})

test('measured rates, estimates and gaps stay distinct', () => {
  const h = capture()
  assert.equal(rateAt(h,33).speed,h.setup.last.decode)
  assert.equal(rateAt(h,33).measured,true)
  assert.equal(rateAt(h,12).measured,true)
  const lo = rateAt(h,12).speed, hi = rateAt(h,16).speed
  const middle = rateAt(h,14)
  assert.equal(middle.measured,false)
  assert.equal(middle.speed,1/(.5/lo+.5/hi))
  assert.match(middle.basis,/two tests/)
  const p = h.projection.points
  p[1].measurement = null
  assert.equal(rateAt(h,1),undefined, 'no interpolation across a change of runtime')
  p[33].measurement = null
  assert.equal(rateAt(h,33),undefined,'no extrapolation')
  p[14].blocked = 'gpu'
  assert.equal(rateAt(h,14),undefined,'no speed promises beyond a budget')
})

test('a short run or a changed placement cannot become a time estimate', () => {
  const h = capture()
  const n = h.setup.layers
  const sample = h.history.find(r=>r.id === h.projection.points[n].measurement)
  const predict = (level='quick')=>estimate({...h.setup,last:sample},level,h.machine)
  assert.equal(sampleWarning(sample),null)
  assert.equal(memoryObservation(sample),null)
  assert.match(predict().short,/Allow/,'a speed-only trial has no answer checks')
  // Add a synthetic complete suite to the in-memory copy. The recorded
  // measurement cannot estimate a chat test without a matching level.
  sample.checkLevel = 'quick'
  sample.checks = ['Chat follow-up','Follow instructions','Extract JSON']
    .map(name=>({name,passed:true,detail:'Fixture'}))
  sample.verdict = {grade:'cooking',reason:'passed',passed:3,expected:3}
  h.setup.checkRunId = sample.id
  const {platform,arch,threads,gpus} = h.machine
  sample.environment = {status:'stable',platform,arch,threads,driver:gpus[0].driver}
  assert.match(predict().short,/Allow/,'open apps were not checked')
  h.machine.appsKnown = true
  assert.match(predict().short,/About/)
  assert.match(predict('deep').short,/Allow/)
  for (const changed of [{status:'changed'},{driver:'earlier'},{platform:'other'},{threads:threads+1}]) {
    const before = sample.environment
    sample.environment = {...before,...changed}
    assert.match(predict().short,/Allow/)
    sample.environment = before
  }
  h.machine.apps.push('video')
  assert.match(predict().short,/Allow/,'different apps')
  h.machine.apps.pop()
  assert.match(predict().short,/About/)
  sample.output = 2
  assert.match(sampleWarning(sample),/shorter/)
  assert.match(predict().short,/Allow/)
  assert.equal(rateAt(h,n),undefined)
  sample.output = 128
  delete sample.reportedLayers
  assert.match(sampleWarning(sample),/couldn’t verify how much/)
  assert.equal(rateAt(h,n),undefined)
  sample.reportedLayers = 8
  assert.match(sampleWarning(sample),/placed 8 layers/)
  assert.equal(rateAt(h,n),undefined)
  assert.match(predict().short,/Allow/)
  h.setup.loadingRam = 6*1024**3
  assert.equal(loadWarning(h),null)
  h.machine.ramAvailable = 6*1024**3
  assert.match(loadWarning(h),/Loading may use/)
})

test('reported host change stays separate from the planned working buffers',async()=>{
  const h = capture()
  const t = h.setup.last.trace
  h.setup.loadingRam = h.setup.model.files.reduce((sum,f)=>sum+f.bytes,0)+384*1024**2
  const changed = {ramBytes:t.samples[0].ramAvailable-Math.min(...t.samples.map(s=>s.ramAvailable)),
    vramBytes:Math.max(...t.samples.map(s=>s.vramUsed))-t.samples[0].vramUsed}
  h.setup.last.memoryChange = changed
  h.history.find(r=>r.id===h.setup.last.id).memoryChange = changed
  const {page,action,capture:shot,close} = await open(browser,{data:h})
  await action('setup').click()
  const details = page.locator('.sheet-body')
  assert.match(await details.textContent(),/5\.5\sGiB of system memory/)
  await details.getByText('Memory and disk space').evaluate(node=>node.scrollIntoView({block:'start'}))
  await page.locator('#sheet').evaluate(sheet=>sheet.scrollTop-=100)
  await shot('system-load')
  await action('close').click()
  await page.locator('#side [data-place=machine]').click()
  await page.locator('.method summary').click()
  assert.match(await page.locator('#memory-observed').innerText(),/includes other apps/)
  await page.locator('#layers').press('Home')
  assert.equal(await page.locator('#memory-observed').isVisible(),false)
  await close()
})

test('the split follows cache owners at every stop without shifting the columns', async t => {
  const data = capture()
  const points = JSON.parse(readFileSync(new URL('slider-placements.json',import.meta.url)))
  const index = JSON.parse(readFileSync(new URL('catalog-placements.json',import.meta.url)))
  data.projection.points.forEach((point,n)=>Object.assign(point,points[n]))
  Object.assign(data.setup,index[data.setup.model.id])
  const {page,action,capture:shot,close} = await open(browser,{data})
  t.after(close)
  await action('machine').click()
  await page.locator('.method summary').click()
  const slider = page.locator('#layers')
  const table = page.getByRole('table',{name:/Estimated conversation memory/})
  const cells = table.getByRole('cell')
  const grid = () => cells.evaluateAll(nodes=>nodes.map(el=>[el.offsetLeft,el.offsetTop,el.offsetWidth,el.offsetHeight]))
  for (const width of [1220,320]) {
    await page.setViewportSize({width,height:820})
    await slider.press('Home')
    const positions = await grid()
    assert.equal(positions.length,4)
    for (const [i,{contextMemory:c}] of points.entries()) {
      if (i) await slider.press('ArrowRight')
      assert.deepEqual(await cells.allTextContents(),[c.hostKv,c.deviceKv,c.hostState,c.deviceState].map(n=>(n/2**20).toFixed(2)))
      assert.deepEqual(await grid(),positions)
      if (i===16) await shot('preview-cache-'+width)
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width)
  }
})

test('a replay never assigns zero to a cache buffer that the loader did not report',async t=>{
  const data = capture()
  const last = data.setup.last
  // Stress the renderer with a missing side on an otherwise valid recording.
  last.trace.kvBuffers = {deviceMib:128}
  last.trace.recurrentBuffers = {deviceMib:50.25}
  data.history.find(row=>row.id===last.id).trace = last.trace
  const {page,action,close,capture:shot} = await open(browser,{data})
  t.after(close)
  await action('record').click()
  await action('replay').click()
  await page.locator('.method summary').click()
  const table = page.getByRole('table',{name:'Buffers reported by the loader'})
  for (const width of [1220,320]) {
    await page.setViewportSize({width,height:820})
    assert.deepEqual((await table.getByRole('cell').allTextContents()).slice(-4),['Unknown','128.00','Unknown','50.25'])
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width)
    await shot('replay-cache-'+width+'-fixture')
  }
})

test('seek never reads a future sample or presents chunks as tokens', () => {
  const r = capture().setup.last
  const t = r.trace
  assert.equal(t.tokenMs.length,r.output)
  assert.equal(frame(t,0).sample,0)
  assert.equal(frame(t,t.promptMs-1).phase,'load')
  assert.equal(frame(t,t.promptMs).phase,'read')
  assert.equal(frame(t,t.tokenMs[0]).phase,'write')
  assert.equal(frame(t,t.placement.ms-1).placement,null)
  assert.equal(frame(t,t.placement.ms).placement.gpuLayers,33)
  for (const [i,s] of t.samples.entries()) {
    assert.equal(frame(t,s.ms).sample,i)
    if (i) assert.equal(frame(t,s.ms-1).sample,i-1)
  }
  assert.equal(frame(t,t.doneMs).count,r.output)
  const chunks = {...t, tokenMs:undefined, deltaMs:[3600,3600,3800]}
  assert.equal(frame(chunks,3600).count,2)
  assert.equal(frame(chunks,3599).count,0)
})

for (const phase of ['open','switch','apply']) {
  test('a new file under the same name cannot silently replace the preview on '+phase,async t=>{
    const {page,action,capture:shot,close} = await open(browser,{data:capture()})
    t.after(close)
    if (phase!=='open') {
      await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
      await page.locator('#layers').waitFor()
    }
    await page.evaluate(()=>{
      const invoke=window.__TAURI__.core.invoke
      window.__TAURI__.core.invoke=async (command,args)=>{
        const value=await invoke(command,args)
        if (command==='home') value.setup.model.files[0].sha256='0'.repeat(64)
        return value
      }
    })
    if (phase==='switch') {
      await page.locator('[data-mode="live"]').press('Enter')
      await page.locator('#monitor-status').filter({hasText:'file changed'}).waitFor()
      assert(await page.locator('#apply').isDisabled())
      assert(await page.locator('#layers').isDisabled())
    } else {
      if(phase==='open') await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
      else {
        await page.locator('#layers').press('End')
        await page.locator('#apply').press('Enter')
      }
      await page.getByRole('heading',{name:'File changed'}).waitFor()
      assert.equal(await action('test').count(),0)
    }
    await shot('file-change-'+phase)
    assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
  })
}

for (const live of [true,false]) test(`a changed file can be checked again from ${live ? 'Live' : 'With model'}`,async t=>{
  const data = capture()
  const {page,capture:shot,close} = await open(browser,{data,manualClock:true})
  t.after(close)
  await page.setViewportSize({width:320,height:506})
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  const current = page.locator(live ? '[data-mode=live]' : '[data-mode=preview]')
  const target = page.locator(live ? '[data-mode=preview]' : '[data-mode=live]')
  if (live) await current.press('Enter')
  await page.locator(`[data-live="${live}"]`).waitFor()
  const status = page.locator('#monitor-status')
  const changed = structuredClone(data)
  changed.setup.model.files[0].sha256 = 'f'.repeat(64)
  const warning = 'Catalog file changed. Check it again on Home.'
  const first = await holdNextReply(page,'home')
  await target.press('Enter')
  await first.wait()
  await first.release(changed)
  await status.filter({hasText:warning}).waitFor()
  if (live) {
    const stamp = page.locator('#basis time')
    const initial = await stamp.getAttribute('datetime')
    await page.evaluate(()=>window.data.machine.at+=2000)
    await page.clock.runFor(2100)
    assert.notEqual(await stamp.getAttribute('datetime'),initial)
    assert.equal(await status.textContent(),warning)
    await page.evaluate(()=>window.data.machine.unavailable=true)
    await page.clock.runFor(2100)
    assert.match(await status.textContent(),/file changed.*Readings paused/)
    await shot('live-file-changed-paused-fixture')
    await page.evaluate(()=>window.data.machine.unavailable=false)
    await page.clock.runFor(2100)
    assert.equal(await status.textContent(),warning)
  }
  await shot(`file-changed-${live ? 'live' : 'preview'}-fixture`)
  assert(await target.evaluate(el=>el===document.activeElement))
  const retry = await holdNextReply(page,'home')
  await page.keyboard.press('Enter')
  await retry.wait()
  await retry.fail('Unavailable')
  assert.equal(await status.textContent(),warning)
  if (!live) for (const selector of ['#layers','#auto','#apply']) assert(await page.locator(selector).isDisabled())
  const wrong = structuredClone(data)
  wrong.setup.model.id = 'q25-05'
  for (const staleFirst of [true,false]) {
    const stale = await holdNextReply(page,'home')
    await target.press('Enter')
    await stale.wait()
    const latest = await holdNextReply(page,'home')
    await current.press('Enter')
    await latest.wait()
    if (staleFirst) {
      await stale.release()
      assert.equal(await status.textContent(),'Checking memory…')
    }
    await latest.release(staleFirst ? changed : wrong)
    if (!staleFirst) await stale.release()
    assert.equal(await status.textContent(),warning)
    assert.equal(await current.getAttribute('aria-pressed'),'true')
  }
  await target.press('Enter')
  await page.locator(`[data-live="${!live}"]`).waitFor()
  assert.equal(await status.textContent(),'')
  const requests = await page.evaluate(()=>window.commands.filter(c=>c.name==='home').slice(1).map(c=>c.args.choices.selected))
  assert(requests.every(id=>id===data.setup.model.id))
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

test('a failed preview check survives live samples until a successful retry',async t=>{
  const {page,capture:shot,close} = await open(browser,{data:capture(),manualClock:true})
  t.after(close)
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  await page.locator('[data-mode=live]').press('Enter')
  await page.locator('[data-live=true]').waitFor()
  const pending = await holdNextReply(page,'home')
  await page.locator('[data-mode=preview]').press('Enter')
  await pending.wait()
  await pending.fail('Offline')
  await page.clock.runFor(4100)
  assert.match(await page.locator('#monitor-status').textContent(),/Couldn’t check this model.*Try again/)
  await shot('live-preview-failure-fixture')
  await page.keyboard.press('Enter')
  await page.locator('#layers').waitFor()
  assert.equal(await page.locator('#monitor-status').textContent(),'')
})

test('a failed file change restores the preview and its manual split', async t => {
  const data = capture()
  const {page,action,capture:shot,close} = await open(browser,{data})
  t.after(close)
  const initial = await holdNextReply(page,'home')
  await action('machine').click()
  await initial.wait()
  assert.equal(await page.locator('main [role=status]').innerText(),'Checking memory…')
  assert.equal(await page.locator('.decision,.inspector').count(),0)
  const selection = () => page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args.choices)
  assert.equal((await selection()).selected,data.setup.model.id)
  await shot('inspect-loading-fixture')
  await initial.release()
  const layers = page.locator('#layers')
  await layers.press('ArrowLeft')
  const count = await layers.inputValue()
  const speed = await page.locator('#speed').innerText()
  const file = page.locator('#preview-file')
  const next = await holdNextReply(page,'home')
  await file.focus()
  await file.selectOption('q25-05')
  await next.wait()
  assert.equal((await selection()).selected,'q25-05')
  assert(await layers.isDisabled())
  assert(await page.locator('#apply').isDisabled())
  await next.fail('Could not read the selected file')
  await page.locator('#monitor-status').filter({hasText:'Couldn’t refresh memory. Showing the last reading.'}).waitFor()
  assert(await file.evaluate(el=>el===document.activeElement))
  assert.equal(await file.inputValue(),data.setup.model.id)
  assert.equal(await layers.inputValue(),count)
  assert.equal(await page.locator('#speed').innerText(),speed)
  for (const selector of ['#layers','#auto','#apply']) assert(await page.locator(selector).isEnabled())
  await shot('placement-error-fixture')
  await page.locator('#apply').click()
  await action('test').waitFor()
  const restored = await selection()
  assert.equal(restored.selected,data.setup.model.id)
  assert.equal(restored.layers,Number(count))
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

test('the slider maps left to RAM, right to graphics and applying never starts a job', async () => {
  const {page,action,capture:shot,close} = await open(browser,{data:capture()})
  await page.getByRole('button',{name:'Try a model in this memory'}).click()
  assert.ok((await page.locator('#system').boundingBox()).x < (await page.locator('#video').boundingBox()).x)
  const slider = page.locator('#layers')
  await shot('preview')
  for (const [width,height] of [[1220,820],[940,720],[610,540],[380,820],[320,640]]) {
    await page.setViewportSize({width,height})
    await slider.focus()
    // The resize handler can reveal an offscreen focus before the next paint.
    // Measure from the first settled frame, then require the rail to stay put.
    await (await slider.elementHandle()).waitForElementState('stable')
    const first = await slider.boundingBox()
    assert(first.y>=await underBar(page)+4 && first.y+first.height+4<=height,`Hidden split at ${width} px`)
    const columns = () => page.locator('.breakdown dt:visible').evaluateAll(items =>
      items.map(e => [e.getBoundingClientRect().left,e.getBoundingClientRect().top+scrollY]))
    const atRight = await columns()
    await slider.press('Home')
    assert.deepEqual(await columns(),atRight,'Memory legend moved at '+width+' px')
    assert.equal(await page.locator('#video .breakdown dd').nth(1).textContent(),'0.0\u00a0GiB')
    assert.match(await page.locator('#video .amount').innerText(),/GiB in use/)
    assert.equal(await page.locator('output').textContent(),'Processor only')
    await slider.press('End')
    assert.match(await page.locator('#video .amount').innerText(),/GiB combined/)
    assert.match(await page.locator('output').textContent(),/33 of 33/)
    const next = await slider.boundingBox()
    assert.equal(first.y,next.y)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    if (width === 380) await shot('preview-narrow')
  }
  await slider.press('ArrowLeft')
  await slider.press('ArrowLeft')
  await slider.press('ArrowLeft')
  assert.match(await page.locator('#speed-note').textContent(),/Estimated/)
  await page.locator('#apply').click()
  await action('test').waitFor()
  const sent = await page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args.choices)
  assert.equal(sent.layers,30)
  assert.equal(sent.selected,'q35-9')
  assert.ok(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
  await action('reset').click()
  await close()
})

test('zooming with the keyboard on the split keeps the placement in reach',async t=>{
  const {page,close,capture:shot} = await open(browser,{data:capture()})
  t.after(close)
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  const slider = page.locator('#layers')
  const roof = await underBar(page)
  await slider.press('ArrowLeft')
  for (const [width,height] of [[610,410],[320,350],[240,270],[800,421],[801,270],[1200,480]]) {
    await page.setViewportSize({width,height})
    await page.keyboard.press('Home')
    assert.equal(await slider.inputValue(),'0')
    for (const key of ['End','PageDown','ArrowLeft']) {
      await page.keyboard.press(key)
      const state = await slider.evaluate(el=>{
        const {top,bottom} = el.getBoundingClientRect()
        const output = document.querySelector('.ends').getBoundingClientRect()
        return {focused:el===document.activeElement,top,bottom,output:output.bottom}
      })
      assert(state.focused && state.top>=roof+4 && state.bottom+4<=height && state.output<=height,
        width+' px '+JSON.stringify(state))
    }
    if (width===610 || width===240) await shot('keyboard-split-resized-'+width,{viewport:true})
    await page.evaluate(()=>scrollTo(0,0))
  }
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

test('at 200% zoom each memory reading stays under its own vessel while moving layers',async t=>{
  const {page,close} = await open(browser,{data:capture(),manualClock:true})
  t.after(close)
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  const slider = page.locator('#layers')
  // The minimum 480 × 540 window has 240 × 270 CSS pixels at double zoom.
  const readings = page.locator('.breakdown dt:visible, .breakdown dd:visible')
  for (const [width,height] of [[240,270],[264,270],[288,270],[312,270],[320,540],[390,540]]) {
    await page.setViewportSize({width,height})
    await page.locator('[data-mode=preview]').focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    const view = await slider.evaluate(el=>{
      const style = getComputedStyle(el)
      const edge = el.getBoundingClientRect().top - parseFloat(style.outlineOffset) - parseFloat(style.outlineWidth)
      const roof = document.querySelector('#bar').getBoundingClientRect().bottom
      const gap = edge - document.querySelector('.split h2').getBoundingClientRect().bottom
      const visible = [...document.querySelectorAll('.part figcaption span,.part .assembly,.ends')].every(item=>{
        const {top,bottom,height} = item.getBoundingClientRect()
        return height > 0 && top >= roof && bottom <= innerHeight
      })
      return {focused:el===document.activeElement,visible,gap}
    })
    assert(view.focused && view.visible && view.gap >= 8,width+' px '+JSON.stringify(view))
    let baseline
    for (const key of ['ArrowLeft','Home','ArrowRight','End']) {
      await slider.press(key)
      const layout = await readings.evaluateAll(items=>{
        const spills = items.filter(item=>{
          const vessel = item.closest('.part').getBoundingClientRect()
          const text = document.createRange()
          text.selectNodeContents(item)
          const {left,right} = text.getBoundingClientRect()
          return left < vessel.left || right > vessel.right
        }).map(item=>item.innerText)
        const positions = [...items,...document.querySelectorAll('.usable,.available,#layers,#speed,#apply')]
          .map(el=>[el.getBoundingClientRect().left,el.getBoundingClientRect().top+scrollY])
        return {spills,positions,count:items.length,width:document.documentElement.scrollWidth}
      })
      assert.deepEqual(layout.spills,[],width+' px, '+key)
      assert.equal(layout.count,14)
      assert.equal(layout.width,width)
      baseline ??= layout.positions
      assert.deepEqual(layout.positions,baseline,width+' px, '+key)
    }
  }
})

test('an unknown speed, a measurement and a warning keep the same reading and review columns',async t=>{
  const data = capture()
  const [cpu,next] = data.projection.points
  data.machine.ramTotal = 192*2**30
  data.machine.ramAvailable = cpu.ramNeeded+cpu.reserveRam-1023
  cpu.blocked = 'memory'
  next.measurement = null
  const {page,close} = await open(browser,{data,manualClock:true})
  t.after(close)
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  const slider = page.locator('#layers')
  const readings = page.locator('.memory-scale > span,.breakdown dd:visible,#layers,.ends output,#speed,#speed-note,#apply')
  const layout = () => readings.evaluateAll(items=>items.map(el=>{
    const {left,top,width,height} = el.getBoundingClientRect()
    return [left,top+scrollY,width,height]
  }))
  for (const width of [320,390,480,640,820,981,1220]) {
    await page.setViewportSize({width,height:640})
    await page.emulateMedia({forcedColors:width===390 ? 'active' : 'none'})
    await slider.press('Home')
    assert.equal(await page.locator('#system .available').innerText(),'1023 bytes over budget')
    const before = await layout()
    await slider.press('ArrowRight')
    assert.equal(await page.locator('#speed').innerText(),'Speed unknown')
    assert.deepEqual(await layout(),before,'Unknown at '+width+' px')
    await slider.press('End')
    assert.match(await page.locator('#speed-note').innerText(),/^Measured/)
    assert.deepEqual(await layout(),before,'Measured at '+width+' px')
  }
})

test('manual placement stays explicit even when it happens to equal Auto',async()=>{
  const {page,close} = await open(browser,{data:capture()})
  const inspect = () => page.locator('#side [data-place=machine]').click()
  const slider = page.locator('#layers')
  const apply = async () => {
    await page.locator('#apply').click()
    await page.locator('.decision').waitFor()
    return page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args.choices.layers)
  }
  await inspect()
  await slider.press('Home')
  await slider.press('End')
  assert.equal(await apply(),33)
  await inspect()
  await slider.press('Home')
  await page.locator('#auto').click()
  assert.equal(await apply(),null)
  await close()
})

test('switching previews rejects an equal-size replacement of the second part before any job',async t=>{
  const data = capture()
  const {page,close} = await open(browser,{data,manualClock:true})
  t.after(close)
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  const picker = page.getByLabel('Preview a model')
  await picker.waitFor()
  const changed = structuredClone(data)
  const model = structuredClone(catalog.models.find(m=>m.id==='q4-35'))
  assert.equal(model.files.length,2)
  model.files[1].sha256 = 'f'.repeat(64)
  Object.assign(changed.setup,placement(model.id),{model})
  const reply = await holdNextReply(page,'home')
  await picker.selectOption(model.id)
  await reply.wait()
  assert(await page.locator('#apply').isDisabled())
  await reply.release(changed)
  await page.locator('#monitor-status').filter({hasText:'file changed'}).waitFor()
  assert.equal(await picker.inputValue(),data.setup.model.id)
  assert(await page.locator('#apply').isDisabled())
  await page.locator('#apply').dispatchEvent('click')
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
})

test('only an explicit processor choice survives a new file, including a trip through Home',async t=>{
  const data = capture()
  const next = catalog.models.find(m=>m.id==='q35-4')
  const adapter = {gpu:'AMD Radeon',backend:'vulkan'}
  const points = JSON.parse(readFileSync(new URL('slider-placements.json',import.meta.url)))
  Object.assign(data.machine,{platform:'linux',cpu:'Simulated processor'})
  Object.assign(data.machine.gpus[0],{name:adapter.gpu,vendor:'amd',backend:adapter.backend,driver:null})
  data.history = []
  Object.assign(data.projection,adapter)
  data.projection.points.forEach((point,n)=>Object.assign(point,points[n],{measurement:null}))
  Object.assign(data.setup,adapter,placement(data.setup.model.id),{last:null,runtimeId:'fixture-vulkan'})
  const {page,capture:shot,close} = await open(browser,{data,manualClock:true})
  t.after(close)
  const inspect = () => page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  const slider = page.locator('#layers')
  const picker = page.getByLabel('Preview a model')
  const check = async layers=>{
    const reply = await holdNextReply(page,'home')
    await picker.selectOption(next.id)
    await reply.wait()
    const sent = await page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args.choices)
    assert.deepEqual([sent.selected,sent.layers],[next.id,layers])
    assert(await page.locator('#apply').isDisabled())
    return reply
  }
  const unavailable = async layers=>{
    const reply = await check(layers)
    await reply.fail('Unavailable')
  }
  await inspect()
  await slider.press('ArrowLeft')
  await unavailable(null)
  await page.locator('#auto').press('Enter')
  await unavailable(null)
  await slider.press('Home')
  await unavailable(0)
  assert.equal(await slider.inputValue(),'0')
  const unexpected = structuredClone(data)
  Object.assign(unexpected.setup,placement(next.id),{model:next})
  const wrongDevice = await check(0)
  await wrongDevice.release(unexpected)
  assert.match(await page.locator('#monitor-status').textContent(),/Couldn’t confirm a processor-only setup/)
  assert.equal(await picker.inputValue(),data.setup.model.id)
  await page.evaluate(()=>{
    const {setup,projection} = window.data
    Object.assign(setup,projection.points[0],{backend:'cpu',layers:0,gpu:null,runtimeId:'fixture-cpu'})
  })
  await page.locator('#apply').press('Enter')
  await page.locator('.decision').waitFor()
  await inspect()
  assert.equal(await slider.inputValue(),'0')
  // The two fixture models have the same context buffers and different weights.
  await page.evaluate(({model,full})=>{
    const {setup,projection} = window.data
    const size = m=>m.files.reduce((sum,f)=>sum+f.bytes,0)
    projection.points[0].ramNeeded += size(model)-size(setup.model)
    Object.assign(projection.points.at(-1),full)
    Object.assign(setup,projection.points[0],{model,installed:false,modelBytes:size(model),loadingRam:full.loadingRam})
  },{model:next,full:placement(next.id)})
  const accepted = await check(0)
  await accepted.release()
  await page.locator('.picker span').filter({hasText:next.title}).waitFor()
  assert.equal(await page.locator('output').innerText(),'Processor only')
  await shot('processor-new-file-fixture')
  await page.locator('#apply').press('Enter')
  await page.locator('.decision').waitFor()
  assert.match(await page.locator('.decision .kicker').innerText(),/on your processor/i)
  const choices = await page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args.choices)
  assert.deepEqual([choices.selected,choices.layers],[next.id,0])
  await shot('processor-new-file-home-fixture')
  await page.evaluate(()=>window.data.projection.auto=0)
  await inspect()
  await page.locator('#auto').press('Enter')
  assert.equal(await slider.inputValue(),'0')
  const automatic = await holdNextReply(page,'home')
  await picker.selectOption(data.setup.model.id)
  await automatic.wait()
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args.choices.layers),null)
  await automatic.fail('Unavailable')
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

for (const failure of ['driver','device']) test(`a lost ${failure} preserves the GPU choice until the processor is accepted`,async t=>{
  const {page,capture:shot,close} = await open(browser,{data:capture()})
  t.after(close)
  const layers = page.locator('#layers')
  const applied = () => page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args.choices.layers)
  await page.getByRole('button',{name:'Try a model in this memory'}).click()
  await layers.press('Home')
  await layers.press('ArrowRight')
  await layers.press('ArrowRight')
  await page.evaluate(failure=>{
    const {setup,projection,machine} = window.data
    setup.layers = 2
    projection.auto = 0
    if (failure === 'driver') {
      machine.platform = 'linux'
      setup.graphicsIssue = setup.blocked = 'libcuda.so.1'
      for (const p of projection.points.slice(1)) p.blocked = setup.graphicsIssue
    } else {
      machine.gpus = []
      setup.blocked = 'gpuUnknown'
      setup.backend = 'cpu'
      projection.gpu = projection.backend = setup.gpu = null
      projection.points.length = 1
    }
  },failure)
  for (let i=0;i<2;i++) {
    await page.locator('[data-mode="live"]').press('Enter')
    await page.locator('[data-live="true"]').waitFor()
    assert.equal(await applied(),2)
    await page.locator('[data-mode="preview"]').press('Enter')
    await page.locator('[data-live="false"]').waitFor()
    assert.equal(await applied(),2)
  }
  await shot(`processor-lost-${failure}-fixture`)
  if (failure === 'driver') {
    assert.equal(await layers.inputValue(),'2')
    assert.equal(await page.locator('#speed').innerText(),'GPU blocked')
    assert.match(await page.locator('#speed-note').innerText(),/NVIDIA library missing.*Choose Auto/)
    assert.equal(await sliderDescription(page),await page.locator('#speed-note').innerText())
    assert.match(await page.locator('#video .available').innerText(),/GiB free at check/)
    assert.equal(await page.locator('#apply').isEnabled(),false)
    await page.locator('#auto').press('Enter')
    assert.equal(await layers.inputValue(),'0')
    assert.match(await sliderDescription(page),/^Move right/)
  } else {
    assert.equal(await layers.count(),0)
    assert.equal(await page.locator('#apply').innerText(),'Review processor')
    assert.match(await page.locator('#speed-note').innerText(),/Measured on processor/)
    assert.match(await page.locator('.no-split').innerText(),/estimate shows the same model on your processor/)
  }
  await page.evaluate(()=>{
    Object.assign(window.data.setup,{layers:0,backend:'cpu',gpu:null,blocked:null,gpuNeeded:0,last:null})
  })
  await page.locator('#apply').press('Enter')
  await page.locator('.decision').waitFor()
  assert.equal(await applied(),failure === 'driver' ? null : 0)
  assert.ok(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

test('an oversized split spills without becoming an offer or a launch',async()=>{
  const h = capture()
  // Deliberately reduce the fixture budget. These states never become evidence.
  h.machine.gpus[0].free = 2*1024**3
  const p = h.projection.points.at(-1)
  p.blocked = 'gpu'
  const {page,capture:shot,close} = await open(browser,{data:h})
  await page.locator('#side [data-place=machine]').click()
  assert.equal(await page.locator('#video').getAttribute('data-over'),'true')
  assert.match(await page.locator('#video .available').innerText(),/over budget/)
  assert.equal(await page.locator('#apply').isDisabled(),true)
  assert.equal(await page.locator('#speed').innerText(),'Over budget')
  assert.match(await sliderDescription(page),/^Graphics memory 4\.9\sGiB over budget\. Move toward the processor\.$/)
  const unsafe = await page.locator('.marks b').first().boundingBox()
  assert.ok(unsafe && unsafe.width > 0 && unsafe.height >= 8)
  await shot('preview-over')
  await close()
})

test('keyboard placement reads the current deficit and only announces advice when the problem changes',async t=>{
  const h = capture()
  const {points} = h.projection
  const placements = JSON.parse(readFileSync(new URL('slider-placements.json',import.meta.url)))
  const card = h.machine.gpus[0]
  card.free = 6*2**30
  card.used = card.total-card.free
  h.machine.ramAvailable = placements[0].ramNeeded+points[0].reserveRam-1
  for (const [n,p] of points.entries()) {
    Object.assign(p,placements[n],{measurement:null})
    p.blocked = p.gpuNeeded+p.reserveGpu>card.free ? 'gpu' :
      p.ramNeeded+p.reserveRam>h.machine.ramAvailable ? 'memory' : null
  }
  const layers = h.projection.auto = points.findLastIndex(p=>!p.blocked)
  Object.assign(h.setup,points[layers],{layers,last:null})
  h.history = []
  const {page,capture:shot,close} = await open(browser,{data:h})
  t.after(close)
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  const slider = page.getByRole('slider',{name:'Where the model runs'})
  await page.locator('#split-alert[role=status]').evaluate(el=>{
    window.spoken = []
    new MutationObserver(()=>window.spoken.push(el.textContent)).observe(el,{childList:true})
  })
  await slider.press('ArrowRight')
  assert.match(await sliderDescription(page),/^Graphics memory under 0\.1\sGiB over budget\. Move toward the processor\.$/)
  await shot('split-first-crossing')
  await slider.press('ArrowRight')
  await slider.press('End')
  assert.match(await sliderDescription(page),/^Graphics memory 0\.4\sGiB over budget\. Move toward the processor\.$/)
  await slider.press('Home')
  assert.equal(await sliderDescription(page),'System memory 1 byte over budget. Move toward the GPU.')
  await shot('split-system-short')
  await slider.press('ArrowRight')
  assert.match(await sliderDescription(page),/^Move right/)
  await slider.press('ArrowRight')
  assert.deepEqual(await page.evaluate(()=>window.spoken),[
    'Graphics memory over budget. Move toward the processor.', 'System memory over budget. Move toward the GPU.', 'Within budget.',
  ])
  assert(await page.locator('#apply').isEnabled())
  assert(await slider.evaluate(el=>el===document.activeElement && !window.commands.some(c=>c.name==='start')))
})

test('a missing reading names the unknown pool without claiming a shortfall',async t=>{
  const h = capture()
  h.machine.ramAvailable = null
  for (const p of h.projection.points) p.blocked = 'memoryUnknown'
  const {page,action,close} = await open(browser,{data:h})
  t.after(close)
  await action('machine').click()
  await page.locator('#layers').press('Home')
  assert.equal(await sliderDescription(page),'Free system memory is unknown.')
  assert.equal(await page.locator('#speed-note').innerText(),'Free system memory is unknown.')
  assert.equal(await page.locator('#split-alert').textContent(),'Free system memory is unknown.')
  assert(await page.locator('#apply').isDisabled())
})

const refreshMemory = 'Close other apps, then switch to Live and back.'

test('reserve labels distinguish a shortfall from a target down to one byte at 320 px', async t => {
  const h = capture(), GiB = 2**30
  // A quarter GiB remains on the card and system memory is one byte below its target.
  Object.assign(h.machine.gpus[0], {used:11.75*GiB,free:.25*GiB})
  h.machine.ramAvailable = 2*GiB-1
  for (const p of h.projection.points) p.blocked = p.gpuNeeded ? 'gpu' : 'memory'
  const {page,action,capture:shot,close} = await open(browser,{data:h})
  t.after(close)
  await action('machine').click()
  const slider = page.locator('#layers')
  const reserve = id => page.locator('#'+id+' .breakdown > div').filter({hasText:'Reserve'}).locator('dd')
  const video = reserve('video')
  await slider.press('End')
  await page.locator('#split-alert').evaluate(el=>{
    window.spoken = []
    new MutationObserver(()=>window.spoken.push(el.textContent)).observe(el,{childList:true})
  })
  await slider.press('ArrowLeft')
  await slider.press('End')
  assert.deepEqual(await page.evaluate(()=>window.spoken),[])
  assert.equal(await video.textContent(),'0.5\u00a0GiB short')
  assert.match(await video.getAttribute('title'),/268,435,456 of 805,306,368 bytes/)
  assert.match(await video.getAttribute('aria-label'),/Target 0\.8\sGiB\. Short by 0\.5\sGiB/)
  assert.equal(await reserve('system').textContent(),'<0.1\u00a0GiB short')
  assert.match(await reserve('system').getAttribute('title'),/2,147,483,647 of 2,147,483,648 bytes/)
  assert.match(await reserve('system').getAttribute('aria-label'),/Short by under 0\.1\sGiB/)
  await page.locator('.method summary').click()
  const detail = page.locator('#reserve-detail')
  assert.match(await detail.innerText(),/Graphics memory.*268,435,456 of 805,306,368 bytes/)
  assert.match(await detail.innerText(),/System memory.*2,147,483,647 of 2,147,483,648 bytes/)
  await page.locator('.method summary').click()
  assert.equal(await page.locator('#video .allocation i').nth(1).evaluate(el=>el.style.width),'0%')
  for (const width of [1220,940,610,380,320]) {
    await page.setViewportSize({width,height:820})
    const aligned = await page.locator('.breakdown dd:visible').evaluateAll(nodes =>
      nodes.every(el => el.getBoundingClientRect().right <= el.closest('figure').getBoundingClientRect().right+1))
    assert(aligned,'Reserve text exceeds the memory column at '+width+' px')
    assert.equal(await page.locator('#speed-note').innerText(),refreshMemory)
    assert.equal(await page.locator('#split-alert').textContent(),'System and graphics memory over budget. '+refreshMemory)
    assert.equal((await sliderDescription(page)).replaceAll('\u00a0',' '),
      'System memory 0.4 GiB over budget. Graphics memory 6.7 GiB over budget. '+refreshMemory)
    assert(await page.locator('#apply').isDisabled())
    if (width === 320 || width === 1220) await shot('reserve-short-'+width)
    const top = await slider.evaluate(el=>el.getBoundingClientRect().top+scrollY)
    await slider.press('Home')
    assert.equal(await page.locator('#split-alert').textContent(),'System memory over budget. '+refreshMemory)
    assert.equal(await video.textContent(),'0.0\u00a0GiB target')
    assert.equal(await video.getAttribute('aria-label'),null)
    assert.equal(await slider.evaluate(el=>el.getBoundingClientRect().top+scrollY),top)
    await slider.press('End')
    assert.equal(await video.textContent(),'0.5\u00a0GiB short')
  }
})

test('at the exact reserve a single short pool needs a new reading of the same file',async t=>{
  const data = capture()
  const {points} = data.projection
  data.machine.ramAvailable = points[0].reserveRam
  for (const p of points) p.blocked = 'memory'
  const {page,close,capture:shot} = await open(browser,{data,manualClock:true})
  t.after(close)
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  const slider = page.locator('#layers')
  await slider.press('End')
  assert.equal((await sliderDescription(page)).replaceAll('\u00a0',' '),'System memory 0.4 GiB over budget. '+refreshMemory)
  assert.equal(await page.locator('#split-alert').textContent(),'System memory over budget. '+refreshMemory)
  await shot('reserve-equal-system')
  const recheck = async () => {
    await page.getByRole('button',{name:'Live',exact:true}).press('Enter')
    await page.locator('[data-live=true]').waitFor()
    await page.getByRole('button',{name:'With model'}).press('Enter')
    await slider.waitFor()
  }
  // One byte of room is positive but the planner still found no usable file.
  await page.evaluate(()=>{
    window.data.machine.ramAvailable++
    window.data.fits = 0
  })
  await recheck()
  assert.equal(await page.locator('#speed-note').innerText(),refreshMemory)
  // Now a smaller file can run on the processor, even with no GPU room.
  await page.evaluate(()=>{
    const {machine,projection} = window.data
    machine.ramAvailable = 4*2**30
    const card = machine.gpus[0]
    card.used = card.total
    card.free = 0
    for (const point of projection.points) point.blocked = point.gpuNeeded ? 'gpu' : 'memory'
    window.data.fits = 1
  })
  await recheck()
  assert.equal(await page.locator('#speed-note').innerText(),'Choose a smaller file.')
  await page.evaluate(()=>{
    const {setup,projection} = window.data
    projection.files = projection.files.filter(file=>file.id===setup.model.id)
  })
  await recheck()
  assert.equal(await page.locator('#speed-note').innerText(),refreshMemory)
  assert(await page.locator('#apply').isDisabled())
  await page.evaluate(card=>{
    const {machine,projection} = window.data
    machine.gpus[0] = card
    machine.ramAvailable += projection.points[0].ramNeeded
    for (const point of projection.points) point.blocked = null
  },data.machine.gpus[0])
  await recheck()
  assert(await page.locator('#apply').isEnabled())
  assert.match(await sliderDescription(page),/^Move right/)
  const commands = await page.evaluate(()=>window.commands.filter(c=>c.name==='home'||c.name==='start').slice(2))
  assert.equal(commands.length,8)
  assert(commands.every(c=>c.name==='home' && c.args.choices.selected===data.setup.model.id))
})

function sharedAtReserve() {
  const data = capture(), GiB = 2**30
  const point = {...data.projection.points[0],blocked:'memory',measurement:null,reserveRam:GiB}
  Object.assign(data.machine,{unified:true,platform:'macos',arch:'aarch64',cpu:'Apple M3',
    gpus:[],ramTotal:8*GiB,ramAvailable:GiB})
  Object.assign(data.projection,{gpu:null,backend:null,auto:0,points:[point]})
  Object.assign(data.setup,point,{layers:0,backend:'cpu',gpu:null,last:null})
  return data
}

test('an eight GiB shared pool distinguishes a temporary shortage from an impossible file',async t=>{
  const data = sharedAtReserve(), GiB = 2**30
  const {page,close,capture:shot} = await open(browser,{data,manualClock:true})
  t.after(close)
  await page.setViewportSize({width:320,height:640})
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  const note = page.locator('#speed-note')
  assert.equal(await note.innerText(),refreshMemory)
  const quote = structuredClone(data)
  const model = structuredClone(catalog.models.find(m=>m.id==='q35-9-q8_0'))
  const sum = m=>m.files.reduce((bytes,f)=>bytes+f.bytes,0)
  const ramNeeded = data.setup.ramNeeded + sum(model) - sum(data.setup.model)
  Object.assign(quote.setup,{model,ramNeeded})
  assert(ramNeeded>quote.machine.ramTotal)
  const picker = page.getByLabel('Preview a model')
  const change = async (next,needed)=>{
    const reply = await holdNextReply(page,'home')
    await picker.selectOption(next.setup.model.id)
    await reply.wait()
    next.setup.ramNeeded = next.projection.points[0].ramNeeded = needed
    await reply.release(next)
    await page.locator('#monitor-status[data-checking]').waitFor({state:'detached'})
    assert.equal(await picker.inputValue(),next.setup.model.id)
    assert(await page.locator('#apply').isDisabled())
  }
  await change(quote,ramNeeded)
  const impossible = 'With the reserve, the estimate exceeds 8.0 GiB of shared memory. Free memory and try a smaller file.'
  const plain = el=>el.textContent.replaceAll('\u00a0',' ')
  assert.equal(await note.evaluate(plain),impossible)
  assert.equal(await page.locator('#split-alert').evaluate(plain),'Shared memory over budget. '+impossible)
  await shot('reserve-total-shared-320-fixture')
  await page.setViewportSize({width:1220,height:820})
  await shot('reserve-total-shared-fixture')
  await change(data,7*GiB)
  assert.equal(await note.innerText(),refreshMemory)
  await change(quote,ramNeeded)
  await change(data,7*GiB+1)
  assert.equal(await note.evaluate(plain),impossible)
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
})

test('a shared pool at the reserve keeps its sole shortfall and recovery visible without a slider',async t=>{
  const data = sharedAtReserve()
  const {page,close,capture:shot} = await open(browser,{data,simulated:data,manualClock:true})
  t.after(close)
  await page.setViewportSize({width:320,height:640})
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  await page.locator('.no-split').waitFor()
  assert.equal(await page.locator('#layers,#video').count(),0)
  assert.match(await page.locator('#system .available').innerText(),/5\.9\sGiB over budget/)
  assert.equal(await page.locator('#speed-note').innerText(),refreshMemory)
  assert.equal(await page.locator('#split-alert[role=status]').textContent(),'Shared memory over budget. '+refreshMemory)
  assert(await page.locator('#apply').isDisabled())
  await shot('reserve-shared-320')
  await page.keyboard.press('Control+Shift+d')
  await page.locator('#tuning select').selectOption('apple-8')
  await page.locator('[data-simulated=true][data-live=false]').waitFor()
  assert.equal(await page.locator('[data-mode=live]').innerText(),'Baseline')
  assert.equal(await page.locator('#speed-note').innerText(),'No placement fits this simulation.')
  assert.equal(await page.locator('#apply').count(),0)
})

async function tune(t) {
  const data = capture()
  const simulated = structuredClone(data)
  Object.assign(simulated.machine.gpus[0],{temperature:92,thermalLimit:95,fan:86,watts:170,utilization:99})
  simulated.setup.last = null
  simulated.history = []
  const ui = await open(browser,{data,simulated,manualClock:true})
  t.after(ui.close)
  const {page} = ui
  await page.setViewportSize({width:320,height:506})
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  await page.locator('[data-mode=live]').press('Enter')
  await page.locator('[data-live=true]').waitFor()
  await page.keyboard.press('Control+Shift+d')
  const inView = async selector => {
    const bounds = await page.locator(selector).evaluate(el=>{
      const {top,bottom} = el.getBoundingClientRect()
      const roof = document.querySelector('#bar').getBoundingClientRect().bottom
      return {focus:el===document.activeElement,top,bottom,roof,height:innerHeight}
    })
    assert(bounds.focus && bounds.top>=bounds.roof+4 && bounds.bottom+4<=bounds.height,selector+' '+JSON.stringify(bounds))
  }
  return {...ui,inView,picker:page.locator('#tuning select')}
}

test('motion controls leave the selected view and its focus ring visible',async t=>{
  const {page,picker,inView,capture:shot} = await tune(t)
  await inView('#tuning select')
  await picker.selectOption('hot')
  await page.locator('[data-simulated=true][data-live=true]').waitFor()
  await inView('#tuning select')
  const preview = '[data-mode=preview]'
  await page.locator(preview).press('Enter')
  await page.locator('[data-live=false]').waitFor()
  await inView(preview)
  await shot('motion-preview-focus')
  await page.keyboard.press('Control+Shift+d')
  await page.locator('[data-simulated=false]').waitFor()
  await page.setViewportSize({width:320,height:240})
  await page.keyboard.press('Control+Shift+d')
  await inView('#tuning select')
  await page.keyboard.press('Escape')
  await inView('[data-mode][aria-pressed=true]')
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

test('motion controls discard a late profile after reopening, including a failed request',async t=>{
  const {page,picker,inView} = await tune(t)
  for (const fail of [false,true]) {
    const pending = await holdNextReply(page,'simulate')
    await picker.selectOption('hot')
    await pending.wait()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Control+Shift+d')
    if (fail) await pending.fail('A late failure')
    else await pending.release()
    assert.equal(await page.locator('.inspector').getAttribute('data-simulated'),'false')
    assert.equal(await picker.inputValue(),'')
    assert.doesNotMatch(await page.locator('#tuning').innerText(),/Couldn’t load/)
    await inView('#tuning select')
  }
  const pending = await holdNextReply(page,'simulate')
  await picker.selectOption('hot')
  await pending.wait()
  await page.keyboard.press('Tab')
  await inView('#tune-mass')
  await pending.release()
  await page.locator('[data-simulated=true]').waitFor()
  await inView('#tune-mass')
})

test('developer profiles never call sample, start or the regular planner',async()=>{
  const h = capture()
  const simulated = structuredClone(h)
  Object.assign(simulated.machine.gpus[0],{temperature:92,thermalLimit:95,fan:86,watts:170,utilization:99})
  simulated.machine.busy = true
  simulated.setup.runtimeId = 'simulation'
  simulated.history = []
  simulated.setup.last = null
  const {page,capture:shot,close} = await open(browser,{data:h,simulated,manualClock:true})
  await page.locator('#side [data-place=machine]').click()
  await page.keyboard.press('Control+Shift+d')
  const panel = page.locator('#tuning')
  await panel.locator('select').selectOption('hot')
  await page.locator('[data-simulated=true][data-live=true]').waitFor()
  assert.equal(await page.locator('#heat').innerText(),'92 °C')
  assert.doesNotMatch(await page.locator('.telemetry').innerText(),/driver (request|reading)/i)
  assert.equal(await page.locator('.telemetry').getByText('Simulated',{exact:true}).count(),2)
  await shot('simulation')
  const change = await holdNextReply(page,'simulate')
  await panel.locator('select').selectOption('amd')
  await change.wait()
  await change.fail('Simulation unavailable')
  await panel.getByRole('status').filter({hasText:'Couldn’t load that simulated computer.'}).waitFor()
  assert.match(await panel.getByRole('status').innerText(),/Still showing “Near the heat limit”/)
  assert.ok(await panel.getByText('Reduced motion is on.').isVisible())
  assert.equal(await panel.locator('select').inputValue(),'hot')
  assert.equal(await page.locator('#heat').innerText(),'92 °C')
  assert.equal(await page.locator('#basis').innerText(),'No tests or downloads')
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  await shot('simulation-error-fixture')
  await page.evaluate(()=>window.commands.length=0)
  await page.locator('[data-mode=preview]').click()
  await page.locator('[data-live=false]').waitFor()
  assert.equal(await page.locator('#apply').count(),0)
  await page.locator('[data-mode=live]').click()
  await page.locator('[data-live=true]').waitFor()
  await page.clock.fastForward(2150)
  assert.deepEqual(await page.evaluate(()=>window.commands.map(c=>c.name)),['simulate','simulate'])
  await panel.locator('[data-close]').click()
  await page.locator('#apply').waitFor()
  await close()
})

test('a reload can stop a surviving chat even without the original window state',async()=>{
  const {page,action,capture:shot,close} = await open(browser,{initial:{stage:'ready',job:'chat'}})
  await action('end-session').waitFor()
  assert.equal(await page.locator('main h1').innerText(),'Local chat is still running')
  assert.match(await page.locator('main [role=status]').innerText(),/The model is using memory/)
  await shot('reconnected')
  await action('end-session').click()
  await action('test').waitFor()
  assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>c.name==='stop').length),1)
  await close()
})

test('reopening during setup names the stage and waits for a save without offering Stop',async t=>{
  const {page,action,close,capture} = await open(browser,{initial:{stage:'preflight',job:'chat'},manualClock:true})
  t.after(close)
  const heading = page.locator('main h1')
  await action('end-session').waitFor()
  assert.equal(await heading.innerText(),'Checking available memory')
  assert.equal(await action('end-session').innerText(),'Cancel')
  assert.doesNotMatch(await page.locator('main').innerText(),/model is using memory/)
  await capture('recovered-start-fixture')
  const stage = async (job,value)=>{
    await page.evaluate(([job,stage])=>{window.stage={stage,job}},[job,value])
    await page.clock.fastForward(2050)
  }
  await stage('chat','ready')
  assert.equal(await heading.innerText(),'Local chat is still running')
  assert.equal(await action('end-session').innerText(),'Stop & free memory')
  await stage('chat','stopping')
  assert.equal(await heading.innerText(),'Releasing memory')
  assert.equal(await action('end-session').isVisible(),false)
  await capture('recovered-stop-fixture')
  await stage('test','generate')
  assert.equal(await heading.innerText(),'A test is still running')
  assert.equal(await action('end-session').isVisible(),true)
  await stage('test','saving')
  assert.equal(await heading.innerText(),'Saving the result')
  assert.equal(await action('end-session').isVisible(),false)
  assert.match(await page.locator('main [role=status]').innerText(),/model is unloaded/)
  await capture('recovered-save-fixture')
  await stage('test','complete')
  await action('test').waitFor()
  assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>c.name==='stop'||c.name==='start')),[])
})

test('loss of the status channel does not send a running test back to Home',async t=>{
  const {page,action,capture:shot,close} = await open(browser,{manualClock:true})
  t.after(close)
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(()=>{window.disconnected = true})
  await page.clock.fastForward(500)
  await action('end-session').waitFor()
  assert.equal(await page.locator('h1').innerText(),'Checking whether the model is running')
  assert.equal(await action('end-session').innerText(),'Stop')
  const message = page.locator('main [role=status]')
  assert.match(await message.innerText(),/lost contact with the local engine/)
  assert.equal(await page.locator('progress').count(),0)
  assert.equal(await action('test').count(),0)
  await page.clock.fastForward(2001)
  assert.match(await message.innerText(),/checking whether the model is still running.*If Stop doesn’t respond, close Gauge/)
  assert(await action('end-session').isEnabled())
  await shot('test-status-lost-fixture')
  await page.evaluate(()=>{window.disconnected = false})
  await action('end-session').click()
  await action('test').waitFor()
  assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>['start','stop'].includes(c.name)).map(c=>c.name)),['start','stop'])
})

test('a recording opens from history without running the model and never jumps vertically',async()=>{
  const {page,action,capture:shot,close} = await open(browser,{data:capture()})
  await action('record').click()
  const back = await page.locator('.record-actions .back').boundingBox()
  const replay = await page.locator('.record-actions [data-action="replay"]').boundingBox()
  assert.ok(back.x+back.width+24<=replay.x)
  await shot('record-with-replay')
  const reading = await holdNextReply(page,'replay')
  const id = await action('replay').getAttribute('data-id')
  await action('replay').click()
  await reading.wait()
  assert.equal(await page.evaluate(()=>window.commands.find(c=>c.name==='replay').args.id),id)
  assert.equal(await page.locator('main [role=status]').innerText(),'Reading the saved test…')
  assert.equal(await page.locator('dialog[open],.playback').count(),0)
  await shot('replay-reading-fixture')
  await reading.release()
  const play = page.locator('#play'), rail = page.locator('#playhead')
  await rail.waitFor()
  assert.equal(await play.innerText(),'Play')
  assert.equal(await page.locator('.telemetry').getByText('Fan target').count(),1)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight))
  for (const [width,height] of [[1220,820],[940,720],[380,820],[320,640]]) {
    await page.setViewportSize({width,height})
    let start
    for (const name of ['load','read','write']) {
      await page.locator('[data-phase="'+name+'"].link').click()
      if (name==='load') await page.locator('[data-step="1"]').click()
      if (name==='write') assert.match(await page.locator('#phase').textContent(), /1 token$/)
      const position = await page.evaluate(()=>Object.fromEntries(
        ['#video','#system','#heat','#load','.sample-note','.method summary'].map(key=>
          [key,document.querySelector(key).getBoundingClientRect().top+scrollY])))
      start ??= position
      assert.deepEqual(position,start,'Anchored at width '+width)
      if (width===1220 || width===380) await shot('replay-'+name+'-'+width)
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    }
    await rail.press('End')
    assert.equal(await play.innerText(),'Replay')
    assert.equal(await page.locator('.arrived').count(),128)
    await rail.press('ArrowLeft')
    assert.equal(await play.innerText(),'Play')
  }
  await page.locator('[data-step="-1"]').click()
  await action('home').click()
  assert.ok(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
  await close()
})

test('an unreadable replay leaves the measurement intact',async()=>{
  const {page,action,capture:shot,close} = await open(browser,{data:capture(),traceError:true})
  await action('record').click()
  await action('replay').click()
  await page.getByText('Could not read this recording').waitFor()
  await shot('replay-error')
  await page.getByRole('button',{name:'Open saved test'}).click()
  const saved = capture().history[0]
  assert.equal(await page.locator('#sheet #heading').innerText(),saved.title+' '+saved.quant)
  assert.equal(await page.locator('#sheet [data-action="ticket"]').getAttribute('data-id'),saved.id)
  await page.keyboard.press('Escape')
  await action('home').click()
  await action('record').waitFor()
  await close()
})
