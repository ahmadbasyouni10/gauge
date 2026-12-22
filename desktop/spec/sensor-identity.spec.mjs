import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { open } from './browser.mjs'
import { revisedBlock } from '../dist/prediction.js'
import { displayGpu, memory } from '../dist/split.js'

const fixture = () => JSON.parse(readFileSync(new URL('recorded-splits.json',import.meta.url),'utf8'))
const gib = 1024**3

test('live readings stay on the unique adapter from the quote', () => {
  const h = fixture()
  for (const patch of [{driver:'other'},{driver:null},{vendor:'other'},{index:8},{total:32*gib},{backend:'vulkan'}]) {
    const m = structuredClone(h.machine)
    Object.assign(m.gpus[0],patch)
    assert.equal(displayGpu(h,m),undefined)
    assert.equal(revisedBlock(h,m),'gpuUnknown')
    const {ram,gpu} = memory(h,undefined,m)
    assert.equal(gpu,undefined)
    assert.equal(ram.free,m.ramAvailable)
  }
  const m = structuredClone(h.machine)
  const card = m.gpus[0]
  Object.assign(card,{name:' '+card.name.toUpperCase()+' ',temperature:60,used:2*gib,free:9*gib})
  assert.equal(displayGpu(h,m),card)
  assert.equal(revisedBlock(h,m),null)
  m.gpus.push({...card,index:8})
  assert.equal(revisedBlock(h,m),'gpuUnknown')
  assert.equal(displayGpu(h,m),undefined)
  assert.equal(displayGpu({...h,machine:m},h.machine),undefined)
})

test('a missing driver version can match Vulkan or Metal and a CPU setup needs no card', () => {
  for (const backend of ['vulkan','metal','cpu']) {
    const h = fixture()
    const card = h.machine.gpus[0]
    const cpu = backend === 'cpu'
    const shared = backend === 'metal'
    h.machine.unified = shared
    Object.assign(card,{backend,driver:null,vendor:shared?'apple':'amd'})
    if (shared) Object.assign(card,{total:null,used:null,free:null})
    if (cpu) h.machine.gpus = []
    const selection = {backend,gpu:cpu ? null : card.name}
    Object.assign(h.projection,selection)
    Object.assign(h.setup,selection,{gpuNeeded:0,reserveGpu:0})
    const m = structuredClone(h.machine)
    m.ramAvailable -= gib
    const {ram,gpu,sensor} = memory(h,undefined,m)
    assert.equal(sensor,m.gpus[0])
    assert.equal(ram.free,m.ramAvailable)
    assert.equal(ram.sensor,shared ? sensor : null)
    assert.equal(!!gpu,!shared && !cpu)
    assert.equal(revisedBlock(h,m),null)
  }
})

async function monitor(t) {
  const {page,action,capture,close} = await open(browser,{data:fixture(),manualClock:true})
  t.after(close)
  async function poll(patch) {
    await page.evaluate(change => {
      const m = window.data.machine
      m.at += 2000
      m.ramAvailable -= 1024**2
      Object.assign(m.gpus[0],change)
    },patch)
    await page.clock.fastForward(2001)
  }
  return {page,action,poll,capture}
}

