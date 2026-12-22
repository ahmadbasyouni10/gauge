import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { open } from './browser.mjs'
import { data, studyId } from './coding-fixture.mjs'

// A synthetic projection, independent of the raw record shown in Test history.
const sample = {
  day:'2026-12-15', title:'Fixture 9B', quant:'Q4_K_M', device:'GeForce RTX 3060',
  runtime:'llama.cpp · CUDA', context:4096, kind:'chat', grade:'cooked', reason:'failed',
  level:'quick', passed:2, attempted:3, expected:3, missed:['Follow instructions'],
  decode:54.844, firstMs:105, temperature:60, client:null, medianMs:null,
  sample:{benchmark:false,depth:0,repeats:1,output:128},requested:33,confirmed:33,cpuExperts:0,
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
        const img = document.querySelector('.ticket img')
        const canvas = document.createElement('canvas')
        canvas.width = img.naturalWidth
        canvas.height = img.naturalHeight
        canvas.getContext('2d').drawImage(img,0,0)
        const pixels = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data
        window.saved = (window.saved || 0) + 1
        window.same = args instanceof Uint8Array && args.length===pixels.length &&
          args.every((v,i)=> v===pixels[i] && (i%4!==3 || v===255))
        if (window.delaySave) await new Promise(resolve=>{window.resume=resolve})
        if (window.reject) throw window.reject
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
  const image = dialog.locator('.ticket img')
  const save = dialog.getByRole('button',{name:'Save PNG'})
  const back = dialog.getByRole('button',{name:'Back'})
  return {...view,dialog,preview,image,save,back,id:run.id}
}

test('a focused ticket prints the task, not the chat depth with the same number of questions',async t=>{
  const {preview,image,capture} = await setup(t,{kind:'task',level:'math',missed:['Split a budget']})
  await preview()
  const text = await image.getAttribute('alt')
  assert.match(text,/Arithmetic test/)
  assert.match(text,/Checks passed 2 of 3/)
  assert.match(text,/Split a budget/)
  assert.doesNotMatch(text,/Quick|chat/i)
  await capture('ticket-math')
})

