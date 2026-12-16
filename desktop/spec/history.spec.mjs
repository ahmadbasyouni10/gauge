import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { fixture, holdNextReply, open } from './browser.mjs'

const prior = JSON.parse(readFileSync(new URL('../../docs/research/cache-trial.json', import.meta.url)))

function cpuOffer() {
  const h = fixture()
  h.history = [prior]
  h.otherSetupId = prior.id
  h.reviewable = {[prior.id]:h.setup.model.id}
  Object.assign(h.machine,{gpus:[],cpu:prior.cpu})
  Object.assign(h.setup,{last:null,backend:'cpu',gpu:null,layers:0,runtimeId:'b13171-linux-cpu',
    checkRunId:undefined,gpuNeeded:0,ramNeeded:6*1024**3,installed:false,modelBytes:h.setup.model.files[0].bytes})
  return h
}

test('a previous 9B miss on the GPU stays visible without grading a new processor offer',async t=>{
  const {page,action,capture,close} = await open(browser,{data:cpuOffer()})
  t.after(close)
  const main = page.locator('main')
  assert.match(await main.innerText(),/missed a check with the RTX 3060/)
  assert.equal(await action('chat').count(),0)
  assert.equal(await action('test').innerText(),'Download & test')
  const note = action('record')
  assert.equal(await note.getAttribute('data-id'),prior.id)
  assert.match(await note.innerText(),/Same file, different setup · RTX 3060[\s\S]+Quick chat test[\s\S]+2 of 3 passed[\s\S]+Follow instructions/)
  assert.doesNotMatch(await main.innerText(),/Cooking|13\.5 tokens|Untested|Cooked/)
  await capture('prior-device')
  await page.setViewportSize({width:320,height:740})
  await capture('prior-device-320')
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await note.press('Enter')
  const panel = page.getByRole('dialog')
  assert.match(await panel.innerText(),/Measured .*RTX 3060/)
  assert.equal(await action('review').innerText(),'Recheck fit on Home')
  assert.match(await panel.innerText(),/Different from the setup on Home.*device/)
  assert.match(await panel.innerText(),/third word instead of the fourth/)
  await capture('prior-device-check')
  await page.keyboard.press('Escape')
  await page.locator('#task').selectOption('math')
  await page.waitForFunction(()=>window.commands.filter(c=>c.name==='home').length>=2)
  assert.equal(await action('record').count(),0)
  await page.evaluate(()=>{window.data.setup.model.files[0].sha256='f'.repeat(64)})
  await page.locator('#task').selectOption('chat')
  await page.locator('.decision').getByText('Quick test').waitFor()
  assert.equal(await action('record').count(),0)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

async function many(t) {
  const data = fixture()
  const {trace, ...archived} = prior
  const rows = Array.from({length:527},(_,i)=>({...data.history[2], id:'row-'+i, at:prior.at+60000*(520-i)}))
  rows[520] = archived
  data.history = rows.slice(0,500)
  data.reviewable = {[prior.id]:data.setup.model.id}
  const ui = await open(browser,{data})
  t.after(ui.close)
  await ui.page.evaluate(rows=>{window.archive=rows}, rows)
  await ui.action('history').press('Enter')
  return {...ui,dialog:ui.page.getByRole('dialog'),trace}
}

test('a late page restores the same row across details, comparison, review and replay',async t=>{
  const {page,action,capture,dialog,trace} = await many(t)
  const rows = dialog.locator('.history button')
  const next = action('older')
  await next.waitFor()
  assert.equal(await rows.count(),40)
  await capture('history-newest-fixture')
  const inserted = await page.evaluate(()=>{
    const r = {...window.archive[0],id:'extra',at:Date.now()}
    window.archive.unshift(r)
    return r.id
  })
  const ids = []
  for (let n=0;n<13;n++) {
    ids.push(...await rows.evaluateAll(buttons=>buttons.map(b=>b.dataset.id)))
    await next.press('Enter')
  }
  ids.push(...await rows.evaluateAll(buttons=>buttons.map(b=>b.dataset.id)))
  assert.equal(ids.length,527)
  assert.equal(new Set(ids).size,527)
  assert(!ids.includes(inserted))
  assert.equal(await next.count(),0)
  const entry = rows.first()
  assert.equal(await entry.getAttribute('data-id'),prior.id)
  await action('newer').press('Enter')
  assert.equal(await entry.getAttribute('data-id'),'row-480')
  await next.press('Enter')
  await page.setViewportSize({width:320,height:580})
  await capture('history-oldest-320-fixture')
  await rows.last().press('Enter')
  await dialog.getByRole('button',{name:'All tests'}).press('Enter')
  assert(await rows.last().evaluate(el=>el===document.activeElement && el.getBoundingClientRect().bottom<=innerHeight))
  await capture('history-resume-320-fixture')
  await entry.press('Enter')
  assert.equal(await action('review').count(),1)
  await action('conditions').press('Enter')
  await dialog.getByRole('alert').waitFor()
  await dialog.getByRole('button',{name:'Test details'}).press('Enter')
  const get = await holdNextReply(page,'replay')
  await action('replay').press('Enter')
  await get.wait()
  await get.release(trace)
  await page.locator('#playhead').waitFor()
  const commands = await page.evaluate(()=>window.commands)
  assert.deepEqual(commands.filter(c=>['replay','compare_apps'].includes(c.name)).map(c=>c.args.id),[prior.id,prior.id])
  assert(!commands.some(c=>c.name==='start'))
})

test('an archived result can request a fresh quote without running anything',async t=>{
  const {action,page,dialog} = await many(t)
  const response = await holdNextReply(page,'history_page')
  await action('older').press('Enter')
  await response.wait()
  await response.release({runs:[prior],next:null,skipped:1,reviewable:{[prior.id]:'q35-9'}})
  await dialog.locator('.history button').press('Enter')
  await action('review').press('Enter')
  await page.locator('.decision').waitFor()
  const calls = await page.evaluate(()=>window.commands)
  assert.equal(calls.filter(c=>c.name==='home').at(-1).args.choices.selected,'q35-9')
  assert(!calls.some(c=>c.name==='start'))
})

test('unreadable records and page failures leave a path to older tests and to the last good page',async t=>{
  const {action,page,dialog,capture} = await many(t)
  const stalled = await holdNextReply(page,'history_page')
  await action('older').press('Enter')
  await stalled.wait()
  await capture('history-reading-fixture')
  await stalled.release({runs:[],next:'row-79',skipped:40,reviewable:{}})
  await dialog.getByText(/40 saved tests/).waitFor()
  assert.doesNotMatch(await dialog.innerText(),/Nothing on the stove/)
  await capture('history-skipped-fixture')
  await action('older').press('Enter')
  const row = dialog.locator('.history button').first()
  assert.equal(await row.getAttribute('data-id'),'row-80')
  const failed = await holdNextReply(page,'history_page')
  await action('older').press('Enter')
  await failed.wait()
  await failed.fail('Private database path')
  await dialog.getByRole('alert').waitFor()
  assert.doesNotMatch(await dialog.innerText(),/Private database|Nothing on the stove/)
  await capture('history-read-error-fixture')
  await action('history-return').press('Enter')
  assert.equal(await row.getAttribute('data-id'),'row-80')
  const later = await holdNextReply(page,'history_page')
  await action('older').press('Enter')
  await later.wait()
  await page.keyboard.press('Escape')
  await action('history').press('Enter')
  await row.waitFor()
  await later.release()
  assert.equal(await row.getAttribute('data-id'),'row-0')
})
