import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { holdNextReply, open } from './browser.mjs'

const mib = 1024 ** 2
const latest = page => page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args.choices)
const started = page => page.evaluate(()=>window.commands.some(c=>c.name==='start'))

async function repair(t,processor=false) {
  const data = JSON.parse(readFileSync(new URL('recorded-splits.json',import.meta.url)))
  data.history = []
  data.machine.diskAvailable = 128*mib
  const gpu = data.setup.gpu
  if (processor) Object.assign(data.setup,data.projection.points[0],{backend:'cpu',gpu:null,layers:0})
  Object.assign(data.setup,{blocked:'runtimeCopy',runtimeId:'',last:null})
  const view = await open(browser,{data,manualClock:true})
  const {page,action,close} = view
  t.after(close)
  await page.evaluate(({gpu,mib})=>{
    const bridge = window.__TAURI__.core
    const invoke = bridge.invoke
    bridge.invoke = async (name,args)=>{
      const h = await invoke(name,args)
      if (name!=='home') return h
      const {layers,repairEngine} = args.choices
      const n = layers ?? 33
      const backend = n===0 ? 'cpu' : window.backend ?? 'cuda'
      Object.assign(h.setup,h.projection.points[n],{backend,gpu:n===0 ? null : gpu,layers:n,
        runtimeId:'fixture-'+backend,alternateEngine:!!repairEngine,runtimeBytes:repairEngine ? 23*mib : 0,
        diskNeeded:repairEngine ? 146*mib : 64*mib,blocked:repairEngine ? 'disk' : null})
      return h
    }
  },{gpu,mib})
  await action('repair-engine').press('Enter')
  await page.locator('.decision').waitFor()
  assert.equal((await latest(page)).repairEngine,true)
  assert.equal(await action('test').count(),0)
  await page.locator('button[data-action=machine]').press('Enter')
  await page.locator('#layers').waitFor()
  return view
}

for (const target of ['cpu','cpu through Live','gpu']) {
  test('Switching to a working engine drops the repair cost · '+target,async t=>{
    const {page,action,capture} = await repair(t,target==='gpu')
    const layers = target==='gpu' ? 33 : 0
    await page.locator('#layers').press(layers===0 ? 'Home' : 'End')
    if (target==='cpu through Live') {
      await page.locator('[data-mode=live]').press('Enter')
      await page.locator('[data-mode=live][aria-pressed=true]').waitFor()
      assert.equal((await latest(page)).repairEngine,false)
      await page.locator('[data-mode=preview]').press('Enter')
      await page.locator('#layers').waitFor()
    }
    await page.locator('#apply').press('Enter')
    await action('test').waitFor()
    assert.equal((await latest(page)).repairEngine,false)
    assert.equal((await latest(page)).layers,layers)
    assert.equal(await action('test').innerText(),'Test this model')
    assert.match(await page.locator('.test-cost').innerText(),/Already downloaded/)
    if (target==='cpu') await capture('processor-after-graphics-repair-fixture')
    await action('reserve').press('Space')
    await page.locator('main:not([aria-busy]) .decision').waitFor()
    assert.equal((await latest(page)).repairEngine,false)
    assert.equal(await started(page),false)
  })
}

test('Changing the layer count on the same graphics engine retains the repair',async t=>{
  const {page,action} = await repair(t)
  await page.locator('#layers').press('ArrowLeft')
  await page.locator('#apply').press('Enter')
  await page.locator('.decision').waitFor()
  assert.equal((await latest(page)).layers,32)
  assert.equal((await latest(page)).repairEngine,true)
  assert.equal(await action('test').count(),0)
  assert.equal(await started(page),false)
})

test('A change in graphics backend during a quote cannot carry a repair forward',async t=>{
  const {page,action} = await repair(t)
  await page.evaluate(()=>{window.backend='vulkan'})
  await page.locator('#layers').press('ArrowLeft')
  await page.locator('#apply').press('Enter')
  await action('test').waitFor()
  assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>c.name==='home').slice(-2)
    .map(({args:{choices:c}})=>[c.layers,c.repairEngine])),[[32,true],[32,false]])
  await action('reserve').press('Space')
  await page.locator('main:not([aria-busy]) .decision').waitFor()
  assert.equal((await latest(page)).repairEngine,false)
  assert.equal(await started(page),false)
})

test('Previewing another file never requests a repair for it',async t=>{
  const {page} = await repair(t)
  const gate = await holdNextReply(page,'home')
  await page.locator('#preview-file').selectOption('q35-4')
  await gate.wait()
  assert.equal((await latest(page)).selected,'q35-4')
  assert.equal((await latest(page)).repairEngine,false)
  await gate.fail('Unavailable')
  await page.getByText(/Couldn’t refresh memory/).waitFor()
  assert.equal(await started(page),false)
})
