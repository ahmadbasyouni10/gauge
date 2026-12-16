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
const {repo,revision,source} = sample.data.value
const query = {kind:'files',repo}
const gib = 1024**3

async function visit(t,{width=1220,free=2*gib,fail=false,saved=false}={}) {
  const index = indexFixture()
  const {machine} = index
  machine.ramAvailable = free==null ? null : free+index.rows[0].setup.reserveRam
  machine.at = sample.checkedAt-5000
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
      if (!['discover','reserve_refresh','cancel_refresh'].includes(name)) return original(name,args)
      window.calls.push({name,args})
      if (name==='reserve_refresh') return String(++count)
      if (name==='cancel_refresh') return
      if (args.query.kind!=='files') return null
      if (saved && !args.refreshId) return sample
      if (!args.refreshId) return null
      if (saved) throw 'Couldn’t reach Hugging Face.'
      if (args.memory && fail) throw 'The settings couldn’t be confirmed.'
      return args.memory ? sample : {...sample,memory:undefined}
    }
  },{sample,saved,fail})
  await action('explore').click()
  await page.locator('[data-index=find]').click()
  const dialog = page.getByRole('dialog')
  const input = dialog.getByRole('searchbox')
  await input.fill(repo)
  await input.press('Enter')
  await dialog.locator('.publisher-item').first().waitFor()
  const estimate = dialog.locator('[data-publish=estimate]')
  const reads = ()=>page.evaluate(()=>window.calls.filter(c=>c.name==='discover' && c.args.refreshId).map(c=>c.args))
  const check = dialog.locator('.memory-heading')
  return {...app,dialog,estimate,check,reads}
}

test('Only the original settings get a second request and a separate timestamp',async t=>{
  const {page,dialog,estimate,check,reads,capture}=await visit(t)
  assert.deepEqual(await reads(),[{query,refreshId:'1'}])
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
