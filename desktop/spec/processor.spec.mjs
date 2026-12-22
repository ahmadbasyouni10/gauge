import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { fixture, holdNextReply, open } from './browser.mjs'
import { indexFixture, placement } from './catalog-fixture.mjs'

async function visit(t,blocked,opts = {}) {
  const data = fixture()
  data.setup.blocked = blocked
  if (blocked?.startsWith('lib')) data.machine.platform = 'linux'
  const ui = await open(browser,{data,...opts})
  t.after(ui.close)
  return ui
}

async function processor(page,blocked=null) {
  await page.evaluate(blocked=>{
    const data = window.data
    window.swapped = true
    Object.assign(data.setup,{blocked,layers:0,gpu:null,backend:'cpu',gpuNeeded:0,ramNeeded:6500000000,
      loadingRam:null,runtimeId:'fixture-cpu',runtimeBytes:25741203,diskNeeded:111000000,last:null})
  },blocked)
}

const commands = (page,name)=>page.evaluate(name=>window.commands.filter(c=>c.name===name).map(c=>c.args),name)

for (const cpuOnly of [true,false]) {
  const chip = cpuOnly ? 'Apple M3' : 'Apple M3 Max'
  const target = cpuOnly ? 'Processor' : chip + ' · GPU'
  test('Setup details identifies '+target+' separately from shared memory',async t=>{
    const data = fixture()
    const gib = 2**30
    const card = {...data.machine.gpus[0],name:chip,vendor:'apple',backend:'metal',
      driver:null,total:null,used:null,free:null,temperature:null,thermalLimit:null,fan:null,watts:null,utilization:null}
    Object.assign(data.machine,{platform:'macos',arch:'aarch64',cpu:chip,gpus:[card],unified:true,
      ramTotal:(cpuOnly ? 8 : 128)*gib,ramAvailable:(cpuOnly ? 7 : 96)*gib})
    // Both placements can use the same engine binary on Apple silicon.
    Object.assign(data.setup,{runtimeId:'fixture-macos-metal-arm64',backend:cpuOnly ? 'cpu' : 'metal',
      gpu:cpuOnly ? null : card.name,layers:cpuOnly ? 0 : data.setup.model.layers+1,last:null,
      ramNeeded:6*gib,reserveRam:(cpuOnly ? 1 : 2)*gib,gpuNeeded:0,reserveGpu:0})
    const {page,action,close,capture} = await open(browser,{data})
    t.after(close)
    await action('setup').press('Enter')
    const sheet = page.getByRole('dialog')
    await capture(cpuOnly ? 'shared-processor' : 'shared-graphics')
    const planned = sheet.locator('dl > div').filter({hasText:'Planned device'})
    assert.equal(await planned.locator('dd').innerText(),target)
    const reason = await sheet.locator('#setup-reason').innerText()
    assert.match(reason,cpuOnly ? /processor/i : /graphics chip/i)
    assert.match(reason,/shared memory/i)
    assert.doesNotMatch(reason,/graphics card|system memory/i)
    assert.equal(await sheet.getByText('Shared memory',{exact:true}).count(),1)
    assert.equal(await sheet.getByText('Graphics memory',{exact:true}).count(),0)
    assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  })
}

function split(layers) {
  const data=fixture()
  const points=JSON.parse(readFileSync(new URL('slider-placements.json',import.meta.url)))
  Object.assign(data.setup,placement(data.setup.model.id),points[layers],{layers,last:null})
  return data
}

for (const [layers,plan] of [[1,'only the output layer'],[2,'the output layer and the last block'],
  [16,'the output layer and the last 15 of 32 blocks'],[33,'the output layer and all 32 blocks']]) {
  test('requested GPU placement names the output at step '+layers,async t=>{
    const data=split(layers)
    const {action,page,close,capture}=await open(browser,{data,manualClock:true})
    t.after(close)
    await action('setup').press('Enter')
    assert.equal(await page.locator('#setup-reason').textContent(),
      'Gauge requests '+plan+' on the GPU. Gauge checks free memory again before loading.')
    if (layers===1) await capture('gpu-output-only')
  })
}

test('a missing card on a manual split is never quoted as a processor plan',async t=>{
  const data=split(1)
  Object.assign(data.machine,{gpus:[]})
  Object.assign(data.setup,{gpu:null,backend:'cpu',blocked:'gpuUnknown',layout:undefined})
  const {action,page,close,capture}=await open(browser,{data,manualClock:true})
  t.after(close)
  await action('setup').press('Enter')
  const target=page.getByRole('dialog').locator('dl > div').filter({hasText:'Planned device'})
  assert.equal(await target.locator('dd').innerText(),'GPU unavailable')
  assert.equal(await action('test').count(),0)
  await capture('gpu-missing-plan')
})

