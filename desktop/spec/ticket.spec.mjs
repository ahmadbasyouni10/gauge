import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launch, open } from './browser.mjs'
import { data, studyId } from './coding-fixture.mjs'

let browser
before(async () => { browser = await launch() })
after(async () => { await browser?.close() })

// A synthetic projection, independent of the raw record shown in Test history.
const sample = {
  day:'2026-12-15', title:'Fixture 9B', quant:'Q4_K_M', device:'GeForce RTX 3060',
  runtime:'llama.cpp · CUDA', context:4096, kind:'chat', grade:'cooked', reason:'failed',
  level:'quick', passed:2, attempted:3, expected:3, missed:['Follow instructions'],
  decode:54.844, firstMs:105, temperature:60, client:null, medianMs:null,
}

async function setup(t, fields={}, coding=false) {
  const home = data()
  const run = home.history[0]
  run.cpu = 'PRIVATE'
  const view = await open(browser,{data:home})
  t.after(view.close)
  const {page,action} = view
  await page.evaluate(record=>{
    window.record = record
    window.requests = []
    const invoke = window.__TAURI__.core.invoke
    window.__TAURI__.core.invoke = async (name,args) => {
      if (name==='preview_ticket') {
        window.requests.push(args)
        const ticket = structuredClone(window.record)
        if (window.hold) await new Promise(resolve=>{window.release=resolve})
        if (!ticket) throw Error('PRIVATE')
        return ticket
      }
      if (name==='save_ticket') {
        const canvas = document.querySelector('.ticket canvas')
        const pixels = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data
        window.saved = (window.saved || 0) + 1
        window.same = args instanceof Uint8Array && args.length===pixels.length &&
          args.every((v,i)=> v===pixels[i] && (i%4!==3 || v===255))
        if (window.delaySave) await new Promise(resolve=>{window.resume=resolve})
        if (window.reject) throw 'PRIVATE'
        return !window.cancel
      }
      return invoke(name,args)
    }
  },{...sample,...fields})
  const dialog = page.getByRole('dialog')
  if (coding) {
    await action('coding').press('Enter')
    await page.locator('button.pair-line').first().press('Enter')
  } else {
    await action('history').press('Enter')
    await dialog.locator('.history button').first().press('Enter')
  }
  const preview = async () => dialog.getByRole('button',{name:'Kitchen ticket'}).press('Enter')
  const canvas = dialog.locator('canvas')
  const save = dialog.getByRole('button',{name:'Save PNG'})
  const back = dialog.getByRole('button',{name:'Back'})
  return {...view,dialog,preview,canvas,save,back,id:run.id}
}

test('only the reviewed saved record reaches image and keyboard save',async t=>{
  const {page,preview,canvas,capture,save,back,id} = await setup(t)
  await preview()
  const text = await canvas.getAttribute('aria-label')
  assert.deepEqual(await page.evaluate(()=>window.requests),[{source:{kind:'run',id}}])
  assert.match(text,/15 Dec 2026 UTC.+Fixture 9B.+Cooked.+Follow instructions.+54.8 tokens.s.+60 °C/)
  assert.doesNotMatch(text,/PRIVATE/)
  const [w,h] = await canvas.evaluate(c=>[c.width,c.height])
  assert.equal(w,1080)
  assert(h>=900 && h<=2400 && h%3===0)
  await capture('ticket-quick')
  assert.equal(await page.evaluate(()=>window.saved),undefined)
  await page.evaluate(()=>{window.delaySave=true})
  await save.press('Enter')
  await page.waitForFunction(()=>window.resume)
  assert(await save.isDisabled())
  assert(await page.evaluate(()=>window.same))
  await page.evaluate(()=>window.resume())
  await page.getByText('Ticket saved.').waitFor()
  await capture('ticket-saved')
  await back.press('Enter')
  assert.equal(await canvas.count(),0)
  assert.match(await page.getByRole('dialog').innerText(),/PRIVATE/)
  assert.equal(await page.evaluate(()=>window.saved),1)
})

