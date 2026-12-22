import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { checked, holdNextReply, open } from './browser.mjs'
import { indexFixture } from './catalog-fixture.mjs'

// The selected recording is in the archive, outside the latest Home results.
// Its file is missing until the person chooses a local copy.
async function review(t, manualClock = false) {
  const data = JSON.parse(readFileSync(new URL('recorded-splits.json',import.meta.url)))
  const {machine:m,setup:s} = data
  const {checks,verdict} = checked()
  Object.assign(m,{at:Date.now(),appsKnown:true,apps:['browser','music']})
  const r = {...s.last,at:m.at-60_000,apps:['browser'],checkLevel:'quick',checkMs:900,checks,verdict,
    environment:{status:'stable',platform:m.platform,arch:m.arch,threads:m.threads,
      driver:m.gpus.find(g=>g.name===s.gpu).driver}}
  const modelBytes = s.model.files[0].bytes
  Object.assign(s,{last:null,installed:false,modelBytes,diskNeeded:s.diskNeeded+modelBytes})
  Object.assign(data,{history:[],reviewable:{[r.id]:s.model.id}})
  const ui = await open(browser,{data,manualClock})
  t.after(ui.close)
  const {page,action} = ui
  await page.setViewportSize({width:320,height:580})
  await page.evaluate(r=>{
    window.archive = [r]
    const bridge = window.__TAURI__.core
    const invoke = bridge.invoke
    bridge.invoke = async (cmd,args)=>cmd==='compare_apps' ?
      {kind:'single',selected:{id:r.id,at:r.at,apps:r.apps,firstMs:r.firstMs,decode:r.decode,
        passed:3,attempted:3,expected:3,ramFree:window.data.machine.ramAvailable,graphicsFree:null}} :
      invoke(cmd,args)
  },r)
  const tap = name=>action(name).press('Enter')
  await tap('history')
  await page.locator('.history button').press('Enter')
  await tap('conditions')
  await tap('repeat-apps')
  const label = page.locator('.decision .kicker').filter({hasText:'Repeat test'})
  await label.waitFor()
  assert.equal(await action('test').innerText(),'Download & test')
  const folder = async ()=>{
    await tap('setup')
    const picker = await holdNextReply(page,'choose_folder')
    await tap('models')
    await picker.wait()
    return picker
  }
  const match = async ()=>{
    const picker = await folder()
    await page.evaluate(()=>{
      const s = window.data.setup
      s.diskNeeded -= s.modelBytes
      Object.assign(s,{installed:true,modelBytes:0})
    })
    const quote = await holdNextReply(page,'home')
    await picker.release({added:1})
    await quote.wait()
    return quote
  }
  const commands = ()=>page.evaluate(()=>window.commands.filter(c=>['start','home'].includes(c.name)))
  return {...ui,tap,folder,match,label,commands,r}
}

test('a local copy changes the price of a repeat without losing the chosen recording',async t=>{
  const {page,action,capture,match,label,commands,tap,r} = await review(t)
  const quote = await match()
  assert.equal((await commands()).at(-1).args.repeatOf,r.id)
  assert(await action('test').isDisabled())
  await quote.release()
  await page.locator('.folder-status').filter({hasText:'Gauge rechecked the fit on Home.'}).waitFor()
  await page.keyboard.press('Escape')
  assert(await label.isVisible())
  assert.match(await page.locator('.decision').innerText(),/Repeat the Quick test.*Gauge saw a browser then\. Now it sees a browser and a music app\./)
  assert.match(await page.locator('.test-cost').innerText(),/Already downloaded/)
  assert.equal(await page.locator('.decision .primary').innerText(),'Test this model')
  assert(!(await commands()).some(c=>c.name==='start'))
  await capture('repeat-local-copy-320-fixture')
  await tap('test')
  await action('cancel').waitFor()
  const {offer} = (await commands()).at(-1).args
  assert.equal(offer.repeatOf,r.id)
  assert.equal(offer.identity,r.identity)
  assert.equal(offer.choices.layers,r.layers)
  assert.equal(offer.modelBytes,0)
  await page.evaluate(r=>{
    window.stage = {stage:'complete',run:{...r,id:'finished',repeatOf:r.id,at:Date.now(),apps:window.data.machine.apps}}
  },r)
  await page.locator('#side [data-place=home]:enabled').waitFor()
  await tap('home')
  await page.locator('.decision').waitFor()
  assert.equal((await commands()).at(-1).args.repeatOf,undefined)
})