test('only the reviewed saved record reaches image and keyboard save',async t=>{
  const {page,preview,image,capture,save,back,id} = await setup(t)
  await preview()
  const text = await image.getAttribute('alt')
  assert.deepEqual(await page.evaluate(()=>window.requests),[{source:{kind:'run',id}}])
  assert.match(text,/15 Dec 2026 UTC.+Fixture 9B.+Cooked.+Follow instructions.+54.8 tokens.s.+60 °C/)
  assert.match(text,/GPU layers reported 33/)
  assert.doesNotMatch(text,/GPU layers confirmed/)
  assert.doesNotMatch(text,/GPU layers requested/)
  assert.doesNotMatch(text,/PRIVATE/)
  const [w,h] = await image.evaluate(c=>[c.naturalWidth,c.naturalHeight])
  assert.equal(w,1080)
  assert(h>=900 && h<=2400 && h%3===0)
  await capture('ticket-quick')
  assert.equal(await page.evaluate(()=>window.saved),undefined)
  await page.evaluate(()=>{window.delaySave=true})
  await save.press('Enter')
  await page.waitForFunction(()=>window.resume)
  assert(await save.isDisabled())
  assert(await page.evaluate(()=>window.same))
  await page.getByText('Choose where to save the ticket PNG.').waitFor()
  await capture('ticket-save-pending-fixture')
  await page.evaluate(()=>window.resume())
  await page.getByText('Ticket saved.').waitFor()
  await capture('ticket-saved')
  assert(await save.evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Shift+Tab')
  assert(await back.evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Enter')
  assert.equal(await image.count(),0)
  assert.match(await page.getByRole('dialog').innerText(),/PRIVATE/)
  assert.equal(await page.evaluate(()=>window.saved),1)
})

test('a ranked pair saves the original study index, with a task time and no invented readings',async t=>{
  const {page,preview,image,capture,back} = await setup(t,{
    kind:'coding',client:'Aider',title:'Fixture 35B A3B',level:null,quant:'IQ3_XXS',medianMs:36000,
    passed:7,attempted:10,expected:10,temperature:null,decode:null,firstMs:null,reason:null,
    repairs:{reliable:3,tasks:5,rounds:2},
    sample:undefined,requested:42,confirmed:null,cpuExperts:29,
  },true)
  await preview()
  const label = await image.getAttribute('alt')
  assert.match(label,/Aider.+JavaScript repairs.+3 of 5 repairs passed both rounds.+One miss rules out unattended work.+7 of 10.+36 s.+Not recorded/)
  assert.doesNotMatch(label,/tokens.s|°C|Reply starts after|PRIVATE/)
  assert.match(label,/GPU layers requested 42.+CPU expert layers requested 29/)
  assert.deepEqual(await page.evaluate(()=>window.requests),[{source:{kind:'coding',id:studyId,row:3}}])
  await capture('ticket-coding')
  await back.click()
  assert.match(await page.getByRole('dialog').innerText(),/Aider · Fixture 35B/)
})

test('short windows retain a reachable action with long names and skipped checks',async t=>{
  const {page,dialog,preview,image,capture,save} = await setup(t,{
    level:'deep',title:'Fixture model long enough for two lines 300B',
    device:'GeForce RTX 4090 Laptop GPU',attempted:5,expected:6,missed:['Follow instructions','Extract JSON','Calculate totals'],
  })
  await page.setViewportSize({width:320,height:380})
  await page.evaluate(()=>{document.documentElement.dataset.theme='light'})
  await preview()
  assert.match(await image.getAttribute('alt'),/Skipped 1/)
  assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1))
  assert.match(await dialog.innerText(),/Scroll to review/)
  const rect=await save.boundingBox()
  assert(rect.y+rect.height<=380 && rect.y>0)
  await capture('ticket-narrow')
  const viewport = dialog.locator('.ticket-window')
  await viewport.press('End')
  await dialog.getByText('Only the ticket image goes into the PNG.').waitFor()
  await capture('ticket-narrow-end')
  for (const [code,reason] of [['conflict','A file already has that name. Save the ticket under a new name.'],
    ['write','Check free space for the ticket PNG or choose another folder.']]) {
    await page.evaluate(code=>window.reject=code,code)
    await save.press('Space')
    const warning=dialog.getByText(reason,{exact:true})
    await warning.waitFor()
    assert(await save.isEnabled())
    assert(await save.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight))
    assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1))
    await capture('ticket-narrow-'+code)
  }
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
})

test('missing labels and speed-only tests keep an explicit limit on the verdict',async t=>{
  const {preview,image,capture} = await setup(t,{
    day:'',title:'Unlisted model',quant:null,kind:'speed',reason:'speedOnly',grade:'ungraded',
    level:null,temperature:null,context:null,firstMs:null,decode:14.99,
    sample:{benchmark:true,depth:4096,repeats:3,output:128},requested:99,confirmed:null,
  })
  await preview()
  const alt = await image.getAttribute('alt')
  assert.match(alt,/Date missing.+Unknown precision.+Speed only.+wasn’t tested.+under 15 tokens.s/)
  assert.doesNotMatch(alt,/Cooked|Cooking|Checks passed|°C/)
  assert.match(alt,/Imported llama-bench.+Prior tokens 4,096.+Mean writing speed.+Repetitions 3.+GPU layers requested All \(legacy\)/)
  await capture('ticket-speed')
})

