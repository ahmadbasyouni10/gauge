import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { checked, fixture, holdNextReply, open } from './browser.mjs'
import { localReview } from '../dist/choice.js'
import { indexFixture } from './catalog-fixture.mjs'

function alternatives() {
  const data = fixture()
  const failed = checked('cooked','deep')
  const installed = {...structuredClone(data.setup), last:failed, failedChecks:true, checkRunId:failed.id}
  data.reviewable = {[failed.id]:installed.model.id}
  data.localReviewId = failed.id
  data.history = [failed]
  data.ruledOutChat = 1
  Object.assign(data.setup,{last:null,installed:false,modelBytes:536870912})
  Object.assign(data.setup.model,{id:'other',title:'Another model'})
  data.setup.model.files[0].sha256 = 'f'.repeat(64)
  return {data,installed,failed}
}

async function review(t, options = {}) {
  const {data,installed,failed} = alternatives()
  const ui = await open(browser,{data,...options})
  t.after(ui.close)
  return {...ui,installed,failed}
}

const starts = page => page.evaluate(()=>window.commands.filter(c=>c.name==='start'))

test('a past failure is a local option only for the same job and a download offer', () => {
  const {data,failed} = alternatives()
  data.choices.level = 'quick'
  assert.equal(localReview(data),failed)
  for (const change of [
    a=>a.choices.level='tools', a=>a.choices.selected='other', a=>a.choices.layers=0,
    a=>a.setup.modelBytes=0, a=>a.machine.busy=true, a=>a.setup.blocked='disk',
    a=>a.history=[], a=>a.history[0].checks=[], a=>a.reviewable={}, a=>a.localReviewId='toString',
    a=>a.setup.checkRunId='a', a=>a.history[0].verdict.reason='passed',
  ]) {
    const copy = structuredClone(data)
    change(copy)
    assert.equal(localReview(copy),undefined,String(change))
  }
})

test('files with the same title name the local precision on the review link',async t=>{
  const {data,failed} = alternatives()
  Object.assign(data.setup.model,{title:failed.title,quant:'Q8_0'})
  const {page,action,capture,close} = await open(browser,{data})
  t.after(close)
  await page.setViewportSize({width:320,height:640})
  assert.match(await page.locator('.kicker').innerText(),/Q8_0/)
  assert.match(await page.locator('.reason').innerText(),/Your saved copy \(Q4_K_M\) missed 2 checks/)
  const link = action('local-review')
  assert.equal(await link.innerText(),'Review Qwen3.5 9B · Q4_K_M on disk')
  assert.ok(await link.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight && document.documentElement.scrollWidth<=innerWidth))
  await capture('local-precision-fixture')
})

test('a processor alternative names the missed trial before estimating the next file',async t=>{
  const {data} = alternatives()
  data.machine.gpus = []
  Object.assign(data.setup,{layers:0,backend:'cpu',gpu:null,gpuNeeded:0})
  const {page,close} = await open(browser,{data})
  t.after(close)
  assert.match(await page.locator('.reason').innerText(),
    /^Qwen3.5 9B missed 2 checks\. Another model should run on your processor using about [\d.]+\sGiB of system memory\.$/)
  assert.match(await page.locator('.kicker').innerText(),/Next to test for chat/i)
})

test('a new download shows the installed alternative, its misses and a single step to review it',async t=>{
  const {page,action,capture,installed,failed} = await review(t)
  const local = page.locator('main [data-action=record]')
  assert.match(await local.innerText(),/Qwen3.5 9B · Q4_K_M[\s\S]*Already downloaded · Deep chat test/)
  assert.match(await page.locator('.reason').innerText(),/^Qwen3.5 9B missed 2 checks\. Another model should fit on your/)
  assert.match(await page.locator('.kicker').innerText(),/Q4_K_M/)
  assert.equal(await action('local-review').innerText(),'Review Qwen3.5 9B on disk')
  assert.match(await local.innerText(),/1 passed, 2 failed, 3 skipped.*Follow instructions.*Extract JSON/)
  assert.equal(await page.locator('.primary').innerText(),'Download & test')
  await capture('local-review-fixture')
  await page.setViewportSize({width:320,height:640})
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  const reviewBox = await action('local-review').boundingBox()
  const gpu = await page.locator('.instrument').boundingBox()
  assert.ok(reviewBox.y+reviewBox.height <= Math.min(gpu.y,640))
  assert.match(await local.innerText(),/Already downloaded\nDeep chat test\n14 Dec 2026/)
  await capture('local-review-small-fixture')
  await local.click()
  await page.getByText('Deep answer checks').waitFor()
  await page.keyboard.press('Escape')
  assert.deepEqual(await starts(page),[])
  await page.evaluate(saved=>{window.data.setup=saved},installed)
  await action('local-review').press('Enter')
  await page.locator('.decision .kicker').filter({hasText:'Missed 2 checks'}).waitFor()
  assert.equal(await page.locator('.decision .primary').innerText(),'Check alternatives')
  assert.equal(await action('reset').count(),1)
  await capture('local-review-recovery-320-fixture')
  assert.match(await page.locator('.reason').innerText(),/1 passed, 2 failed, 3 skipped.*Follow instructions.*Extract JSON/)
  assert.equal(await page.locator('h1').innerText(),failed.title)
  const {choices} = await page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args)
  assert.equal(choices.selected,installed.model.id)
  assert.equal(choices.level,'deep')
  assert.equal(choices.layers,null)
  assert.equal(await action('local-review').count(),0)
  assert.equal(await action('test').innerText(),'Test again')
  assert.equal(await action('chat').innerText(),'Try it in chat')
  assert.equal((await page.locator('main').innerText()).split('Follow instructions').length,2)
  assert.match(await page.locator('main [data-action=record]').innerText(),/Deep chat test\s+14 Dec 2026 · 23:57\s+Cooked\s+35 tokens\/s/)
  assert.deepEqual(await starts(page),[])
  await page.setViewportSize({width:1220,height:820})
  await capture('local-review-ready-fixture')
  await action('chat').click()
  await page.locator('textarea').waitFor()
  const commands = await starts(page)
  assert.equal(commands.length,1)
  assert.equal(commands[0].args.offer.job,'chat')
  assert.equal(commands[0].args.offer.choices.selected,installed.model.id)
})

