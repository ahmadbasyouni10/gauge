import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { holdNextReply, open } from './browser.mjs'
import { indexFixture } from './catalog-fixture.mjs'
import { memoryRequest, results } from '../dist/publisher-view.js'

// Four file sets and original settings from the 16 Dec 2026 metadata check.
// The memory readings, clock, changed revisions and failures are fixtures.
const sample = JSON.parse(readFileSync(new URL('publisher-memory.json',import.meta.url)))
// The Linux CLI returned these public listings at 07:15 UTC on 16 December.
// Keep two of the ten complete sets for the split-file layout checks.
const evidence = JSON.parse(readFileSync(new URL('publisher-evidence.json',import.meta.url)))
const {repo,revision,source} = sample.data.value
const query = {kind:'files',repo}
const gib = 1024**3

async function visit(t,{width=1220,free=2*gib,fail=false,saved=false,report=sample,disk,at,beforeReview=false}={}) {
  const index = indexFixture()
  if (beforeReview) {
    const {repo,source} = report.data.value
    index.rows = index.rows.filter(r=>r.setup.model.repo!==repo)
    index.families.families = index.families.families.filter(f=>f.source!==source)
  }
  const {machine} = index
  machine.ramAvailable = free==null ? null : free+index.rows[0].setup.reserveRam
  machine.at = at ?? report.checkedAt-5000
  if (disk!=null) machine.diskAvailable=disk
  const app = await open(browser,{index})
  t.after(app.close)
  const {page,action} = app
  if (width<1220) await page.setViewportSize({width,height:700})
  await page.evaluate(({sample,saved,fail})=>{
    const bridge = window.__TAURI__.core
    const original = bridge.invoke
    let count = 0
    window.calls = []
    bridge.invoke = async (name,args) => {
      if (!['discover','reserve_refresh','cancel_refresh','open_source'].includes(name)) return original(name,args)
      window.calls.push({name,args})
      if (name==='open_source') throw 'Browser unavailable.'
      if (name==='reserve_refresh') return String(++count)
      if (name==='cancel_refresh') return
      if (args.query.kind!=='files') return null
      if (saved && !args.refreshId) return sample
      if (!args.refreshId) return null
      if (saved) throw 'Couldn’t reach Hugging Face.'
      if (args.memory && fail) throw 'The settings couldn’t be confirmed.'
      return args.memory ? sample : {...sample,memory:undefined,settingsLink:undefined}
    }
  },{sample:report,saved,fail})
  await action('explore').click()
  await page.locator('[data-index=find]').click()
  const dialog = page.getByRole('dialog')
  const input = dialog.getByRole('searchbox')
  await input.fill(report.data.value.repo)
  await input.press('Enter')
  await dialog.locator(report.data.value.files.length ? '.publisher-item' : '.publisher-results [data-index=source]').first().waitFor()
  const estimate = dialog.locator('[data-publish=estimate]')
  const reads = ()=>page.evaluate(()=>window.calls.filter(c=>c.name==='discover' && c.args.refreshId).map(c=>c.args))
  const check = dialog.locator('.memory-heading')
  return {...app,dialog,estimate,check,reads}
}