test('Auto can quote the processor and show sensor readings without offering GPU layers',async t=>{
  const data = fixture()
  data.machine.platform = 'linux'
  Object.assign(data.setup,{backend:'cpu',layers:0,gpu:null,gpuNeeded:0,ramNeeded:6500000000,
    loadingRam:null,runtimeId:'fixture-cpu',runtimeBytes:0,last:null,graphicsIssue:'libcuda.so.1'})
  const {model,ramNeeded,reserveRam} = data.setup
  data.projection = {auto:0,backend:'cuda',gpu:data.machine.gpus[0].name,
    files:[{...model,bytes:model.files.reduce((sum,file)=>sum+file.bytes,0)}],
    points:[{gpuNeeded:0,ramNeeded,reserveGpu:0,reserveRam,blocked:null,measurement:null}]}
  const {page,action,capture,close} = await open(browser,{data})
  t.after(close)
  assert.equal(await action('test').innerText(),'Test this model')
  assert.match(await page.locator('.decision .kicker').innerText(),/chat on your processor/i)
  assert.match(await page.locator('.decision .reason').innerText(),/can’t use the graphics card/)
  assert.equal(await action('processor').count(),0)
  await capture('processor-auto-fixture')
  await action('setup').press('Enter')
  assert.match(await page.getByRole('dialog').innerText(),/libcuda\.so\.1/)
  assert.match(await page.getByRole('dialog').innerText(),/checks free memory again/)
  await capture('processor-details-fixture')
  await page.keyboard.press('Escape')
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  await page.locator('.inspector').waitFor()
  assert.equal(await page.locator('#layers').count(),0)
  assert.match(await page.locator('.no-split').innerText(),/engine can’t use it/)
  assert.match(await page.locator('#video .amount').innerText(),/GiB in use/)
  assert.match(await page.locator('#video .usable').innerText(),/GiB total/)
  assert.match(await page.locator('#video .available').innerText(),/GiB free at check/)
  assert.equal(await page.locator('#video .breakdown dd').nth(1).textContent(),'0.0\u00a0GiB')
  assert.match(await page.locator('#system .amount').innerText(),/GiB combined/)
  assert.match(await page.locator('.inspector').innerText(),/3060/)
  await capture('processor-inspect-fixture')
  await page.locator('[data-mode="live"]').press('Enter')
  assert.match(await page.locator('.inspector').innerText(),/3060/)
  await capture('processor-live-fixture')
  assert.equal((await commands(page,'start')).length,0)
})

test('checking existing parts and copying them have different progress even if the probe finished between polls',async t=>{
  const data = fixture()
  data.setup.localCopyBytes = 1234567
  const {page,action,close} = await open(browser,{data})
  t.after(close)
  await action('test').press('Enter')
  await page.evaluate(()=>{window.stage = {stage:'verify',fraction:null}})
  await page.getByRole('heading',{name:'Checking the model file'}).waitFor()
  assert.equal(await page.locator('progress').getAttribute('value'),null)
  await page.evaluate(()=>{window.stage = {stage:'verify',fraction:0.6}})
  await page.getByRole('heading',{name:'Copying and checking files'}).waitFor()
  assert.equal(await page.locator('progress').getAttribute('value'),'0.6')
})

test('the driver block offers the same file at a fresh price without starting it',async t=>{
  const {page,action,capture} = await visit(t,'libcuda.so.1')
  const check = action('processor')
  const model = fixture().setup.model
  assert.match(await page.locator('.decision .kicker').innerText(),/can’t test on this gpu/i)
  assert.match(await page.locator('.reason').innerText(),/NVIDIA driver library/)
  assert.equal(await action('test').count(),0)
  await capture('processor-driver-fixture')
  await action('setup').press('Enter')
  const sheet = page.getByRole('dialog')
  assert.match(await sheet.innerText(),/libcuda\.so\.1/)
  await page.keyboard.press('Escape')
  await page.setViewportSize({width:320,height:640})
  await capture('processor-driver-small-fixture')
  const pending = await holdNextReply(page,'home')
  await processor(page)
  await check.press('Enter')
  await pending.wait()
  assert.equal(await action('test').count(),0)
  await capture('processor-checking-fixture')
  await pending.release()
  await action('test').waitFor()
  assert.equal(await page.locator('.decision h1').innerText(),model.title)
  assert.match(await page.locator('.decision .kicker').innerText(),/on your processor/i)
  assert.match(await page.locator('.reason').innerText(),/should fit.*system memory.*may be slower/)
  assert.match(await page.locator('.engine-cost').innerText(),/Model already on disk.*llama.cpp/)
  assert.equal(await action('test').innerText(),'Download engine & test')
  assert(await action('test').evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight && document.documentElement.scrollWidth<=innerWidth))
  await capture('processor-quote-small-fixture')
  const visits = await commands(page,'home')
  assert.equal(visits.length,2)
  assert.deepEqual(visits[1].choices,{...visits[0].choices,selected:model.id,layers:0,repairEngine:false})
  assert.deepEqual(await commands(page,'start'),[])
  await page.setViewportSize({width:1220,height:820})
  await capture('processor-quote-fixture')
  await action('test').press('Enter')
  const [{offer}] = await commands(page,'start')
  assert.equal(offer.identity,model.files.map(f=>f.sha256).join('.'))
  assert.deepEqual([offer.backend,offer.layers,offer.adapter,offer.modelBytes,offer.runtimeBytes,offer.runtime],
    ['cpu',0,undefined,0,25741203,'fixture-cpu'])
})