test('late previews and save responses cannot replace a second result',async t=>{
  const {page,preview,back,dialog,image,save,capture} = await setup(t)
  await page.evaluate(()=>window.hold=true)
  await preview()
  await page.waitForFunction(()=>window.release)
  const waiting = await back.boundingBox()
  await capture('ticket-preparing')
  await back.click()
  await page.evaluate(()=>{window.hold=false; window.record.title='Next test'})
  await preview()
  await image.waitFor()
  assert.deepEqual(await back.boundingBox(),waiting)
  await page.evaluate(async ()=>{window.release(); await new Promise(requestAnimationFrame)})
  assert.match(await image.getAttribute('alt'),/Next test/)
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
  await page.evaluate(()=>window.reject='PRIVATE')
  await save.click()
  await dialog.getByText(/Couldn’t save/).waitFor()
  assert(await save.isEnabled())
  assert.doesNotMatch(await dialog.innerText(),/PRIVATE|Ticket saved/)
  await capture('ticket-file-error')
  for (const [code,message] of Object.entries({
    busy:'Finish saving', conflict:'A file already has that name. Save the ticket under a new name.', write:'Check free space for the ticket PNG or choose another folder.',
    location:'ending in .png', preview:'Couldn’t read the image',
  })) {
    await page.evaluate(code=>window.reject=code,code)
    await save.click()
    await dialog.getByText(message).waitFor()
    assert(await save.isEnabled())
    assert.doesNotMatch(await dialog.innerText(),/PRIVATE|Ticket saved/)
    await capture('ticket-save-'+code+'-fixture')
  }
  await back.click()
  await page.evaluate(()=>window.record=null)
  await preview()
  await dialog.getByText(/Couldn’t prepare/).waitFor()
  assert.equal(await save.count(),0)
  assert.doesNotMatch(await dialog.innerText(),/PRIVATE/)
  await capture('ticket-record-error')
})

test('a delayed save failure leaves a reader who moved to Back in place',async t=>{
  const {page,dialog,preview,image,back,save} = await setup(t)
  await page.setViewportSize({width:320,height:320})
  await page.evaluate(()=>{window.hold=true;window.delaySave=true;window.reject='write'})
  await preview()
  await page.waitForFunction(()=>window.release)
  assert(await save.isDisabled())
  await page.evaluate(()=>window.release())
  await image.waitFor()
  assert(await save.isEnabled())
  await save.press('Enter')
  await page.waitForFunction(()=>window.resume)
  await back.focus()
  await page.evaluate(()=>window.resume())
  await dialog.getByText('Check free space for the ticket PNG or choose another folder.').waitFor()
  assert(await back.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().bottom<=innerHeight))
  assert(await save.isEnabled())
})

test('a missing layer count and a confirmed mismatch are separate findings',async t=>{
  const {preview,image,back,page} = await setup(t,{reason:'placement',confirmed:null,missed:[],passed:3})
  await preview()
  assert.match(await image.getAttribute('alt'),/GPU layer count unconfirmed/)
  await back.click()
  await page.evaluate(()=>window.record.confirmed=31)
  await preview()
  assert.match(await image.getAttribute('alt'),/Layer placement differed from the plan/)
})

test('a brief failed reply never becomes a full-length speed sample',async t=>{
  const {preview,image,capture,back,page} = await setup(t,{
    sample:{benchmark:false,depth:0,repeats:1,output:62},requested:1,confirmed:null,
  })
  await preview()
  const alt = await image.getAttribute('alt')
  assert.match(alt,/Cooked.+Missed.+Wrote 62 of 128 tokens.+excluded from comparisons.+GPU layers requested 1/)
  await capture('ticket-short')
  for (const [ms,grade,reason,words] of [
    [2000,'cooking','passed',/The reply started within 2 seconds/],
    [2001,'simmering','late',/The reply took over 2 seconds to start/],
  ]) {
    await back.click()
    await page.evaluate(([ms,grade,reason])=>{
      Object.assign(window.record,{firstMs:ms,grade,reason,missed:[],passed:3,decode:15})
      window.record.sample.output=128
    },[ms,grade,reason])
    await preview()
    assert.match(await image.getAttribute('alt'),words)
  }
})
