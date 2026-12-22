import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { open } from './browser.mjs'
import { energyReading, replayView } from '../dist/playback.js'
import { capacity } from '../dist/split.js'
import { memorySize } from '../dist/format.js'

const read = path => JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'))
const recordings = read('../../docs/research/energy.json')

test('normalize a measured counter change with the actual sample and verified placement', () => {
  assert.deepEqual(recordings.trials.map(r => energyReading(r,r.trace).rate),['0.24','0.87','0.92','0.28'])
  const r = recordings.trials[1]
  assert.equal(energyReading(r,r.trace).measured,'403,159')
  assert.equal(energyReading(r,r.trace).elapsed,2550)
  assert.equal(energyReading(r,r.trace).margin,12)
  const tiny = {...r.trace,energy:{...r.trace.energy,mj:1200}}
  assert(replayView(r,tiny,false).includes('Under 0.01 Wh per 1,000'))
  for (const patch of [{output:40},{backend:'cpu'},{layers:0},{reportedLayers:17},{repeats:2}])
    assert.equal(energyReading({...r,...patch},r.trace),undefined)
  for (const patch of [{finishedMs:undefined},{energy:undefined},{placement:null},{unified:true}])
    assert.equal(energyReading(r,{...r.trace,...patch}),undefined)
  assert.match(replayView({...r,output:40},r.trace,false),/GPU energy was recorded/)
  assert.match(replayView(r,{...r.trace,energy:undefined},false),/no verified pair/)
})

test('missing samples stay out of the slowdown claim', () => {
  const r = structuredClone(recordings.trials[1])
  const {trace:t} = r
  const message = () => replayView(r,t,false)
  for (const sample of t.samples) delete sample.thermalSlowdown
  assert(!message().includes('slowdown'))
  t.samples[0].thermalSlowdown = false
  t.samples[1].thermalSlowdown = true
  t.samples[1].unavailable = true
  assert(message().includes('Only 1 of '+t.samples.length+' samples'))
  assert(!message().includes('no heat-related slowdown'))
  t.samples[1].unavailable = false
  assert(message().includes('reported a heat-related slowdown at'))
})

function history(r) {
  const h = read('recorded-splits.json')
  h.history = [r]
  h.setup.last = r
  return h
}

test('the saved Ubuntu split replays as measured on a computer with different live readings', async t => {
  const r = read('../../docs/research/cache-trial.json')
  const {page,action,capture,close} = await open(browser,{data:history(r)})
  t.after(close)
  await action('record').click()
  assert.match(await page.locator('.sheet-body').innerText(),/Follow instructions/)
  await action('replay').click()
  await page.locator('#playhead').press('End')
  await page.locator('.method summary').click()
  const table = page.getByRole('table',{name:'Buffers reported by the loader'})
  assert.deepEqual(await table.getByRole('cell').allTextContents(),
    ['2,703.38','2,703.53','64.00','64.00','27.22','23.03'])
  assert.match(await page.locator('.method').innerText(),/b13171-linux-cuda/)
  assert.ok(await page.evaluate(()=>!window.commands.some(c=>c.name==='start'||c.name==='sample')))
  await capture('cache-recording')
})

test('phase jumps and pauses announce the playhead without speaking each frame', async t => {
  const r = recordings.trials[1]
  const {page,action,close} = await open(browser,{data:history(r)})
  t.after(close)
  await action('record').click()
  await action('replay').click()
  const rail = page.locator('#playhead')
  await rail.waitFor()
  assert.match(await page.locator('.playback h1').innerText(),/Q4_K_M/)
  assert.equal(await page.locator('.track-controls output').count(),0)
  const status = page.locator('.track-controls [role=status]')
  await status.evaluate(el=>{
    window.spoken = []
    new MutationObserver(()=>window.spoken.push(el.textContent)).observe(el,{childList:true})
  })
  const spoken = () => page.evaluate(()=>window.spoken)
  const play = page.locator('#play')
  await play.click()
  await page.waitForFunction(()=>document.getElementById('playhead').valueAsNumber > 150)
  assert.deepEqual(await spoken(),[])
  await play.click()
  assert.deepEqual(await spoken(),[await rail.getAttribute('aria-valuetext')])
  await rail.press('Home')
  assert.equal((await spoken()).length,1)
  await page.locator('[data-phase=read]').click()
  assert.match((await spoken())[1],/Reading the prompt/)
  await page.locator('[data-step="1"]').click()
  assert.equal((await spoken()).length,3)
  await rail.press('End')
  await rail.press('ArrowLeft')
  await play.click()
  await page.waitForFunction(()=>window.spoken.length===4)
  assert.match((await spoken())[3],/Wrote · 128 tokens/)
})