test('Only the original settings get a second request and a separate timestamp',async t=>{
  const {page,dialog,estimate,check,reads,capture}=await visit(t)
  assert.deepEqual(await reads(),[{query,refreshId:'1'}])
  assert.match(await dialog.innerText(),/Gauge can’t test these files yet\./)
  assert.match(await dialog.innerText(),/Qwen\/Qwen2.5-1.5B-Instruct.*128 KiB/)
  await capture('publisher-memory-consent')
  const top = await dialog.locator('.publisher-item').first().boundingBox()
  const gate = await holdNextReply(page,'discover')
  await estimate.press('Enter')
  await gate.wait()
  assert.deepEqual((await reads()).at(-1),{query,refreshId:'2',memory:{source,revision,checkedAt:sample.checkedAt}})
  assert.equal(await estimate.isVisible(),false)
  assert.equal((await dialog.locator('.publisher-item').first().boundingBox()).y,top.y)
  assert.equal(await page.locator('.publisher-item > summary').first().evaluate(el=>el.inert),true)
  await capture('publisher-memory-check')
  await gate.release()
  await check.waitFor()
  assert.equal(await check.innerText(),'2 of 4 may fit in memory')
  assert.equal(await check.evaluate(el=>el===document.activeElement),true)
  await capture('publisher-memory-result')
  assert.match(await dialog.locator('.publisher-scope').innerText(),/Latest publisher files/)
  const q4 = dialog.locator('.publisher-item').filter({hasText:'Q4_K_M'})
  assert.match(await q4.innerText(),/1\.5\sGiB RAM · Within budget/)
  assert.match(await dialog.innerText(),/3\.5\sGiB RAM · Over budget/)
  await dialog.getByText('How this was estimated').press('Enter')
  await page.waitForFunction(()=>document.querySelector('[data-publish=estimate]').getBoundingClientRect().bottom<=innerHeight)
  assert.ok((await dialog.locator('.memory-method summary').boundingBox()).y>=72)
  assert.match(await dialog.innerText(),/28,672 bytes/)
  assert.match(await dialog.innerText(),/112 MiB/)
  assert.equal(await dialog.locator('[data-publish=choose]').count(),0)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

test('Reopening an offline estimate with no sensor cannot claim a fit',async t=>{
  const {page,check,reads,capture,dialog}=await visit(t,{width:320,free:null,saved:true})
  await check.waitFor()
  assert.equal(await check.innerText(),'Estimated memory use')
  assert.equal(await dialog.getByText('File size',{exact:true}).count(),4)
  assert.match(await dialog.innerText(),/Couldn’t reach Hugging Face.+last successful check/)
  assert.doesNotMatch(await dialog.innerText(),/Within budget|Over budget|may fit|Latest publisher/)
  assert.deepEqual(await reads(),[{query,refreshId:'1'}])
  await capture('publisher-memory-offline-320')
  await dialog.getByText('How this was estimated').press('Enter')
  await page.waitForFunction(()=>document.querySelector('.memory-method summary').getBoundingClientRect().top<100)
  const top = await dialog.locator('.memory-method summary').boundingBox()
  const head = await dialog.locator('.sheet-head').boundingBox()
  assert.equal(Math.round(top.y-head.y-head.height),16)
  assert(await dialog.locator('.memory-method').evaluate(el=>
    el.previousElementSibling.getBoundingClientRect().bottom<=el.closest('dialog').querySelector('.sheet-head').getBoundingClientRect().bottom))
  const labels = await dialog.locator('.memory-method dt').allInnerTexts()
  assert(labels.indexOf('Original revision')>labels.indexOf('Conversation cache'))
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
  assert.equal(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth),false)
  await capture('publisher-memory-details-320')
})

test('A tied model links the table count to the exact original settings, only after a successful check',async t=>{
  const report = evidence.tied
  const {dialog,page,check,estimate,capture}=await visit(t,{report,beforeReview:true})
  const opened=()=>page.evaluate(()=>window.calls.filter(c=>c.name==='open_source').map(c=>c.args.url))
  const link = dialog.getByRole('button',{name:/Original settings on Hugging Face/})
  assert.equal(await link.count(),0)
  assert.match(await dialog.innerText(),/Gauge can’t test this file yet\./)
  await estimate.press('Enter')
  await check.waitFor()
  assert.equal(await check.innerText(),'This file may fit in memory')
  assert.match(await dialog.innerText(),/Gauge can’t test this file yet\./)
  assert.match(await dialog.innerText(),/1\.5\sGiB RAM · Within budget/)
  assert.equal(await dialog.locator('[data-publish=choose]').count(),0)
  const method=dialog.locator('.memory-method')
  await method.locator('summary').press('Enter')
  assert.deepEqual((await method.locator('dt').allInnerTexts()).slice(0,3),
    ['Original parameters','GGUF parameters','Shared table'])
  assert.deepEqual((await method.locator('dd').allInnerTexts()).slice(0,3),
    ['751,632,384','596,049,920','155,582,464'])
  assert.match(await method.innerText(),/114,688 bytes/)
  assert.deepEqual(await opened(),[])
  await method.getByText('Shared table',{exact:true}).scrollIntoViewIfNeeded()
  await capture('publisher-tied-settings')
  await link.press('Enter')
  const notices=dialog.locator('.source-error')
  assert.equal(await notices.count(),2)
  await method.getByText(/Browser unavailable/).waitFor()
  assert.equal(await notices.last().textContent(),'')
  await dialog.getByRole('button',{name:/Files at this revision/}).press('Enter')
  assert.deepEqual(await opened(),[report.settingsLink,report.link])
  assert.match(await notices.last().innerText(),/Browser unavailable/)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  await page.setViewportSize({width:320,height:640})
  await link.focus()
  assert.equal(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth),false)
})