test('the driver check can be cancelled, and a failed check leads to a review, never a retry',async t=>{
  const {page,action,capture} = await visit(t,null)
  await action('test').press('Enter')
  await page.evaluate(()=>{window.stage={stage:'device',fraction:null}})
  await page.locator('.stage').filter({hasText:'Checking the engine'}).waitFor()
  assert.match(await page.locator('.reason').innerText(),/see the selected graphics card/)
  await capture('processor-probe-fixture')
  await action('cancel').press('Enter')
  await page.getByRole('heading',{name:'Test cancelled'}).waitFor()
  await action('home').press('Enter')
  await action('test').waitFor()
  assert.equal((await commands(page,'stop')).length,1)
  await action('test').press('Enter')
  const reason = 'The engine found more than one matching GPU.'
  await page.evaluate(error=>{window.stage={stage:'failed',interruption:'graphics',error}},reason)
  await action('processor').waitFor()
  assert.equal(await page.locator('main h1').innerText(),'Can’t test on this GPU')
  assert.equal(await page.getByRole('alert').innerText(),reason)
  assert.match(await page.locator('main .note').innerText(),/same model.*slower/)
  await capture('processor-failed-fixture')
  await page.setViewportSize({width:320,height:600})
  await capture('processor-failed-small-fixture')
  await processor(page,'memory')
  await page.evaluate(()=>{window.data.machine.ramAvailable=1024**3})
  await action('processor').press('Enter')
  await action('refresh').waitFor()
  assert.equal(await action('processor').count(),0)
  assert.equal(await action('test').count(),0)
  assert.match(await page.locator('.reason').innerText(),/system memory/)
  assert.equal((await commands(page,'start')).length,2)
  await capture('processor-low-ram-fixture')
})

test('the processor option refuses a replacement file and a reply that still selects graphics',async t=>{
  for (const swap of [true,false]) {
    const {page,action} = await visit(t,'vulkanDriver')
    if (swap) {
      await processor(page)
      await page.evaluate(()=>{window.data.setup.model.files[0].sha256='a'.repeat(64)})
    }
    await action('processor').press('Enter')
    await page.getByRole('heading',{name:swap ? 'File changed':'Couldn’t confirm a processor-only setup'}).waitFor()
    assert.equal(await action('test').count(),0)
    assert.equal((await commands(page,'start')).length,0)
  }
})

test('Explore keeps the file and task when only graphics is unavailable',async t=>{
  const index = indexFixture()
  const model = fixture().setup.model.id
  index.machine.platform = 'linux'
  const gpu = index.machine.gpus[0]
  Object.assign(gpu,{name:'AMD Radeon RX 6700 XT',backend:'vulkan',vendor:'AMD',driver:null})
  for (const {setup} of index.rows) {
    Object.assign(setup,{backend:'vulkan',gpu:gpu.name,runtimeId:'fixture-vulkan',blocked:'libvulkan.so.1',last:null})
  }
  const {page,action,capture} = await visit(t,null,{index})
  await action('explore').press('Enter')
  await page.locator('[data-filter="job"]').selectOption('json')
  const row = page.locator(`main [data-index="model"][data-id="${model}"]`)
  await row.press('Enter')
  const dialog = page.getByRole('dialog')
  assert.match(await dialog.innerText(),/Vulkan library/)
  assert.match(await dialog.innerText(),/llama.cpp · VULKAN/i)
  assert.doesNotMatch(await dialog.innerText(),/llama.cpp · CUDA/i)
  await capture('processor-explore-fixture')
  await processor(page)
  await dialog.getByRole('button',{name:'Check processor instead'}).press('Enter')
  await action('test').waitFor()
  const title = await page.locator('.decision .kicker').innerText()
  assert.equal(title.match(/JSON extraction/gi)?.length,1)
  assert.match(title,/on your processor/i)
  const {choices} = (await commands(page,'home')).at(-1)
  assert.deepEqual([choices.selected,choices.level,choices.layers],[model,'json',0])
  assert.equal((await commands(page,'start')).length,0)
})