test('the recording stops writing before the final sample and keeps energy off the time axis', async t => {
  const r = recordings.trials[1]
  const {page,action,capture,close} = await open(browser,{data:history(r)})
  t.after(close)
  await action('record').click()
  await action('replay').click()
  const rail = page.locator('#playhead')
  await rail.waitFor()
  const e = page.locator('.board-energy')
  const text = 'GPU energy · 403 J for 128 output tokens'
  assert.equal(await e.locator('summary').innerText(),text)
  assert.equal(await page.locator('.collecting').innerText(),'First recorded reading')
  await capture('energy-first')
  const seek = ms => rail.evaluate((el,ms)=>{
    el.value = String(ms)
    el.dispatchEvent(new Event('input'))
  },ms)
  await seek(r.trace.load[1].ms-1)
  assert.equal(await page.locator('#phase').innerText(),'Loading')
  await seek(r.trace.load[1].ms)
  assert.equal(await page.locator('#phase').innerText(),'Load report · 10%')
  await rail.press('End')
  await page.locator('[data-step="-1"]').click()
  assert.equal(Number(await rail.inputValue()),r.trace.finishedMs)
  assert.match(await page.locator('#phase').innerText(),/Wrote · 128 tokens/)
  await rail.press('End')
  assert.equal(await page.locator('#threshold').innerText(),'Limit '+r.trace.thermalLimit+' °C')
  assert.equal(await page.locator('#heat').innerText(),'58 °C')
  assert.match(await page.locator('#video .explain').innerText(),/About 0\.2\sGiB unreported/)
  const top = await page.locator('.telemetry strong').evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().top))
  assert(Math.max(...top) - Math.min(...top) < 1,top.join(', '))
  await capture('energy-last')
  await e.locator('summary').press('Enter')
  assert.match(await e.innerText(),/0\.87 Wh per 1,000 output tokens/)
  assert.match(await e.innerText(),/403,159 millijoules/)
  await capture('energy-explained')
  for (const width of [900,640,380,320]) {
    await page.setViewportSize({width,height:760})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth))
    if (width===380) await capture('energy-small')
  }
  await rail.press('Home')
  assert.equal(await e.locator('summary').innerText(),text)
  assert.equal(await page.locator('#heat').innerText(),r.trace.samples[0].temperature+' °C')
  assert.ok(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

test('temperature alone cannot show throttling, and a positive flag resets on seek', async t => {
  const r = structuredClone(recordings.trials[1])
  const samples = r.trace.samples
  samples[0].temperature = r.trace.thermalLimit + 1
  Object.assign(samples.at(-1),{thermalSlowdown:true,temperature:null,utilization:null,watts:null,fan:null})
  const {page,action,capture,close} = await open(browser,{data:history(r)})
  t.after(close)
  await action('record').click()
  await action('replay').click()
  const rail = page.locator('#playhead')
  const note = page.locator('#threshold')
  assert.match(await note.innerText(),/Limit/)
  await rail.press('End')
  assert.equal(await note.innerText(),'Slowed by heat')
  assert(await note.isVisible())
  assert.equal(await page.locator('#heat').innerText(),'Unavailable')
  await capture('energy-slowdown-fixture')
  await rail.press('Home')
  assert.match(await note.innerText(),/Limit/)
})

test('the mark and the colored band respect the usable budget on both sides of a drag', async t => {
  const data = read('recorded-splits.json')
  const card = data.machine.gpus[0]
  card.free = 2*1024**3
  const point = data.projection.points.at(-1)
  point.blocked = 'gpu'
  const {page,action,capture,close} = await open(browser,{data})
  t.after(close)
  await action('machine').click()
  const part = page.locator('#video')
  const c = capacity({...card,add:point.gpuNeeded,reserve:point.reserveGpu})
  assert.equal(c.usable,card.used + card.free - point.reserveGpu)
  assert.equal(await part.locator('.usable').textContent(),memorySize(c.usable)+' usable')
  assert.match(await part.locator('.amount').textContent(), /needed/)
  const mark = () => part.locator('.assembly').getAttribute('data-limit')
  const slider = page.locator('#layers')
  for (const width of [1220,1144,1110,940,610,380,320]) {
    await page.setViewportSize({width,height:820})
    await slider.press('End')
    assert.equal(await mark(),(c.usable/card.total).toFixed(4))
    assert(await page.locator('#apply').isDisabled())
    assert.equal(await page.locator('#apply').evaluate(el=>getComputedStyle(el).opacity),'1')
    if ([1220,940,320].includes(width)) await capture('limit-'+width)
    if (width === 1220) {
      await action('theme').click()
      await capture('limit-light')
      await action('theme').click()
    }
    const top = await page.locator('.part .amount').evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().top))
    assert(Math.abs(top[0]-top[1]) < 1, 'Memory rows shifted at '+width+' px')
    const position = await slider.boundingBox()
    await slider.press('Home')
    assert.equal(await mark(),null)
    assert.equal(position.y,(await slider.boundingBox()).y)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
})