test('a repeat survives importing past reports and replacing a rejected copy',async t=>{
  const {page,tap,commands,r,label,action} = await review(t)
  await tap('history')
  const reports = await holdNextReply(page,'choose_folder')
  await tap('results')
  await reports.wait()
  await reports.release({added:1,duplicates:0,skipped:0})
  await page.locator('.folder-status').filter({hasText:'1 measurement added.'}).waitFor()
  await page.keyboard.press('Escape')
  assert(await label.isVisible())
  await tap('test')
  await action('cancel').waitFor()
  assert.equal((await commands()).at(-1).args.offer.repeatOf,r.id)
  await page.evaluate(()=>{window.stage={stage:'failed',interruption:'modelCopy'}})
  const picker = await holdNextReply(page,'choose_folder')
  await tap('replace-copy')
  await picker.wait()
  await page.evaluate(()=>Object.assign(window.data.setup,{installed:true,modelBytes:0,diskNeeded:67108864}))
  await picker.release({added:1})
  await label.waitFor()
  const calls = await commands()
  assert.equal(calls.at(-1).args.repeatOf,r.id)
  assert.equal(calls.at(-1).args.choices.layers,r.layers)
  assert.equal(calls.filter(c=>c.name==='start').length,1)
})

test('cancelling the folder picker keeps the original repeat and does not order a new quote',async t=>{
  const {page,folder,commands,tap,r} = await review(t)
  const before = await commands()
  const picker = await folder()
  await picker.release(null)
  await page.locator('dialog [data-action="models"]:enabled').waitFor()
  await page.keyboard.press('Escape')
  assert.deepEqual(await commands(),before)
  await tap('test')
  const {offer} = (await commands()).at(-1).args
  assert.equal(offer.repeatOf,r.id)
  assert(offer.modelBytes>0)
})

test('a failed folder recheck can retry only the original comparison, even after dismissing Setup',async t=>{
  const {page,match,action,label,commands,tap,r} = await review(t)
  const quote = await match()
  await page.keyboard.press('Escape')
  assert(await action('test').isDisabled())
  await quote.fail('Couldn’t read this folder.')
  await page.getByRole('alert').filter({hasText:'Couldn’t read this folder.'}).waitFor()
  assert.equal(await action('test').count(),0)
  await tap('refresh')
  await label.waitFor()
  assert.equal((await commands()).at(-1).args.repeatOf,r.id)
  assert.equal(await action('test').innerText(),'Test this model')
})

test('a missing baseline and changed setup cannot turn into an ordinary launch',async t=>{
  const {page,match,tap,commands,r} = await review(t)
  const quote = await match()
  await quote.release(null)
  const alert = page.getByRole('alert')
  await alert.filter({hasText:'couldn’t verify the same setup'}).waitFor()
  await page.evaluate(()=>{window.data.machine.gpus[0].driver='changed'})
  await tap('refresh')
  await alert.filter({hasText:'setup has changed'}).waitFor()
  assert.equal(await page.locator('[data-action="test"],[data-action="chat"],dialog[open]').count(),0)
  assert.deepEqual((await commands()).slice(1).map(c=>c.args.repeatOf),[r.id,r.id,r.id])
  await tap('reset')
  await page.locator('.decision').waitFor()
  assert.equal((await commands()).at(-1).args.repeatOf,undefined)
})

test('Check again after a desktop change validates the app groups against the same saved test',async t=>{
  const {page,action,tap,label,commands,r,capture} = await review(t,true)
  await page.evaluate(()=>{window.data.machine.apps=['browser']})
  await page.clock.runFor(2100)
  assert.equal(await action('refresh').innerText(),'Check again')
  await tap('refresh')
  await page.getByRole('alert').filter({hasText:'Still the same app groups'}).waitFor()
  await capture('repeat-apps-unchanged-320-fixture')
  assert.equal(await action('test').count(),0)
  await page.evaluate(()=>{window.data.machine.apps=['editor']})
  await tap('refresh')
  await page.getByRole('alert').filter({hasText:'Keep the earlier groups'}).waitFor()
  await page.evaluate(()=>{window.data.machine.apps=['browser','editor']})
  await tap('refresh')
  await label.waitFor()
  assert.match(await page.locator('.reason').innerText(),/Gauge saw a browser then\. Now it sees a browser and an editor\./)
  assert.deepEqual((await commands()).slice(1).map(c=>c.args.repeatOf),[r.id,r.id,r.id,r.id])
})

test('leaving a repeat during a folder recheck prevents its late result from replacing Explore',async t=>{
  const {page,match,tap,commands} = await review(t)
  const quote = await match()
  await page.keyboard.press('Escape')
  await page.evaluate(index=>{window.index=index},indexFixture())
  await tap('explore')
  await page.locator('.catalog-row').first().waitFor()
  await quote.release(null)
  assert(await page.locator('.catalog-row').first().isVisible())
  assert.equal(await page.locator('dialog[open],.decision,[role="alert"]').count(),0)
  assert(!(await commands()).some(c=>c.name==='start'))
})