test('A review makes the same saved listing selectable offline without inventing a test',async t=>{
  const id = 'q3-06-q8_0'
  const report = {...evidence.tied,choices:[{kind:'indexed',id}]}
  const {dialog,page,reads,estimate,capture} = await visit(t,{report,saved:true})
  await dialog.getByText(/Couldn’t reach Hugging Face/).waitFor()
  const item = dialog.locator('.publisher-item')
  assert.match(await item.innerText(),/Reviewed · Check fit/)
  assert.doesNotMatch(await item.innerText(),/On disk|Within budget|tokens\/s|passed/i)
  assert.equal(await estimate.count(),0)
  await item.locator('summary').first().press('Enter')
  await capture('publisher-review-arrived')
  await item.locator('[data-publish=choose]').press('Enter')
  const decision = page.locator('.decision')
  await decision.waitFor()
  assert.match(await decision.innerText(),/Qwen3 0\.6B/)
  assert.match(await decision.innerText(),/0\.60\sGiB download/)
  assert.deepEqual(await reads(),[{query:{kind:'files',repo:report.data.value.repo},refreshId:'1'}])
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args.choices.selected),id)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

test('An adapter tag explains the empty list without claiming that every file is an adapter',async t=>{
  const {dialog,capture}=await visit(t,{report:evidence.adapter,width:320})
  assert.equal(await dialog.locator('.publisher-results h3').first().innerText(),'An adapter needs a base model')
  assert.match(await dialog.innerText(),/tagged for adapters/)
  assert.doesNotMatch(await dialog.innerText(),/No complete file sets/)
  assert.equal(await dialog.locator('[data-publish=choose],[data-publish=estimate]').count(),0)
  await capture('publisher-adapter-320')
  const component=structuredClone(evidence.adapter)
  component.data.value.excluded='component'
  assert.match(results(component,indexFixture(),query),/add-ons/)
})

test('A large file and a custom license show the limits of an unfamiliar listing',async t=>{
  const {dialog,estimate,capture}=await visit(t,{report:evidence.parts})
  assert.equal(await dialog.locator('.publisher-results h3').first().innerText(),'Smallest copy exceeds system memory')
  assert.match(await dialog.innerText(),/61\.8\sGiB.*system memory.*in memory/s)
  assert.equal(await estimate.count(),0)
  await dialog.getByText('Publisher details').press('Enter')
  await dialog.getByText(/3 split sets with conflicting parts/).press('Enter')
  assert.match(await dialog.innerText(),/qwen-community-1\.0/)
  assert.match(await dialog.innerText(),/overlap across different sequences/)
  assert.equal(await dialog.locator('[data-publish=choose]').count(),0)
  await capture('publisher-conflicting-parts')
})

test('The smallest listed download is compared to disk in bytes, even if rounded sizes match',async t=>{
  const report=evidence.parts
  const bytes=report.data.value.files[0].files.reduce((n,f)=>n+f.bytes,0)
  const {dialog,capture}=await visit(t,{report,width:320,disk:bytes-1})
  assert.deepEqual(await dialog.locator('.publisher-results h3').allInnerTexts(),['Short by 1 byte on disk','2 versions · Listed only'])
  assert.match(await dialog.innerText(),/match only after rounding/)
  assert.equal(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth),false)
  await capture('publisher-limit-320')
  const index=indexFixture()
  const show=()=>results(report,index,query)
  for (const diskAvailable of [bytes,bytes+1,null]) {
    Object.assign(index.machine,{diskAvailable,unified:true})
    assert.doesNotMatch(show(),/short by/i)
    assert.match(show(),/of shared memory in total/)
  }
  Object.assign(index.machine,{diskAvailable:0,unavailable:true})
  assert.doesNotMatch(show(),/short by|memory in total|more disk space/i)
})

test('A disk shortage stays visible before and after a memory estimate',async t=>{
  const {dialog,estimate,check,reads,capture}=await visit(t,{width:320,disk:512*1024**2,free:2*gib})
  const panel=dialog.locator('.publisher-results')
  const shortage=panel.getByRole('heading',{name:'Short by 62 MiB on disk'})
  assert.equal(await shortage.isVisible(),true)
  assert.match(await panel.innerText(),/smallest listed copy needs 0\.56\sGiB.*0\.50\sGiB is available.*Free up space/)
  assert.ok(await estimate.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight))
  assert.deepEqual(await reads(),[{query,refreshId:'1'}])
  await estimate.press('Enter')
  await check.waitFor()
  assert.equal(await check.innerText(),'2 of 4 may fit in memory')
  assert.equal(await check.evaluate(el=>el===document.activeElement),true)
  assert.equal(await shortage.isVisible(),true)
  assert.match(await panel.innerText(),/Computer checked · 16 Dec 2026/)
  assert.equal(await panel.locator('.publisher-item[open],[data-publish=choose]').count(),0)
  await capture('publisher-memory-disk')
})

