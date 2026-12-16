import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { fixture, gestureHits, holdNextReply, open } from './browser.mjs'
import { indexFixture } from './catalog-fixture.mjs'

const gib = 1024 ** 3
const launches = page => page.evaluate(()=>window.commands.filter(c=>c.name==='start'))
const latest = page => page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args.choices)

async function capacity(t, layers = null, change = ()=>{}) {
  const index = indexFixture()
  const data = fixture()
  Object.assign(data.machine,{appsKnown:true,ramTotal:24*gib,ramAvailable:18*gib})
  const views = await open(browser,{index,data})
  const {page,action,close} = views
  t.after(close)
  const h = data
  const original = index.rows.find(row=>row.setup.model.id==='q4-35').setup
  const next = index.rows.find(row=>row.setup.model.id==='q35-4').setup
  Object.assign(h.choices,{selected:original.model.id,level:'tools',reserve:true,layers})
  h.setup = original
  const {id,title,quant,files} = next.model
  h.smaller = {id,title,quant,identity:files.map(f=>f.sha256).join('.')}
  if (layers === 0) {
    for (const s of [h.setup,next]) {
      Object.assign(s,{layers:0,gpu:null,backend:'cpu',gpuNeeded:0,ramNeeded:s.modelBytes+gib})
    }
    await page.evaluate(next=>{window.index.rows.find(r=>r.setup.model.id===next.model.id).setup=next},next)
  }
  change(h,index)
  const gate = await holdNextReply(page,'home')
  await action('reserve').press('Space')
  await gate.wait()
  await gate.release(h)
  await page.locator('main:not([aria-busy]) .decision').waitFor()
  await page.evaluate(()=>window.scrollTo(0,0))
  return {...views,h,next}
}

for (const layers of [null,0,12]) {
  test('A smaller file gets its own quote from placement '+layers,async t=>{
    const {page,action,capture,h,next} = await capacity(t,layers)
    const offer = page.locator('.decision')
    assert.equal(await offer.locator('h1').innerText(),h.setup.model.title)
    assert.match(await offer.locator('.kicker').textContent(),/Exceeds system memory/)
    assert.match(await offer.locator('#offer-reason').innerText(),/^This setup needs about /)
    assert.equal(await action('smaller').innerText(),'Check '+next.model.title)
    assert.match(await offer.locator('#offer-reason').innerText(),/Windows reports 24\.0\sGiB in total\.\s+Qwen3\.5 4B \(Q4_K_M\) should fit/)
    assert.equal(await action('test').count(),0)
    if (layers == null) await capture('smaller-file-fixture')
    if (layers === 0) {
      await page.setViewportSize({width:320,height:680})
      await capture('smaller-processor-320')
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    }
    const gate = await holdNextReply(page,'home')
    await action('smaller').press('Enter')
    await gate.wait()
    assert.equal(await action('smaller').isDisabled(),true)
    assert.deepEqual(await latest(page),{...h.choices,selected:next.model.id,repairEngine:false,layers:layers===0 ? 0 : null})
    await gate.release()
    await action('test').waitFor()
    assert.equal(await offer.locator('h1').innerText(),next.model.title)
    assert.match(await action('test').innerText(),/Download/)
    assert.equal(await page.locator('#task').inputValue(),'tools')
    assert.equal(await action('reserve').isChecked(),true)
    assert.deepEqual(await launches(page),[])
    if (layers===0) await capture('smaller-price-320')
  })
}

test('a one-byte shortage across the whole shared pool is visible even when GiB values round to the same number',async t=>{
  const {page,action,capture} = await capacity(t,0,(h,index)=>{
    Object.assign(h.machine,{unified:true,platform:'macos',cpu:'Apple M2',ramTotal:8*gib,ramAvailable:6*gib,gpus:[]})
    const original = index.rows.find(row=>row.setup.model.id==='q35-4-q8_0').setup
    h.choices.selected=original.model.id
    h.setup={...original,backend:'cpu',gpu:null,layers:0,gpuNeeded:0,blocked:'memory',
      ramNeeded:h.machine.ramTotal-original.reserveRam+1}
  })
  await page.setViewportSize({width:320,height:680})
  assert.match(await page.locator('.decision .kicker').textContent(),/Exceeds shared memory/)
  assert.match(await page.locator('#offer-reason').innerText(),/exceeds the 8\.0\sGiB total by 1 byte\./)
  assert.equal(await action('smaller').innerText(),'Check Q4_K_M')
  assert.equal(await action('test').count(),0)
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await capture('smaller-shared-byte-320-fixture')
})

for (const gesture of ['double click','two separate clicks']) {
  test('A smaller suggestion never authorizes a download · '+gesture,async t=>{
    const {page,action} = await capacity(t,0)
    await page.setViewportSize({width:320,height:680})
    const at = {position:{x:32,y:36}}
    assert.deepEqual(await gestureHits(action('smaller'),gesture,at),[
      ['smaller',1],['test',gesture==='double click'?2:1],
    ])
    assert.deepEqual(await launches(page),[])
    await action('test').press('Enter')
    assert.equal((await launches(page)).length,1)
  })
}

test('A new file in place of the suggestion needs another decision',async t=>{
  const {page,action,next} = await capacity(t)
  const gate = await holdNextReply(page,'home')
  await action('smaller').press('Enter')
  await gate.wait()
  next.model.files[0].sha256 = 'f'.repeat(64)
  await gate.release({...fixture(),setup:next})
  await page.getByText('File changed',{exact:true}).waitFor()
  assert.equal(await action('test').count(),0)
  assert.deepEqual(await launches(page),[])
})

for (const [why,change] of [
  ['temporary load',h=>{h.machine.ramTotal=64*gib}],
  ['missing reading',h=>{h.machine.ramAvailable=null}],
  ['busy',h=>{h.machine.busy=true}],
  ['unconfirmed file',h=>{h.smaller.identity=''}],
  ['same file',h=>{h.smaller.identity=h.setup.model.files.map(f=>f.sha256).join('.')}],
  ['engine repair',h=>{h.choices.repairEngine=true}],
  ['no selection',h=>{h.choices.selected=null}],
]) {
  test('No smaller choice for '+why,async t=>{
    const {action} = await capacity(t,null,change)
    assert.equal(await action('smaller').count(),0)
    assert.equal(await action('refresh').isVisible(),true)
  })
}