test('a stopped download can return to the installed file without starting anything',async t=>{
  const {page,action,capture,installed}=await review(t)
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(saved=>{
    window.stage={stage:'failed',retryDownload:true,error:'Connection lost.'}
    window.data.setup=saved
  },installed)
  await action('local-review').waitFor()
  await capture('interrupted-local-fixture')
  const reading = await holdNextReply(page,'home')
  await action('local-review').click()
  await reading.wait()
  await page.getByText('Checking the saved copy…').waitFor()
  assert.equal(await action('test').count(),0)
  assert.equal(await action('local-review').count(),0)
  await capture('interrupted-review-pending-fixture')
  await reading.release()
  await action('chat').waitFor()
  assert.equal(await page.locator('h1').innerText(),installed.model.title)
  assert.equal((await starts(page)).length,1)
})

test('an interrupted download without a saved failure opens All files, even for a specific job',async t=>{
  const {data}=alternatives()
  data.localReviewId=null
  data.choices.level='math'
  const index=indexFixture()
  const {page,action,close}=await open(browser,{data,index})
  t.after(close)
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(()=>{window.stage={stage:'failed',retryDownload:true,error:'Connection lost.'}})
  await action('files').click()
  await page.locator('.catalog-row').first().waitFor()
  assert.equal(await page.locator('.catalog-row').count(),index.rows.length)
  assert.equal((await starts(page)).length,1)
  assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>c.name==='browse').map(c=>c.args.refreshId)),[null])
})

test('an installed copy disappearing cannot turn review into a transfer',async t=>{
  const {page,installed,action,capture} = await review(t)
  await page.evaluate(saved=>{window.data.setup=saved},{...installed,installed:false,modelBytes:1024})
  await action('local-review').click()
  await page.getByText('This setup changed').waitFor()
  assert.equal(await action('test').count(),0)
  assert.equal(await action('chat').count(),0)
  assert.deepEqual(await starts(page),[])
  await capture('local-review-changed-fixture')
})

test('a delayed local review keeps the no-transfer rule across a memory change',async t=>{
  const {page,installed,action} = await review(t)
  await page.evaluate(saved=>{window.data.setup=saved},installed)
  const gate = await holdNextReply(page,'home')
  await action('local-review').click()
  await gate.wait()
  assert.ok(await action('local-review').isDisabled())
  await action('local-review').dispatchEvent('click')
  await page.evaluate(()=>{window.data.setup.runtimeBytes=1024})
  await action('reserve').click()
  await page.getByText('This setup changed').waitFor()
  await gate.release()
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='home').length),3)
  assert.equal(await action('test').count(),0)
  assert.deepEqual(await starts(page),[])
})

test('a familiar name and precision cannot substitute for an exact file on local review',async t=>{
  const {page,installed,action} = await review(t)
  installed.model.files[0].sha256='4'.repeat(64)
  await page.evaluate(saved=>{window.data.setup=saved},installed)
  await action('local-review').click()
  await page.getByText('File changed',{exact:true}).waitFor()
  assert.deepEqual(await starts(page),[])
})

test('a first visit distinguishes two catalog files with the same model name',async t=>{
  const data = fixture()
  data.setup.last = null
  data.history = []
  data.projection = {...data.projection,files:[data.setup.model,{...data.setup.model,quant:'Q8_0',id:'q8'}]}
  const {page,capture,close} = await open(browser,{data})
  t.after(close)
  assert.ok((await page.locator('.decision .kicker').innerText()).includes(data.setup.model.quant))
  await capture('first-precision-fixture')
})