test('a ranked pair saves the original study index, with a task time and no invented readings',async t=>{
  const {page,preview,canvas,capture,back} = await setup(t,{
    kind:'coding',client:'Aider',title:'Fixture 35B A3B',level:null,quant:'IQ3_XXS',medianMs:36000,
    passed:7,attempted:10,expected:10,temperature:null,decode:null,firstMs:null,reason:null,
  },true)
  await preview()
  const label = await canvas.getAttribute('aria-label')
  assert.match(label,/Aider.+JavaScript repairs.+unattended.+7 of 10.+36 s.+Not recorded/)
  assert.doesNotMatch(label,/tokens.s|°C|First token|PRIVATE/)
  assert.deepEqual(await page.evaluate(()=>window.requests),[{source:{kind:'coding',id:studyId,row:3}}])
  await capture('ticket-coding')
  await back.click()
  assert.match(await page.getByRole('dialog').innerText(),/Aider · Fixture 35B/)
})

test('short windows retain a reachable action with long names and skipped checks',async t=>{
  const {page,dialog,preview,canvas,capture,save} = await setup(t,{
    level:'deep',title:'Fixture model long enough for two lines 300B',
    device:'GeForce RTX 4090 Laptop GPU',attempted:5,expected:6,missed:['Follow instructions','Extract JSON','Calculate totals'],
  })
  await page.setViewportSize({width:320,height:380})
  await page.evaluate(()=>{document.documentElement.dataset.theme='light'})
  await preview()
  assert.match(await canvas.getAttribute('aria-label'),/Skipped 1/)
  assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1))
  const rect=await save.boundingBox()
  assert(rect.y+rect.height<=380 && rect.y>0)
  await capture('ticket-narrow')
  await dialog.evaluate(d=>d.scrollTop=d.scrollHeight)
  await capture('ticket-narrow-end')
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
})

test('missing labels and speed-only tests keep an explicit limit on the verdict',async t=>{
  const {preview,canvas,capture} = await setup(t,{
    day:'',title:'Unlisted model',quant:null,kind:'speed',reason:'speedOnly',grade:'ungraded',
    level:null,temperature:null,context:null,firstMs:null,decode:14.99,
  })
  await preview()
  const alt = await canvas.getAttribute('aria-label')
  assert.match(alt,/Date missing.+Unknown precision.+Speed only.+wasn’t tested.+under 15 tokens.s/)
  assert.doesNotMatch(alt,/Cooked|Cooking|Checks passed|°C/)
  await capture('ticket-speed')
})

test('late previews and save responses cannot replace a second result',async t=>{
  const {page,preview,back,dialog,canvas,save,capture} = await setup(t)
  await page.evaluate(()=>window.hold=true)
  await preview()
  await page.waitForFunction(()=>window.release)
  await capture('ticket-preparing')
  await back.click()
  await page.evaluate(()=>{window.hold=false; window.record.title='Next test'})
  await preview()
  await canvas.waitFor()
  await page.evaluate(async ()=>{window.release(); await new Promise(requestAnimationFrame)})
  assert.match(await canvas.getAttribute('aria-label'),/Next test/)
  await page.evaluate(()=>window.delaySave=true)
  await save.click()
  await page.waitForFunction(()=>window.resume)
  await back.click()
  await page.evaluate(async ()=>{window.resume(); await new Promise(requestAnimationFrame)})
  assert.doesNotMatch(await dialog.innerText(),/saved\./)
})

test('picker cancellation and failure allow another try without leaking native errors',async t=>{
  const {page,dialog,preview,save,back,capture} = await setup(t)
  await preview()
  await page.evaluate(()=>window.cancel=true)
  await save.click()
  await dialog.getByText('Save cancelled.').waitFor()
  await capture('ticket-cancelled')
  await page.evaluate(()=>window.reject=true)
  await save.click()
  await dialog.getByText(/Couldn’t save/).waitFor()
  assert(await save.isEnabled())
  assert.doesNotMatch(await dialog.innerText(),/PRIVATE|Ticket saved/)
  await capture('ticket-file-error')
  await back.click()
  await page.evaluate(()=>window.record=null)
  await preview()
  await dialog.getByText(/Couldn’t prepare/).waitFor()
  assert.equal(await save.count(),0)
  assert.doesNotMatch(await dialog.innerText(),/PRIVATE/)
  await capture('ticket-record-error')
})