test('Home clears the old card and waits for a new quote before adopting the replacement', async t => {
  const {page,action,poll} = await monitor(t)
  await poll({used:2*gib,free:9*gib,temperature:62})
  assert.match(await page.locator('[data-pool=gpu] strong').textContent(),/^2\.0 of/)
  assert.equal(await page.locator('#degrees').textContent(),'62 °C')
  await poll({driver:'other',temperature:90,fan:91})
  await action('refresh').waitFor()
  await poll({temperature:93})
  assert.equal(await action('test').count(),0)
  assert.equal(await action('chat').count(),0)
  assert.equal(await page.locator('[data-pool=gpu] strong').textContent(),'No reading')
  for (const id of ['use','degrees','power','fan-now']) assert.equal(await page.locator('#'+id).textContent(),'No reading')
  const drawing = page.locator('.instrument .assembly')
  assert.equal(await drawing.getAttribute('data-level'),'unknown')
  assert.equal(await drawing.getAttribute('data-warm'),'false')
  assert.equal(await drawing.getAttribute('data-fan'),'')
  await action('refresh').click()
  await action('test').waitFor()
  assert.equal(await page.locator('#degrees').textContent(),'93 °C')
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

test('Live recognizes a real zero from a GPU even when both memory readings are absent',async t=>{
  const data=fixture()
  Object.assign(data.machine,{ramTotal:0,ramAvailable:null})
  Object.assign(data.machine.gpus[0],{used:null,free:null,utilization:0,fan:null,temperature:null,watts:null})
  const {page,close}=await open(browser,{data,manualClock:true})
  t.after(close)
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  await page.locator('[data-mode=live]').press('Enter')
  await page.locator('.inspector[data-live=true]').waitFor()
  const source=page.locator('#reading-source')
  assert.equal(await source.textContent(),'Measured')
  assert.equal(await page.locator('#load').textContent(),'0%')
  await page.evaluate(()=>window.data.machine.gpus[0].utilization=null)
  await page.clock.fastForward(2001)
  assert.equal(await source.textContent(),'No readings')
  await page.evaluate(()=>window.data.machine.gpus[0].free=0)
  await page.clock.fastForward(2001)
  assert.equal(await source.textContent(),'Measured')
  assert.match(await page.locator('#video .available').textContent(),/free/)
})

test('a failed Live refresh holds the last reading and breaks the graph on recovery', async t => {
  const {page,action,poll,capture} = await monitor(t)
  await action('machine').click()
  await page.locator('[data-mode=live]').click()
  await page.locator('.inspector[data-live=true]').waitFor()
  await poll({temperature:61,utilization:30})
  const status = page.locator('#monitor-status')
  const stamp = page.locator('#basis time')
  const last = await stamp.getAttribute('datetime')
  const path = () => page.locator('.signal path').getAttribute('d')
  const history = await path()
  assert.match(history,/L/)
  await page.evaluate(()=>window.data.machine.unavailable=true)
  await poll({temperature:96,utilization:100})
  assert.equal(await status.innerText(),'Readings paused. Showing the last sample.')
  assert.equal(await stamp.getAttribute('datetime'),last)
  assert.equal(await page.locator('#heat').innerText(),'61 °C')
  assert.equal(await path(),history)
  await capture('live-paused-fixture')
  await page.evaluate(()=>window.data.machine.unavailable=false)
  await poll({temperature:57,utilization:18})
  assert.equal(await status.textContent(),'')
  assert.notEqual(await stamp.getAttribute('datetime'),last)
  assert.equal(await page.locator('#heat').innerText(),'57 °C')
  assert.doesNotMatch(await path(),/L/)
  await poll({temperature:55,utilization:10})
  assert.match(await path(),/L/)
})

test('the live graph breaks at a changed card while system memory keeps updating', async t => {
  const {page,poll,capture} = await monitor(t)
  await page.locator('#side [data-place=machine]').click()
  await page.locator('[data-mode=live]').click()
  await page.locator('.inspector[data-live=true]').waitFor()
  const path = () => page.locator('.signal path').getAttribute('d')
  await poll({temperature:64,utilization:25})
  assert.match(await path(),/L/)
  assert.equal(await page.locator('#heat').textContent(),'64 °C')
  await capture('live-healthy-fixture')
  await page.evaluate(()=>window.data.machine.ramAvailable = 4*1024**3)
  await poll({index:8,temperature:98,hwThermalSlowdown:true})
  assert.equal(await page.locator('.telemetry').isVisible(),false)
  assert.equal(await page.locator('#video .amount').textContent(),'Usage unknown')
  assert.match(await page.locator('#video .explain').innerText(),/confirm this is the same graphics card/)
  assert.match(await page.locator('#system .available').textContent(),/^4\.0/)
  await capture('live-adapter-changed-fixture')
  await poll({index:0,temperature:61,hwThermalSlowdown:false})
  assert.equal(await page.locator('#heat').textContent(),'61 °C')
  assert.doesNotMatch(await page.locator('#video .explain').textContent(),/same graphics card/)
  assert.doesNotMatch(await path(),/L/)
  await poll({utilization:12})
  assert.match(await path(),/L/)
  assert(await page.locator('.telemetry').isVisible())
  assert.equal(await page.locator('#heat').textContent(),'61 °C')
  await capture('live-recovered-fixture')
})
