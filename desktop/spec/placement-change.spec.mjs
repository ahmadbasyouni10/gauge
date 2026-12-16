import assert from 'node:assert/strict'
import { test } from 'node:test'
import { revisedBlock } from '../dist/prediction.js'
import { fixture, open } from './browser.mjs'
import { browser } from './suite.mjs'

const gib = 2 ** 30

function dual() {
  const h = fixture()
  const [first, second] = h.machine.gpus
  Object.assign(first,{index:7, total:12*gib, used:2*gib, free:10*gib})
  Object.assign(second,{index:4, name:'AMD Radeon RX 6800 XT', total:16*gib, used:7*gib, free:9*gib})
  return h
}

test('the planner identifies the preferred card by position in each new sample', () => {
  const h = dual()
  const m = structuredClone(h.machine)
  m.gpus.reverse()
  assert.equal(revisedBlock(h,m),null)
  m.preferredGpu = 1
  assert.equal(revisedBlock(h,m),null)
  for (const index of [0, null, 7]) {
    m.preferredGpu = index
    assert.equal(revisedBlock(h,m),'placement')
  }
  // Keep more specific causes when the selected card itself lost space or changed.
  m.gpus[1].free = gib
  assert.equal(revisedBlock(h,m),'gpu')
  m.gpus[1].driver = 'other'
  assert.equal(revisedBlock(h,m),'gpuUnknown')
})

test('processor changes invalidate CPU and GPU offers, but a CPU offer ignores card preference', () => {
  const h = dual()
  for (const cpu of [false,true]) {
    if (cpu) Object.assign(h.setup,{backend:'cpu',gpu:null,layers:0,gpuNeeded:0,reserveGpu:0})
    const m = {...h.machine,preferredGpu:cpu ? 1 : 0}
    assert.equal(revisedBlock(h,m),null)
    for (const change of [{threads:4},{arch:'aarch64'},{platform:'linux'},{unified:true}]) {
      assert.equal(revisedBlock(h,{...m,...change,apps:[]}),'placement')
    }
    assert.equal(revisedBlock(h,{...m,threads:4,busy:true}),'busy')
    assert.equal(revisedBlock(h,{...m,threads:4,ramAvailable:0}),'memory')
  }
})

test('Home withdraws an otherwise fitting GPU offer until the user checks again',async t=>{
  const {page,action,capture,close} = await open(browser,{data:dual(),manualClock:true})
  t.after(close)
  await action('test').focus()
  await page.evaluate(gib=>{
    const m = window.data.machine
    m.at += 2000
    Object.assign(m.gpus[1],{used:3*gib,free:13*gib})
    m.preferredGpu = 1
  },gib)
  await page.clock.fastForward(2001)
  assert.equal(await action('test').count(),0)
  assert.equal(await action('chat').count(),0)
  assert(await action('refresh').evaluate(button=>button===document.activeElement))
  assert.match(await page.locator('.instrument figcaption').innerText(),/RTX 3060/)
  await capture('preferred-adapter-changed')
  await page.evaluate(gib=>{
    const m = window.data.machine
    m.at += 2000
    Object.assign(m.gpus[1],{used:7*gib,free:9*gib})
    m.preferredGpu = 0
  },gib)
  await page.clock.fastForward(2001)
  assert.equal(await action('test').count(),0)
  await action('refresh').press('Enter')
  await action('test').waitFor()
  assert.deepEqual(await page.evaluate(()=>window.commands
    .filter(c=>c.name==='home'||c.name==='start').map(c=>c.name)),['home','home'])
})
