import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { indexFixture } from './catalog-fixture.mjs'
import { checked, fixture, open } from './browser.mjs'

async function trial(t, alter = () => {}) {
  const data = fixture()
  const index = indexFixture()
  data.history = []
  Object.assign(data.setup,{installed:false,last:null,modelBytes:data.setup.model.files[0].bytes})
  const selected = index.rows.find(r=>r.setup.model.id==='q25-05').setup
  Object.assign(selected,{backend:'cpu',layers:0,gpu:null,gpuNeeded:0,reserveGpu:0,
    runtimeId:'b13171-linux-cpu',runtimeBytes:23_947_989})
  alter(selected)
  const {page,close} = await open(browser,{data,index,smoke:'smallTrial'})
  t.after(close)
  const calls = name => page.evaluate(n=>window.commands.filter(c=>c.name===n).map(c=>c.args),name)
  return {page,calls,model:selected.model}
}

async function complete({page,model}, grade, stage = {}) {
  const run = {...checked(grade),title:model.title,quant:model.quant,identity:model.files[0].sha256,
    backend:'cpu',gpu:'',layers:0,reportedLayers:0}
  await page.locator('[data-action="cancel"]').waitFor()
  await page.evaluate(st=>{ window.stage = st },{stage:'complete',run,...stage})
  const marker = await page.waitForFunction(()=>window.commands.find(c=>c.name==='rendered' && c.args.completed)?.args)
  return marker.jsonValue()
}

test('installed CPU trial starts at Auto and checks the visible Quick decision against the same run',async t=>{
  for (const grade of ['cooking','simmering','cooked']) {
    const visit = await trial(t)
    const {calls,model} = visit
    assert.deepEqual((await calls('home')).map(h=>[h.choices.selected,h.choices.layers]),[[null,null],['q25-05',null]])
    assert.deepEqual((await calls('browse')).map(b=>b.refreshId),[null])
    const [start] = await calls('start')
    assert.equal(start?.offer.identity,model.files[0].sha256)
    assert.equal(start.offer.modelBytes,397_808_192)
    assert.equal(start.offer.choices.layers,0)
    assert.equal(start.offer.choices.level,'quick')
    assert.deepEqual(await complete(visit,grade),{ready:true,completed:true,reason:'result',display:undefined,runId:'test-quick'})
    assert.equal((await calls('start')).length,1)
  }
})

test('a different quote or file cannot redirect the installed CPU trial',async t=>{
  for (const change of [{modelBytes:397_808_193},{gpu:'Device'},{backend:'metal'},{installed:true},{quant:'Q8_0'}]) {
    const {calls} = await trial(t,s=>Object.assign(change.quant ? s.model : s,change))
    assert.deepEqual(await calls('start'),[])
    assert.equal((await calls('rendered')).at(-1).ready,false)
  }
})

test('a usable chat action alone cannot certify a verdict, speed or missed answer',async t=>{
  for (const selector of ['.result h1','.result .pace','.checks details:nth-child(2) p','.checks-label']) {
    const visit = await trial(t)
    await visit.page.addStyleTag({content:selector+' { opacity:0 !important }'})
    const done = await complete(visit,'cooked')
    assert.equal(done.reason,'result')
    assert.equal(done.ready,false,selector)
  }
})

test('the installer rejects stale or interrupted worker replies',async t=>{
  for (const reply of [{sessionId:'other'},{stage:'cancelled'},{stage:'idle'},{stage:'failed'}]) {
    const visit = await trial(t)
    await visit.page.waitForFunction(()=>window.commands.some(c=>c.name==='status'))
    const done = await complete(visit,'cooking',reply)
    assert.equal(done.ready,false)
    assert.equal(done.reason,'test')
    assert.equal((await visit.calls('start')).length,1)
  }
})