test('A saved estimate uses the current disk reading, even one byte short',async t=>{
  const smallest=Math.min(...sample.data.value.files.map(set=>set.files.reduce((n,f)=>n+f.bytes,0)))
  const at=Date.parse('2027-06-16T12:00:00Z')
  const {dialog,check,capture}=await visit(t,{width:320,disk:smallest-1,saved:true,at})
  await dialog.getByText(/Couldn’t reach Hugging Face/).waitFor()
  assert.equal(await check.innerText(),'2 of 4 may fit in memory')
  assert.match(await dialog.innerText(),/Short by 1 byte on disk.*match only after rounding/s)
  assert.match(await dialog.innerText(),/Computer checked · 16 Jun 2027.*Settings checked · 16 Dec 2026/s)
  assert.equal(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth),false)
  await capture('publisher-memory-disk-offline-320')
  const index=indexFixture()
  index.machine.ramAvailable=index.rows[0].setup.reserveRam+4*gib
  index.machine.diskAvailable=smallest-1
  assert.match(results(sample,index,query),/Short by 1 byte on disk.*4 files may fit in memory, one at a time/s)
  for (const diskAvailable of [smallest,smallest+1,null]) {
    index.machine.diskAvailable=diskAvailable
    assert.doesNotMatch(results(sample,index,query),/short by|free up space/i)
  }
  Object.assign(index.machine,{diskAvailable:0,unavailable:true})
  assert.doesNotMatch(results(sample,index,query),/short by|free up space|more disk space|may fit/i)
})

test('An unconfirmed estimate leaves the original files available',async t=>{
  const {dialog,estimate,check,capture}=await visit(t,{fail:true})
  await estimate.press('Enter')
  await dialog.getByText('The settings couldn’t be confirmed.').waitFor()
  assert.equal(await check.count(),0)
  assert.equal(await estimate.isEnabled(),true)
  assert.equal(await dialog.locator('.publisher-item').count(),4)
  await capture('publisher-memory-failure')
})

test('Back cancels both hops and a late success cannot replace the browser',async t=>{
  const {page,dialog,estimate,check} = await visit(t)
  const gate = await holdNextReply(page,'discover')
  await estimate.press('Enter')
  await gate.wait()
  await dialog.locator('[data-publish=back]').press('Enter')
  await gate.release()
  await dialog.getByRole('searchbox').waitFor()
  assert.equal(await check.count(),0)
  assert.deepEqual(await page.evaluate(()=>window.calls.filter(c=>c.name==='cancel_refresh')),[{name:'cancel_refresh',args:{id:'2'}}])
})

test('A recheck cannot silently move to another revision',async t=>{
  const {page,dialog,estimate,check}=await visit(t)
  const gate = await holdNextReply(page,'discover')
  await estimate.press('Enter')
  await gate.wait()
  const next = structuredClone(sample)
  next.data.value.revision = 'b'.repeat(40)
  await gate.release(next)
  await dialog.getByText(/file listing changed/).waitFor()
  assert.equal(await check.count(),0)
  assert.ok((await dialog.innerText()).includes(revision.slice(0,8)))
})

test('The budget uses exact bytes and caps a longer context at the published limit',()=>{
  const index = indexFixture()
  const q4 = 986048768 + 4096*28672 + 512*1024**2
  const show = ()=>results(sample,index,query)
  index.machine.ramAvailable = index.rows[0].setup.reserveRam + q4
  assert.match(show(),/2 of 4 may fit/)
  index.machine.ramAvailable--
  assert.match(show(),/1 of 4 may fit/)
  index.choices.context = 65536
  assert.match(show(),/32,768 tokens \(model limit\)/)
  assert.match(show(),/896 MiB/)
  assert.equal(memoryRequest({...query,kind:'revision',revision},sample),undefined)
  assert.equal(memoryRequest(query,{...sample,choices:[]}),undefined)
  assert.equal(memoryRequest(query,{...sample,choices:sample.choices.map(()=>({kind:'additional'}))}),undefined)
})
