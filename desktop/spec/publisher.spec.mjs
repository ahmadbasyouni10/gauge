import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {fixture,holdNextReply,open} from './browser.mjs'
import {browser} from './suite.mjs'
import {catalog,indexFixture,placement} from './catalog-fixture.mjs'
import {queryFor,results} from '../dist/publisher-view.js'

// A small selection of public file metadata recorded with gauge discover.
// Membership, an incomplete split response, transport errors and the computer are controlled.
const sample = JSON.parse(readFileSync(new URL('publisher-files.json',import.meta.url)))
const project = sample.files.data.value.repo
const tiny = sample.tiny.data.value.repo
const id = sample.tiny.choices[1].id

async function visit(t, options={}, index=indexFixture()) {
  if ('free' in options) index.machine.diskAvailable=options.free
  if(options.disk) for(const {setup} of index.rows) {
    setup.installed=setup.model.id===options.disk
    setup.modelBytes=setup.installed?0:setup.model.files.reduce((n,f)=>n+f.bytes,0)
  }
  if (options.added) {
    const row=structuredClone(index.rows.find(r=>r.setup.model.id==='q35-08'))
    const file=sample.tiny.data.value.files[1]
    Object.assign(row.setup.model,file,{id})
    row.publisherCheckedAt=sample.tiny.checkedAt
    row.setup.diskNeeded-=row.setup.modelBytes
    Object.assign(row.setup,placement(id),{installed:true,modelBytes:0})
    if(options.missed) {
      row.answer={...fixture().setup.last,identity:file.files[0].sha256,title:row.setup.model.title,quant:file.quant,
        checkLevel:'standard',checks:['Chat follow-up','Follow instructions','Extract JSON'].map((name,i)=>({name,passed:!i,detail:'Fixture'})),
        verdict:{grade:'cooked',reason:'failed',passed:1,expected:5}}
      row.ruledOut=true
      Object.assign(row.setup,{last:row.answer,checkRunId:row.answer.id,failedChecks:true})
    }
    index.rows.push(row)
  }
  const app = await open(browser,{index,data:{...fixture(),machine:index.machine}})
  t.after(app.close)
  const {page,action}=app
  await page.evaluate(({sample,options,estimate})=>{
    const bridge = window.__TAURI__.core
    const original = bridge.invoke
    let token = 0
    window.publisher=[]
    window.scenario=options
    bridge.invoke=async (name,args)=>{
      if(name==='home' && args.choices.selected===sample.tiny.choices[1].id && !options.changed){
        if(options.retired) throw 'Check this file on Hugging Face again. Its listing or reviewed revision changed.'
        const picked = window.index.rows.find(r=>r.setup.model.id==='q35-08').setup
        const setup = structuredClone({...picked,...estimate})
        setup.model={...setup.model,...sample.tiny.data.value.files[1],id:args.choices.selected}
        setup.modelBytes=setup.model.files[0].bytes
        setup.diskNeeded=picked.diskNeeded-picked.modelBytes+setup.modelBytes
        setup.runtimeBytes=0
        setup.resumableBytes=0
        return structuredClone({...window.data,choices:args.choices,setup,publisherCheckedAt:sample.tiny.checkedAt})
      }
      if (!['discover','reserve_refresh','cancel_refresh','open_source'].includes(name)) return original(name,args)
      window.publisher.push({name,args})
      if(name==='reserve_refresh'){
        if(window.scenario.holdReservation) return new Promise(r=>window.finishReserve=()=>r('delayed'))
        return String(++token)
      }
      if(name==='cancel_refresh'){
        if(window.abort) window.abort('Check cancelled.')
        return
      }
      if(name==='open_source')return
      const {query,refreshId}=args
      const kind=query.kind
      const result=structuredClone(kind==='files'||kind==='revision'?Object.values(sample).find(r=>r.data.kind==='files'&&r.data.value.repo.toLowerCase()===query.repo.toLowerCase())
        :kind==='release'?sample.release:sample.projects)
      if (kind==='release' && query.tool==='qwen-code') {
        result.cliWindow=12
        result.link='https://github.com/QwenLM/qwen-code/releases'
        result.checkedAt=1797398167959
        result.data.value={repo:'QwenLM/qwen-code',tag:'v0.30.3',published:'2026-12-15T19:20:46Z',number:483759281}
      }
      if (refreshId && (kind==='recent' || (kind==='trending' && options.fresh))) result.checkedAt=Date.now()
      if (kind==='recent') {
        result.data.value=result.data.value.slice(0,1)
        result.data.value[0].created='2025-12-21T10:15:00Z'
      }
      if (kind==='files' && options.split && query.repo===sample.split.data.value.repo) {
        const {model}=window.index.rows.find(r=>r.setup.model.id==='q4-35').setup
        Object.assign(result.data.value,{
          unmatchedSplits:2,unmatchedQuants:['IQ3_XXS','Q3_K'],
          files:[{quant:model.quant,files:model.files.map(f=>({...f,name:f.source.split('/').at(-1)}))}],
        })
        result.choices=[{kind:'indexed',id:model.id}]
      }
      if(options.midnight && kind==='release') {
        result.checkedAt=Date.parse('2026-12-16T03:30:00Z')
        result.data.value.published='2026-12-16T01:50:00Z'
      }
      if(options.midnight && kind!=='release') {
        result.checkedAt=Date.parse('2026-12-16T03:30:00Z')
        const repo=kind==='files'?result.data.value:result.data.value[0]
        repo.updated='2026-07-04T01:50:00Z'
      }
      if(options.headChanged && kind==='files'){
        result.data.value.revision='c'.repeat(40)
        result.choices=result.choices.map(c=>c.kind==='additional'?{kind:'listed'}:c)
      }
      if(options.changedSource && kind==='files') result.data.value.files[0].files[0].source='new-name.gguf'
      if(!refreshId){
        if (options.old && result) result.checkedAt=sample.files.checkedAt
        if(options.slowRead || kind===options.delayedKind) return new Promise(r=>window.finishRead=()=>r(result))
        return options.saved?result:null
      }
      if(window.scenario.delay) return new Promise((resolve,reject)=>{
        window.abort=reject
        window.finish=(reply=result)=>resolve(reply)
      })
      if(window.scenario.fail) throw window.scenario.fail
      if(window.scenario.empty && kind==='search') result.data.value=[]
      return result
    }
  },{sample,options,estimate:placement(id)})
  if (options.old) await page.clock.setFixedTime(new Date(sample.projects.checkedAt+3*86_400_000))
  if (options.light) await action('theme').click()
  if (options.task) await page.locator('#task').selectOption(options.task)
  await action('explore').click()
  const find=page.locator('[data-index=find]')
  await find.waitFor()
  const dialog = page.getByRole('dialog')
  const input = dialog.getByRole('searchbox')
  const calls=()=>page.evaluate(()=>window.publisher)
  const online=async()=> (await calls()).filter(r=>r.name==='discover'&&r.args.refreshId).map(r=>r.args.query)
  return {...app,dialog,find,input,calls,online}
}

test('a pasted repository is an exact lookup and unrelated URLs never become search text',()=>{
  assert.deepEqual(queryFor(''),{kind:'trending'})
  assert.deepEqual(queryFor('  Qwen3.5  '),{kind:'search',text:'Qwen3.5'})
  for(const value of [project,'https://huggingface.co/'+project+'/']) assert.deepEqual(queryFor(value),{kind:'files',repo:project})
  for(const value of ['a','x'.repeat(81),'https://example.com/a/b','a/../b','query?token=abc','hf_'+'a'.repeat(24),
    'user@example.org','C:\\models\\model.gguf','token=abcd','Bearer aaaa','%2Fuser']) {
    assert.equal(queryFor(value),null)
  }
})

test('a focused pass or failure never hides an outstanding chat miss on the same copy',()=>{
  const index=indexFixture()
  const row=index.rows.find(r=>r.setup.model.id==='q35-9')
  const render=()=>results(sample.files,index,{kind:'files',repo:project})
  row.answer={at:Date.UTC(2026,5,1,12),checkLevel:'quick',checks:[{name:'Follow instructions',passed:false}],
    verdict:{grade:'cooked',reason:'failed',expected:3,passed:0}}
  row.focused={at:Date.UTC(2026,6,1,12),checkLevel:'json',checks:[{name:'List open orders',passed:true}],
    verdict:{grade:'cooking',reason:'passed',expected:3,passed:3}}
  assert.match(render(),/Quick chat test.*Jun 2026.*Missed .*Follow instructions/)
  row.focused.checks[0].passed=false
  row.focused.verdict={grade:'cooked',reason:'failed',expected:3,passed:0}
  assert.match(render(),/JSON extraction test.*Jul 2026.*List open orders.*Quick chat test.*Jun 2026.*Missed .*Follow instructions/s)
})

test('listed copies only rule out disk space for a whole new copy and never inherit a verdict',()=>{
  const index=indexFixture()
  const other=structuredClone(sample.other)
  const listing=other.data.value
  const render=()=>results(other,index,{kind:'files',repo:listing.repo})
  const largest=listing.files.find(f=>f.quant==='Q8_0').files[0].bytes
  for(const free of [null,largest,largest+1,largest-1,0]) {
    index.machine.diskAvailable=free
    const html=render()
    assert.equal((html.match(/more disk space/g)??[]).length,free===0?3:free===largest-1?1:0)
    assert.equal((html.match(/data-index="from-publisher"/g)??[]).length,2)
    assert.doesNotMatch(html,/data-publish="choose"|tokens\/s|On disk|missed|RAM budget/)
  }
  for(const field of ['source','license','architecture']) {
    const saved=listing[field]
    listing[field]=null
    assert.doesNotMatch(render(),/from-publisher/)
    listing[field]=saved
  }
  const parts=listing.files.find(f=>f.quant==='Q8_0').files
  index.machine.diskAvailable=largest
  parts.push({...parts[0],bytes:1,source:'part2.gguf'})
  assert.match(render(),/more disk space/)
  for(const row of index.rows.filter(r=>r.setup.model.repo===project)) index.rows.push(structuredClone(row))
  assert.doesNotMatch(render(),/from-publisher/)
})

test('Other sizes compares the smallest new copy across review groups and keeps Home available',async t=>{
  const index=indexFixture()
  index.machine.diskAvailable=128*1024**2
  index.machine.at=Date.parse('2026-12-16T11:12:13Z')
  for(const {setup} of index.rows) if(!setup.blocked && setup.diskNeeded>index.machine.diskAvailable) setup.blocked='disk'
  const {page,dialog,online,capture}=await visit(t,{saved:true,headChanged:true},index)
  await page.locator('[data-index=model][data-id=q35-08]').press('Enter')
  assert.match(await dialog.innerText(),/443\.8 MiB short/)
  await dialog.locator('[data-index=sizes]').press('Enter')
  const rows=dialog.locator('.publisher-item > summary')
  await rows.first().waitFor()
  const check=async()=>{
    assert.match(await dialog.innerText(),/smallest new copy \(Q4_K_S\) needs 0\.47\sGiB.*356\.6\sMiB short.*128\sMiB free · 16 Dec 2026/s)
    assert.match(await rows.first().innerText(),/Q4_K_M.*379\.8\sMiB short/s)
    assert.equal(await rows.filter({hasText:'short'}).count(),4)
    assert.equal(await dialog.locator('.primary:visible').count(),0)
  }
  await check()
  assert.equal(await dialog.locator('[data-publish=choose]').count(),3)
  assert.deepEqual(await online(),[])
  await capture('publisher-smallest-copy')
  await dialog.locator('[data-publish=latest]').press('Enter')
  await dialog.getByText(/This revision differs/).waitFor()
  await check()
  assert.match(await rows.nth(1).innerText(),/Q4_K_S.*Listed only.*356\.6\sMiB short/s)
  assert.equal(await dialog.locator('[data-publish=choose]').count(),1)
  await dialog.locator('[data-publish=back]').press('Enter')
  await page.setViewportSize({width:320,height:640})
  await dialog.locator('.publisher-results h3').first().evaluate(el=>el.scrollIntoView({block:'start'}))
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('publisher-smallest-copy-320')
  await rows.first().press('Enter')
  const select=dialog.locator('.publisher-item[open] [data-publish=choose]')
  await select.focus()
  assert(await select.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().bottom<=innerHeight))
  await capture('publisher-smallest-review-320')
  await select.press('Enter')
  await page.locator('.decision').waitFor()
  assert.match(await page.locator('.decision').innerText(),/Qwen3\.5 0\.8B.*443\.8 MiB short/s)
  assert.deepEqual(await online(),[{kind:'files',repo:tiny}])
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

test('one oversized version leaves a matching copy on disk and the cheaper options alone',async t=>{
  const free=sample.files.data.value.files.find(f=>f.quant==='Q8_0').files[0].bytes-1
  const {page,dialog,input,find,capture}=await visit(t,{free,light:true})
  await page.setViewportSize({width:320,height:640})
  await find.press('Enter')
  await input.fill(project)
  await input.press('Enter')
  await dialog.locator('.publisher-files').waitFor()
  const rows=dialog.locator('.publisher-item > summary')
  assert.match(await dialog.innerText(),/new copy of Q8_0.*1 byte short.*match only after rounding/s)
  assert.match(await rows.first().innerText(),/Q4_K_M.*On disk/s)
  assert.equal(await rows.filter({hasText:'short'}).count(),1)
  assert.match(await rows.filter({hasText:'Q8_0'}).innerText(),/1 byte short/)
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await dialog.locator('.publisher-results h3').first().evaluate(el=>el.scrollIntoView({block:'start'}))
  await capture('publisher-mixed-copy-320')
})

test('a local version larger than the free space does not count toward the shortage',()=>{
  const index=indexFixture()
  index.machine.diskAvailable=128*1024**2
  const render=()=>results(sample.files,index,{kind:'files',repo:project})
  const html=render()
  assert.match(html,/3 versions would need more disk space for a new copy/)
  assert.doesNotMatch(html,/smallest new copy/)
  assert.doesNotMatch(html.split('On disk')[1].split('</summary>')[0],/ short/)
  const first=sample.files.data.value.files.find(f=>f.quant==='Q4_K_S')
  index.machine.diskAvailable=first.files[0].bytes
  assert.match(render(),/2 versions would need more disk space/)
  index.machine.at=NaN
  assert.doesNotMatch(render(),/new copy| free ·| short/)
})

test('a split compares one full set, without adding the engine or pricing a local or resumed copy',()=>{
  const index=indexFixture()
  const {setup}=index.rows.find(r=>r.setup.model.id==='q4-35')
  const {model}=setup
  const report=structuredClone(sample.split)
  report.data.value.files=[{files:model.files,quant:model.quant}]
  report.choices=[{kind:'indexed',id:model.id}]
  const render=()=>results(report,index,{kind:'files',repo:model.repo})
  const bytes=model.files.reduce((n,f)=>n+f.bytes,0)
  setup.runtimeBytes=1024**3
  setup.diskNeeded+=setup.runtimeBytes
  for(const diskAvailable of [null,bytes,bytes+1,-1,NaN]) {
    index.machine.diskAvailable=diskAvailable
    assert.doesNotMatch(render(),/new copy| free ·| short/)
  }
  index.machine.diskAvailable=bytes-1
  assert.match(render(),/A new copy needs .*1 byte short.*match only after rounding/)
  assert.match(render(),/2 files and SHA-256/)
  index.machine.unavailable=true
  assert.doesNotMatch(render(),/new copy| free ·| short/)
  Object.assign(index.machine,{unavailable:false,diskAvailable:0})
  assert.match(render(),/0\sMiB free ·/)
  setup.resumableBytes=model.files[0].bytes
  assert.match(render(),/May reuse data/)
  assert.doesNotMatch(render(),/new copy| free ·| short/)
  Object.assign(setup,{installed:true,modelBytes:0,resumableBytes:0,localCopyBytes:bytes})
  assert.match(render(),/On disk.*temporary copy/s)
  assert.doesNotMatch(render(),/new copy| free ·| short/)
  assert.match(render(),/Check fit on Home/)
})

async function checkSplitIdentifiers(summary,[first,second]) {
  await summary.press('Enter')
  const parts=summary.locator('..').locator(':scope > p')
  const size=f=>f.bytes.toLocaleString('en-US')+' bytes · SHA-256'
  assert.deepEqual(await parts.allInnerTexts(),[
    ['Part 1 on Hugging Face',first.source,size(first),first.sha256].join('\n'),
    ['Part 2 on Hugging Face',second.source,'Part 2 when loaded',second.name,size(second),second.sha256].join('\n'),
  ])
  const selected=await parts.locator('.hash').evaluateAll(names=>names.map(name=>{
    const selection=getSelection()
    selection.selectAllChildren(name)
    const text=selection.toString()
    selection.removeAllRanges()
    return text
  }))
  assert.deepEqual(selected,[first.source,first.sha256,second.source,second.name,second.sha256])
  assert(await summary.evaluate(el=>{
    const sheet=el.closest('dialog')
    return sheet.scrollWidth<=sheet.clientWidth
  }))
}

test('the real split file pairs its loader name with its publisher path in every disclosure',async t=>{
  const index=indexFixture()
  const setup=index.rows.find(r=>r.setup.model.id==='q4-35').setup
  const {model}=setup
  assert.equal(model.files[0].source,model.files[0].name)
  assert.equal(model.files[1].source,'ngram/Qwen4-35B-A3B-ngram-Q8_0.gguf')
  assert.equal(model.files[1].name,'Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS-00002-of-00002.gguf')
  const app=await open(browser,{index,data:{...fixture(),setup}})
  t.after(app.close)
  const {page,action}=app
  await page.setViewportSize({width:320,height:640})
  await action('setup').click()
  await checkSplitIdentifiers(page.getByText('File identifiers'),model.files)
  await page.keyboard.press('Escape')
  await action('explore').click()
  await page.locator('[data-index=model][data-id=q4-35]').click()
  await checkSplitIdentifiers(page.getByText('File names and SHA-256'),model.files)
})

test('a publisher release near UTC midnight uses the same clock as the local check',async t=>{
  const {page,dialog,capture}=await visit(t,{midnight:true})
  await page.locator('[data-index=section][data-id=harness]').click()
  await page.locator('[data-index=tool][data-id=opencode]').click()
  await dialog.locator('[data-index=release]').click()
  await dialog.getByRole('button',{name:'Check GitHub'}).click()
  await dialog.getByText('v2.5.1').waitFor()
  assert.match(await dialog.innerText(),/15 Dec 2026 · 22:30.*Published 15 Dec 2026 · 20:50/s)
  assert.match(await dialog.innerText(),/22:30\sGMT-5.*20:50\sGMT-5/s)
  await page.setViewportSize({width:320,height:640})
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('publisher-release-zone-320')
})

test('Hugging Face updates and check times each use the local offset on that date',async t=>{
  const {page,dialog,find,capture}=await visit(t,{midnight:true,saved:true})
  await page.clock.setFixedTime(new Date('2026-12-16T03:45:00Z'))
  await page.setViewportSize({width:320,height:700})
  await find.press('Enter')
  const item = dialog.locator('[data-publish=project]').first()
  await item.waitFor()
  assert.match(await dialog.locator('.publisher-date').innerText(),/15 Dec 2026 · 22:30\sGMT-5/)
  assert.match(await item.innerText(),/3 Jul\sGMT-4/)
  await capture('publisher-projects-zone-320')
  await item.press('Enter')
  await dialog.getByText('Publisher details').press('Enter')
  assert.match(await dialog.innerText(),/15 Dec 2026 · 22:30\sGMT-5.*3 Jul 2026 · 21:50\sGMT-4/s)
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('publisher-details-zone-320')
})

test('a reviewed file from another publisher stays separate, including a round trip by keyboard',async t=>{
  const {page,dialog,capture,input,find,online}=await visit(t,{free:2*1024**3})
  const repo=sample.other.data.value.repo
  await page.setViewportSize({width:320,height:640})
  await find.press('Enter')
  await input.fill(repo)
  await input.press('Enter')
  const item=dialog.locator('.publisher-item').filter({hasText:'Q8_0'})
  const review=item.locator('[data-index=from-publisher]')
  await item.locator('summary').first().press('Enter')
  assert.match(await item.innerText(),/6\.9\sGiB more disk space.*files differ/s)
  assert.equal(await dialog.locator('.publisher-item').filter({hasText:'Q6_K'}).locator('[data-index=from-publisher]').count(),0)
  await review.focus()
  await capture('publisher-other-320')
  await review.press('Enter')
  assert.match(await dialog.innerText(),/Qwen3.5 9B.*Q8_0.*GGUF from unsloth\/Qwen3.5-9B-GGUF/s)
  assert.equal(await dialog.locator('[data-index=choose]').getAttribute('data-id'),'q35-9-q8_0')
  await dialog.locator('[data-index=listing]').press('Enter')
  assert(await review.evaluate(el=>el===document.activeElement && el.closest('details').open))
  const publisher=dialog.locator('.sheet-head .publisher-owner')
  assert.equal(await publisher.innerText(),repo.split('/')[0])
  assert(await publisher.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().top>=0))
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('publisher-other-return-320')
  assert.deepEqual(await online(),[{kind:'files',repo}])
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
})

test('a long publisher name keeps the same header height and leaves Close available',async t=>{
  const {page,dialog,input,find,capture,online}=await visit(t,{delay:true,light:true})
  await page.setViewportSize({width:320,height:268})
  await find.press('Enter')
  const header=dialog.locator('.sheet-head')
  const before=await header.boundingBox()
  const publisher='example-research-group-for-mobile-inference-and-model-compression'
  const repo=publisher+'/Qwen3.5-9B-GGUF'
  const report=structuredClone(sample.other)
  report.data.value.repo=repo
  await input.fill(repo)
  await input.press('Enter')
  await page.waitForFunction(()=>window.finish)
  await page.evaluate(report=>window.finish(report),report)
  const row=dialog.locator('.publisher-item').filter({hasText:'Q4_K_M'})
  await row.locator('summary').first().press('Enter')
  const review=row.locator('[data-index=from-publisher]')
  await review.press('Enter')
  await dialog.locator('[data-index=listing]').press('Enter')
  assert.equal(await header.getByRole('heading',{name:'Hugging Face '+publisher,exact:true}).count(),1)
  assert.equal(await dialog.locator('.publisher-title').textContent(),repo)
  assert.deepEqual(await header.boundingBox(),before)
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  assert(await review.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().bottom<=innerHeight))
  await capture('publisher-long-return-320')
  const close=dialog.getByRole('button',{name:'Close'})
  assert(await close.evaluate(el=>el.getBoundingClientRect().right<=innerWidth))
  await close.press('Enter')
  await find.and(page.locator(':focus')).waitFor()
  assert.deepEqual(await online(),[{kind:'files',repo}])
})

for (const recent of [false,true]) {
  test(`refresh stays quiet after loading ${recent?'new':'trending'} projects, including after Back`,async t=>{
    const {page,dialog,input,find,capture,online}=await visit(t,{saved:true,light:recent})
    if (recent) await page.locator('[data-index=view][data-id=new]').press('Enter')
    const trigger=find.filter({visible:true})
    await trigger.press('Enter')
    const submit=dialog.locator('button[type=submit]')
    const first=dialog.locator('[data-publish=project]').first()
    await first.waitFor()
    assert.equal(await submit.getAttribute('class'),'secondary')
    await capture(recent?'publisher-new-quiet':'publisher-trending-quiet')
    await input.fill('Qwen')
    assert.equal(await submit.getAttribute('class'),'primary')
    await input.fill('')
    assert.equal(await submit.getAttribute('class'),'secondary')
    await first.press('Enter')
    await dialog.locator('.publisher-files').waitFor()
    await dialog.locator('[data-publish=back]').press('Enter')
    assert(await first.evaluate(el=>el===document.activeElement))
    assert.equal(await submit.getAttribute('class'),'secondary')
    await page.keyboard.press('Escape')
    await trigger.and(page.locator(':focus')).waitFor()
    assert.deepEqual(await online(),[{kind:'files',repo:project}])
  })
}

test('an untested task offers local files first and sends an unmatched name only on submit',async t=>{
  const {page,dialog,input,online,calls,capture}=await visit(t,{task:'math'})
  assert.equal(await page.locator('[data-index=view][data-id=all]').getAttribute('aria-pressed'),'true')
  assert(await page.locator('.catalog-row').count()>0)
  await page.evaluate(()=>localStorage.setItem('hubDaily','yes'))
  await page.getByRole('searchbox').fill('Unindexed model')
  await page.locator('[data-index=find-terms]').press('Enter')
  assert.equal(await input.inputValue(),'Unindexed model')
  assert(await input.evaluate(el=>el===document.activeElement))
  assert.deepEqual(await calls(),[])
  await capture('publisher-review-search')
  await input.press('Enter')
  await dialog.locator('.publisher-list').waitFor()
  assert.deepEqual(await online(),[{kind:'search',text:'Unindexed model'}])
})

test('group exact copies ahead of reviewed files before sorting other options by size',async t=>{
  const {dialog,input,find,capture}=await visit(t,{disk:'q35-9-q8_0'})
  await find.click()
  await input.fill(project.toLowerCase())
  await input.press('Enter')
  const rows=dialog.locator('.publisher-item > summary')
  await rows.first().waitFor()
  const text=await rows.allInnerTexts()
  assert.equal(await dialog.locator('.publisher-title').innerText(),project)
  assert.match(text[0],/Q8_0\s+On disk/)
  assert.match(text[1],/Q4_K_M\s+Reviewed · Check fit/)
  assert.match(text[2],/Q4_K_S\s+Check fit/)
  assert.match(text[3],/UD-Q4_K_XL\s+Listed only/)
  await capture('publisher-on-disk')
})

test('an index ID alone cannot transfer the on-disk label to a changed path',async t=>{
  const {dialog,input,find}=await visit(t,{disk:'q35-9',changedSource:true})
  await find.click()
  await input.fill(project)
  await input.press('Enter')
  const item=dialog.locator('.publisher-item').filter({hasText:'new-name.gguf'})
  await item.locator('summary').first().click()
  assert.match(await item.innerText(),/Listed only/)
  assert.equal(await item.locator('[data-publish=choose]').count(),0)
  assert.match(await dialog.innerText(),/4 versions · 2 to check/)
})

test('a verified personal precision is on disk in both lists without joining the reviewed index',async t=>{
  const {page,dialog,find,input,online}=await visit(t,{added:true,saved:true})
  const row=page.locator(`[data-index=model][data-id="${id}"]`)
  assert.match(await page.locator('.catalog-summary').innerText(),new RegExp(`^${catalog.models.length} indexed \\+ 1 added here`))
  assert.match(await row.innerText(),/Q4_K_S[\s\S]*On disk/)
  await row.click()
  assert.match(await dialog.innerText(),/Publisher checked/)
  assert.match(await dialog.innerText(),/Publisher checked\s+.*\d\d:\d\d\sGMT-5/)
  assert.doesNotMatch(await dialog.innerText(),/File index/)
  await page.keyboard.press('Escape')
  await find.click()
  await input.fill(tiny)
  await input.press('Enter')
  const first=dialog.locator('.publisher-item').first()
  await first.locator('summary').first().click()
  assert.match(await first.innerText(),/Q4_K_S\s+On disk/)
  assert.deepEqual(await online(),[{kind:'files',repo:tiny}])
  assert.equal(await first.locator('[data-publish=choose]').getAttribute('data-row'),'1')
})

test('a cleared search can recover its own saved trending feed when offline',async t=>{
  const {page,dialog,find,input,online,calls}=await visit(t,{saved:true,old:true})
  await find.click()
  await dialog.locator('.publisher-list').waitFor()
  const date=await dialog.locator('.publisher-date').innerText()
  await input.fill('Qwen')
  await input.press('Enter')
  await dialog.getByText('Results for “Qwen”').waitFor()
  assert.match(await dialog.locator('[data-outcome]').innerText(),/repositories/)
  await page.evaluate(()=>window.scenario.fail='Could not reach Hugging Face.')
  await input.fill('')
  await input.press('Enter')
  await dialog.getByText(/Could not reach/).waitFor()
  assert.equal(await dialog.locator('.publisher-date').innerText(),date)
  assert.match(await dialog.innerText(),/Trending on Hugging Face/)
  assert.doesNotMatch(await dialog.innerText(),/Results for/)
  assert.equal(await dialog.locator('[data-outcome]').textContent(),'')
  assert.deepEqual(await online(),[{kind:'search',text:'Qwen'},{kind:'trending'}])
  assert.deepEqual((await calls()).filter(c=>c.name==='discover'&&!c.args.refreshId).map(c=>c.args.query.kind),['trending','trending'])
})

test('the collapsed publisher row counts only actual misses, including an early stop',async t=>{
  const {page,dialog,find,input}=await visit(t,{added:true,missed:true,saved:true})
  await page.setViewportSize({width:320,height:640})
  await find.click()
  await input.fill(tiny)
  await input.press('Enter')
  const file=dialog.locator('.publisher-item').first()
  const label=file.locator('summary').first()
  assert.match(await label.innerText(),/On disk · 2 missed/)
  assert.equal(await dialog.locator('.publisher-item > summary').filter({hasText:'missed'}).count(),1)
  await label.press('Enter')
  assert.match(await file.innerText(),/Standard chat test.*Missed .*Follow instructions.*Extract JSON/s)
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
})

test('local typing stays private and a new precision needs a fresh quote before any transfer',async t=>{
  const {page,capture,dialog,find,input,online,calls}=await visit(t)
  await page.getByRole('searchbox').fill('private note')
  assert(await find.isHidden())
  await page.locator('[data-index=find-terms]').press('Enter')
  assert.equal(await input.inputValue(),'private note')
  assert.deepEqual(await calls(),[])
  await dialog.getByRole('button',{name:'Close'}).press('Enter')
  await dialog.waitFor({state:'hidden'})
  await page.locator('[data-index=clear]').press('Enter')
  await find.press('Enter')
  assert.equal(await input.inputValue(),'')
  await capture('publisher-first')
  await input.fill('Qwen3.5')
  assert.deepEqual(await online(),[])
  assert(!(JSON.stringify(await calls())).includes('private note'))
  await input.press('Enter')
  await dialog.locator('.publisher-list').waitFor()
  assert.deepEqual(await online(),[{kind:'search',text:'Qwen3.5'}])
  await capture('publisher-projects')
  const item=dialog.locator('[data-publish=project][data-row="1"]')
  await item.press('Enter')
  await dialog.locator('.publisher-files').waitFor()
  assert.deepEqual((await online()).at(-1),{kind:'files',repo:tiny})
  await capture('publisher-files')
  await dialog.locator('[data-publish=back]').press('Enter')
  assert(await item.evaluate(el=>el===document.activeElement))
  assert.equal(await input.inputValue(),'Qwen3.5')
  assert.equal((await online()).length,2)
  await item.click()
  const listed=dialog.locator('.publisher-item').filter({hasText:'UD-Q4_K_XL'})
  await listed.locator('summary').first().click()
  assert.equal(await listed.locator('[data-publish=choose]').count(),0)
  await capture('publisher-listed')
  const extra=dialog.locator('.publisher-item').filter({hasText:'Q4_K_S'})
  await extra.locator('summary').first().press('Enter')
  await extra.locator('summary').last().press('Enter')
  assert.match(await extra.innerText(),/508,104,960 bytes/)
  await capture('publisher-precision')
  await extra.locator('[data-publish=choose]').press('Enter')
  await page.locator('.decision').waitFor()
  const origin = page.locator('.decision .kicker span')
  assert.deepEqual(await origin.allInnerTexts(),['FROM HUGGING FACE','Q4_K_S'])
  assert.equal((await origin.first().boundingBox()).y,(await origin.last().boundingBox()).y)
  assert.match(await page.locator('.decision').innerText(),/0\.47\sGiB download/)
  await capture('publisher-offer')
  await page.locator('[data-action=setup]').click()
  await dialog.getByText('Publisher checked').waitFor()
  assert.equal(await dialog.getByText('File index dated').count(),0)
  assert.match(await dialog.innerText(),/Q4_K_S · 0\.47\sGiB/)
  assert.match(await dialog.innerText(),/Graphics memory\s*1\.3\sGiB/)
  assert.match(await dialog.innerText(),/Additional disk space\s*549\sMiB/)
  assert.doesNotMatch(await dialog.innerText(),/files in the reviewed index/)
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
  assert.equal(await page.getByRole('heading',{name:'Qwen3.5 0.8B'}).count(),1)
  assert.equal((await calls()).some(c=>c.name==='open_source'),false)
})

test('closed checks, cached copies, cancellation and failure keep different meanings',async t=>{
  const {capture,dialog,find,online,calls}=await visit(t,{saved:true,delay:true,old:true})
  await find.click()
  await dialog.locator('.publisher-list').waitFor()
  assert.deepEqual(await online(),[])
  await dialog.getByRole('button',{name:'Refresh trending'}).click()
  await dialog.page().waitForFunction(()=>window.finish)
  await capture('publisher-checking')
  await dialog.getByRole('button',{name:'Cancel'}).click()
  await dialog.getByText(/Check cancelled/).waitFor()
  await capture('publisher-cancelled')
  assert.equal((await calls()).find(c=>c.name==='cancel_refresh').args.id,'1')
  await dialog.page().evaluate(()=>Object.assign(window.scenario,{delay:false,fail:'Hugging Face limited requests. Try again in 2 minutes.'}))
  await dialog.getByRole('button',{name:'Refresh trending'}).click()
  await dialog.getByText(/limited requests/).waitFor()
  assert.match(await dialog.innerText(),/Last checked/)
  await capture('publisher-limited')
  await dialog.page().evaluate(()=>window.scenario.fail='Could not reach Hugging Face. Check your connection or proxy.')
  await dialog.locator('[data-publish=project]').first().click()
  await dialog.getByText(/Could not reach Hugging Face/).waitFor()
  assert.equal(await dialog.locator('.publisher-item').count(),4)
  await capture('publisher-offline')
})

for (const changed of [false,true]) {
  test(`a daily publisher check keeps the focused project under the pointer · ${changed?'reordered':'unchanged'}`,async t=>{
    const {page,dialog,find,input,online,capture}=await visit(t,{saved:true,old:true,fresh:true,delay:true})
    if (changed) await page.setViewportSize({width:320,height:760})
    await page.evaluate(()=>localStorage.setItem('hubDaily','yes'))
    await find.press('Enter')
    await page.waitForFunction(()=>!!window.finish)
    const first=dialog.locator('[data-publish=project]').first()
    const stamp=dialog.locator('.publisher-date')
    const old=await stamp.innerText()
    const show=dialog.getByRole('button',{name:'Show updated list'})
    const original=await first.elementHandle()
    const refresh=dialog.getByRole('button',{name:'Refresh trending'})
    const actionBox=await refresh.boundingBox()
    const switchButton=dialog.locator('[data-publish=switch]')
    const switchBox=await switchButton.boundingBox()
    await first.focus()
    const box=await first.boundingBox()
    const x=box.x+80,y=box.y+38
    const pointing=()=>original.evaluate((el,[x,y])=>
      el===document.activeElement && el.contains(document.elementFromPoint(x,y)),[x,y])
    await page.mouse.move(x,y)
    assert(await pointing())
    const size=changed?'320':'desktop'
    await capture('publisher-hold-'+size)
    await page.evaluate(({changed,projects})=>{
      window.scenario.delay=false
      if (changed) projects.data.value.reverse()
      window.finish({...projects,checkedAt:Date.now()})
    },{changed,projects:sample.projects})
    await dialog.locator('[data-publish=cancel]').waitFor({state:'hidden'})
    assert(await pointing())
    assert.deepEqual(await first.boundingBox(),box)
    assert.equal(await show.isVisible(),changed)
    assert.equal(await (changed?show:refresh).getAttribute('class'),changed?'primary':'secondary')
    assert.deepEqual(await (changed?show:refresh).boundingBox(),actionBox)
    assert.deepEqual(await switchButton.boundingBox(),switchBox)
    assert.match(await stamp.innerText(),changed?/Earlier check · 15 Dec 2026/:/Checked · 18 Dec 2026/)
    if (changed) {
      assert.equal(await stamp.innerText(),old.replace('Last checked','Earlier check'))
      assert.match(await dialog.locator('.publisher-status').innerText(),/Showing the previous Hugging Face list.*18 Dec 2026/s)
      assert.equal(await dialog.locator('[data-outcome]').textContent(),'Choose Show updated list to see the changes.')
    } else assert.equal(await dialog.locator('.publisher-status p').innerText(),'No changes to this Hugging Face list.')
    await capture('publisher-ready-'+size)
    await page.mouse.click(x,y)
    await dialog.locator('.publisher-files').waitFor()
    const expected=[{kind:'trending'},{kind:'files',repo:project}]
    assert.deepEqual(await online(),expected)
    await dialog.locator('[data-publish=back]').press('Enter')
    assert(await first.evaluate(el=>el===document.activeElement))
    if (changed) {
      await input.fill('private draft')
      assert(await show.isHidden())
      assert.match(await dialog.locator('.publisher-status').innerText(),/Clear the search/)
      await input.fill('')
      await show.press('Enter')
      assert(await show.isHidden())
      assert(await refresh.isVisible())
      assert.notEqual(await stamp.innerText(),old)
      assert.match(await dialog.locator('.publisher-status').innerText(),/Showing the latest Hugging Face list/)
      assert.match(await first.innerText(),/lmstudio-community/)
      assert(await dialog.locator('.publisher-results h3').evaluate(el=>el===document.activeElement))
      assert(await dialog.locator('.publisher-list time').evaluateAll(dates=>dates.length>1 && dates.every(el=>el.getClientRects().length===1)))
      assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
      await capture('publisher-updated-320')
      await page.keyboard.press('Enter')
      await page.keyboard.press('Tab')
      assert(await first.evaluate(el=>el===document.activeElement))
      assert.deepEqual(await online(),expected)
      await first.press('Enter')
      await dialog.locator('.publisher-files').waitFor()
      assert.deepEqual(await online(),[...expected,{kind:'files',repo:sample.other.data.value.repo}])
    }
  })
}

test('a changed creation date in New waits for Show updated list and a double click needs no second check',async t=>{
  const {page,dialog,find,online,capture}=await visit(t,{saved:true,old:true,delay:true,light:true})
  await page.setViewportSize({width:320,height:720})
  await page.evaluate(()=>localStorage.setItem('hubRecentDaily','yes'))
  await page.locator('[data-index=view][data-id=new]').press('Enter')
  await find.filter({visible:true}).press('Enter')
  await page.waitForFunction(()=>!!window.finish)
  const row=dialog.locator('[data-publish=project]')
  const refresh=dialog.getByRole('button',{name:'Refresh new listings'})
  assert(await refresh.isDisabled())
  await row.focus()
  const before=await row.boundingBox()
  await page.evaluate(projects=>{
    projects.data.value=[{...projects.data.value[0],created:'2025-12-23T10:15:00Z'}]
    window.finish({...projects,checkedAt:Date.now()})
  },sample.projects)
  const show=dialog.getByRole('button',{name:'Show updated list'})
  await show.waitFor()
  assert.deepEqual(await row.boundingBox(),before)
  assert.match(await row.innerText(),/21 Dec 2025/)
  assert(await row.evaluate(el=>el===document.activeElement))
  await capture('publisher-ready-new-320')
  await show.dblclick({delay:60})
  assert.match(await row.innerText(),/23 Dec 2025/)
  assert(await refresh.isEnabled())
  assert.deepEqual(await online(),[{kind:'recent'}])
})

test('an empty publisher list suggests shortening a name only after a search',()=>{
  const data=indexFixture()
  const empty=query=>results({...sample.projects,data:{kind:'projects',value:[]}},data,query)
  assert.match(empty({kind:'trending'}),/No public text models in this trending list\. Try a model name/)
  assert.match(empty({kind:'recent'}),/No public text models in these new listings\. Try a model name/)
  assert.match(empty({kind:'search',text:'Qwen'}),/Try a shorter name/)
})

test('showing an empty publisher update focuses the heading and keeps both the date and the result',async t=>{
  const {page,dialog,find,online,capture}=await visit(t,{saved:true,old:true,delay:true})
  await page.evaluate(()=>localStorage.setItem('hubDaily','yes'))
  await find.press('Enter')
  await page.waitForFunction(()=>!!window.finish)
  const heading=dialog.locator('.publisher-results h3')
  const before=await heading.boundingBox()
  await page.evaluate(()=>window.finish({checkedAt:Date.now(),data:{kind:'projects',value:[]}}))
  assert.equal(await dialog.locator('[data-publish=project]').count(),4)
  await capture('publisher-ready-empty-desktop')
  await dialog.getByRole('button',{name:'Show updated list'}).press('Enter')
  assert.equal(await dialog.locator('[data-publish=project]').count(),0)
  assert(await heading.evaluate(el=>el===document.activeElement))
  assert.deepEqual(await heading.boundingBox(),before)
  assert.match(await dialog.innerText(),/Showing the latest Hugging Face list.*18 Dec 2026.*No public text models in this trending list/s)
  await page.keyboard.press('Enter')
  assert.deepEqual(await online(),[{kind:'trending'}])
  await capture('publisher-updated-empty-desktop')
})

test('opening a saved publisher project during the check waits for the old reader and keeps the chosen repo',async t=>{
  const {page,dialog,find,online,calls}=await visit(t,{saved:true,old:true,delay:true})
  await page.evaluate(()=>localStorage.setItem('hubDaily','yes'))
  await find.press('Enter')
  await page.waitForFunction(()=>!!window.finish)
  await page.evaluate(()=>{ window.abort=null; window.scenario.delay=false })
  await dialog.locator('[data-publish=project]').nth(1).press('Enter')
  assert.deepEqual((await calls()).filter(c=>c.name==='cancel_refresh').map(c=>c.args.id),['1'])
  assert.equal((await calls()).filter(c=>c.name==='reserve_refresh').length,1)
  await page.evaluate(()=>window.finish())
  await dialog.locator('.publisher-files').waitFor()
  assert.deepEqual(await online(),[{kind:'trending'},{kind:'files',repo:tiny}])
  await dialog.locator('[data-publish=back]').press('Enter')
  assert(await dialog.locator('[data-publish=project]').nth(1).evaluate(el=>el===document.activeElement))
  assert.match(await dialog.locator('.publisher-date').innerText(),/Last checked/)
})

test('a manual publisher check holds changed dates and keeps the saved rows still on failure',async t=>{
  const {page,dialog,find,online}=await visit(t,{saved:true,old:true,delay:true})
  await page.setViewportSize({width:320,height:640})
  await find.press('Enter')
  const first=dialog.locator('[data-publish=project]').first()
  const submit=dialog.locator('button[type=submit]')
  const show=dialog.getByRole('button',{name:'Show updated list'})
  await first.waitFor()
  await submit.press('Enter')
  await page.waitForFunction(()=>!!window.finish)
  await first.focus()
  const before=await first.boundingBox()
  const name=await first.innerText()
  await page.evaluate(projects=>{
    projects.data.value[0].updated='2026-04-01T12:00:00Z'
    window.finish({...projects,checkedAt:Date.now()})
    window.finish=null
  },sample.projects)
  await show.waitFor()
  assert.deepEqual(await first.boundingBox(),before)
  assert.equal(await first.innerText(),name)
  await show.press('Enter')
  assert.match(await first.innerText(),/1 Apr/)
  assert.deepEqual(await online(),[{kind:'trending'}])
  await page.setViewportSize({width:320,height:320})
  await submit.press('Enter')
  await page.waitForFunction(()=>!!window.finish)
  assert(await dialog.locator('[data-publish=cancel]').evaluate(el=>el===document.activeElement &&
    el.getBoundingClientRect().bottom<=innerHeight && el.getBoundingClientRect().top>=64))
  await first.focus()
  const saved=await first.boundingBox()
  await page.evaluate(()=>window.abort('Could not reach Hugging Face. Check your connection or proxy.'))
  await dialog.getByText(/Showing the last successful check/).waitFor()
  assert.deepEqual(await first.boundingBox(),saved)
  assert(await first.evaluate(el=>el===document.activeElement))
  assert.match(await first.innerText(),/1 Apr/)
  assert(await show.isHidden())
})

test('a delayed cache read cannot replace a fresh result even for the same query',async t=>{
  const {page,dialog,find}=await visit(t,{saved:true,old:true,slowRead:true})
  await find.click()
  await page.waitForFunction(()=>!!window.finishRead)
  await dialog.getByRole('button',{name:'Show trending models'}).click()
  await dialog.locator('.publisher-list').waitFor()
  const checked = await dialog.locator('.publisher-date').innerText()
  await page.evaluate(async()=>{window.finishRead();await new Promise(requestAnimationFrame)})
  assert.equal(await dialog.locator('.publisher-date').innerText(),checked)
})

test('a short window keeps pending, cancellation and failure feedback in view',async t=>{
  const {page,dialog,input,find}=await visit(t,{delay:true})
  await page.setViewportSize({width:320,height:320})
  await find.click()
  await input.fill('Public repo')
  await input.press('Enter')
  const inside = el=>{
    const {top,bottom}=el.getBoundingClientRect()
    return top>=document.querySelector('.sheet-head').getBoundingClientRect().bottom && bottom<=innerHeight
  }
  const cancel=dialog.getByRole('button',{name:'Cancel'})
  await page.waitForFunction(()=>!!window.finish)
  assert(await cancel.evaluate(inside))
  assert(await cancel.evaluate(el=>el===document.activeElement))
  await cancel.press('Enter')
  const status=dialog.locator('.publisher-status p')
  await status.filter({hasText:/Check cancelled/}).waitFor()
  assert(await status.evaluate(inside))
  await page.evaluate(()=>Object.assign(window.scenario,{delay:false,fail:'Could not reach Hugging Face. Check your connection or proxy.'}))
  await input.press('Enter')
  await status.filter({hasText:/Could not reach/}).waitFor()
  assert(await status.evaluate(inside))
  assert(await page.locator(':focus').evaluate(inside))
})

for (const empty of [true,false]) {
  test(`a submitted publisher search reveals its ${empty?'empty':'matching'} result in a short window`,async t=>{
    const {page,dialog,input,find,capture,online}=await visit(t,{empty})
    await find.press('Enter')
    for (const [width,height] of [[320,320],[640,270],[920,810]]) {
      await page.setViewportSize({width,height})
      const text='Public model '+width
      await input.fill(text)
      await input.press('Enter')
      const heading=dialog.getByRole('heading',{name:'Results for “'+text+'”'})
      await heading.waitFor()
      const result=dialog.locator('.publisher-results h3 + p')
      assert.match(await result.innerText(),empty?/No public text models/:/public results/)
      const [top,bottom,edge]=await result.evaluate(el=>[
        el.closest('.publisher-results').querySelector('[data-list-date]').getBoundingClientRect().top,el.getBoundingClientRect().bottom,
        el.closest('dialog').querySelector('.sheet-head').getBoundingClientRect().bottom])
      assert(top>=edge && bottom<=height,`result ${top}–${bottom} outside ${edge}–${height}`)
      if (height===810) assert(await input.evaluate(el=>el===document.activeElement))
      else {
        assert(await heading.evaluate(el=>el===document.activeElement))
        if (width===320) await capture(empty?'publisher-short-miss':'publisher-short-result')
        if (!empty) {
          await page.keyboard.press('Tab')
          assert(await dialog.locator('[data-publish=project]').first().evaluate(el=>el===document.activeElement))
        }
      }
    }
    assert.deepEqual(await online(),[320,640,920].map(w=>({kind:'search',text:'Public model '+w})))
  })
}

test('a manual publisher reply leaves focus on Close when the reader moves there',async t=>{
  const {page,dialog,input,find}=await visit(t,{delay:true})
  await page.setViewportSize({width:320,height:320})
  await find.press('Enter')
  await input.fill('Public model')
  await input.press('Enter')
  await page.waitForFunction(()=>!!window.finish)
  const close=dialog.getByRole('button',{name:'Close'})
  await close.focus()
  await page.evaluate(()=>window.finish())
  await dialog.locator('.publisher-list').waitFor()
  assert(await close.evaluate(el=>el===document.activeElement))
})

test('closing while the reservation is pending never starts the check',async t=>{
  const {page,dialog,find,online}=await visit(t,{holdReservation:true})
  await find.click()
  await dialog.getByRole('button',{name:'Show trending models'}).click()
  await page.waitForFunction(()=>!!window.finishReserve)
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  await page.evaluate(()=>window.finishReserve())
  await page.waitForFunction(()=>window.publisher.some(c=>c.name==='cancel_refresh'&&c.args.id==='delayed'))
  assert.deepEqual(await online(),[])
  assert(await find.evaluate(el=>el===document.activeElement))
})

test('a failed online refresh keeps a local reply that arrived later',async t=>{
  const {page,dialog,find}=await visit(t,{saved:true,old:true,slowRead:true,fail:'Cannot reach Hugging Face.'})
  await find.click()
  await page.waitForFunction(()=>!!window.finishRead)
  await dialog.getByRole('button',{name:'Show trending models'}).click()
  await page.waitForFunction(()=>window.publisher.some(r=>r.args?.refreshId))
  await page.evaluate(()=>window.finishRead())
  await dialog.getByText(/Cannot reach Hugging Face/).waitFor()
  await dialog.locator('.publisher-list').waitFor()
  assert.match(await dialog.innerText(),/Last checked/)
})

test('cancel releases the search immediately, independently of a slow saved copy',async t=>{
  const {page,dialog,find,input,online}=await visit(t,{saved:true,delayedKind:'recent',delay:true})
  await page.locator('[data-index=view][data-id=new]').press('Enter')
  await find.filter({visible:true}).press('Enter')
  await dialog.getByText('Looking for a saved copy…').waitFor()
  const submit=dialog.locator('button[type=submit]')
  await submit.press('Enter')
  await page.waitForFunction(()=>window.abort)
  await dialog.locator('[data-publish=cancel]').press('Enter')
  await dialog.getByText('Check cancelled.').waitFor()
  assert(await submit.evaluate(el=>el===document.activeElement))
  assert(await input.isEnabled())
  await input.fill('kept draft')
  await page.evaluate(()=>window.finishRead())
  await dialog.getByText('New on Hugging Face').waitFor()
  assert.equal(await input.inputValue(),'kept draft')
  assert.match(await dialog.innerText(),/Check cancelled/)
  assert.deepEqual(await online(),[{kind:'recent'}])
})

test('a late fallback cannot overwrite a successful retry after a cancelled request',async t=>{
  const {page,dialog,find,online}=await visit(t,{delayedKind:'recent',delay:true,old:true})
  await page.locator('[data-index=view][data-id=new]').press('Enter')
  await find.filter({visible:true}).press('Enter')
  const submit=dialog.locator('button[type=submit]')
  await submit.press('Enter')
  await page.waitForFunction(()=>window.abort)
  await dialog.locator('[data-publish=cancel]').press('Enter')
  await dialog.getByText('Check cancelled.').waitFor()
  await page.evaluate(()=>window.scenario.delay=false)
  await submit.press('Enter')
  await dialog.getByText(/^Checked ·/).waitFor()
  const fresh=await dialog.locator('.publisher-date').innerText()
  await page.evaluate(async()=>{window.finishRead();await new Promise(requestAnimationFrame)})
  assert.equal(await dialog.locator('.publisher-date').innerText(),fresh)
  assert.equal(await dialog.locator('[data-outcome]').innerText(),'1 repository.')
  assert.deepEqual(await online(),[{kind:'recent'},{kind:'recent'}])
})

test('a tool release has its own date and no path to installation',async t=>{
  const {page,capture,dialog,calls,online}=await visit(t)
  await page.locator('[data-index=section][data-id=harness]').click()
  await page.locator('[data-index=tool][data-id=opencode]').click()
  const release=dialog.locator('[data-index=release]')
  await release.click()
  assert.deepEqual(await online(),[])
  await capture('publisher-github-first')
  await dialog.getByRole('button',{name:'Check GitHub'}).press('Enter')
  await dialog.getByText('v2.5.1').waitFor()
  assert.deepEqual(await online(),[{kind:'release',tool:'opencode',repo:'anomalyco/opencode'}])
  assert.match(await dialog.innerText(),/9 Dec 2026/)
  assert.match(await dialog.innerText(),/Latest release on GitHub/)
  assert.equal(await dialog.locator('[data-publish=choose]').count(),0)
  await capture('publisher-release')
  await page.evaluate(()=>window.scenario.fail='GitHub returned no stable release. This project may have none or may be unavailable.')
  await dialog.locator('[data-publish=refresh]').click()
  await dialog.getByText(/GitHub returned no stable release/).waitFor()
  assert.equal(await dialog.getByText('v2.5.1').count(),1)
  assert.match(await dialog.innerText(),/Last successful check[\s\S]*Last known release/)
  assert.doesNotMatch(await dialog.innerText(),/Latest release on GitHub/)
  assert.match(await dialog.innerText(),/9 Dec 2026/)
  assert(await dialog.locator('.publisher-check').evaluate(check=>{
    const date=check.querySelector('.publisher-date').getBoundingClientRect()
    const refresh=check.querySelector('button').getBoundingClientRect()
    return refresh.top>=date.bottom+8 || refresh.left>=date.right+8
  }), 'Refresh focus must clear the dated check')
  await capture('publisher-github-unavailable')
  await dialog.getByText('Releases on GitHub').click()
  assert.deepEqual((await calls()).at(-1).args,{url:sample.release.link})
  await dialog.getByText('Back',{exact:true}).click()
  assert(await release.evaluate(el=>el===document.activeElement))
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
})

test('a repository with many products identifies the command-line version and the search limit',async t=>{
  const {page,capture,dialog,online}=await visit(t)
  await page.setViewportSize({width:320,height:690})
  await page.getByRole('combobox',{name:'Explore section'}).selectOption('harness')
  await page.locator('[data-index=tool][data-id=qwen-code]').press('Enter')
  await dialog.locator('[data-index=release]').press('Enter')
  assert.deepEqual(await online(),[])
  await dialog.locator('[data-publish=refresh]').press('Enter')
  await dialog.getByText('v0.30.3').waitFor()
  assert.equal(await dialog.locator('[data-outcome]').textContent(),'Checked the GitHub release.')
  assert.deepEqual(await online(),[{kind:'release',tool:'qwen-code',repo:'QwenLM/qwen-code'}])
  assert.match(await dialog.innerText(),/Stable command-line release[\s\S]*up to 12 recent releases/)
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('publisher-command-320-fixture')
  await page.evaluate(()=>window.scenario.fail='No stable release found.')
  await dialog.locator('[data-publish=refresh]').press('Enter')
  await dialog.getByText('No stable release found.').waitFor()
  assert.match(await dialog.innerText(),/Last known command-line release/)
  assert.doesNotMatch(await dialog.innerText(),/Latest release/)
  await page.evaluate(()=>{window.scenario.delay=true})
  await dialog.locator('[data-publish=refresh]').press('Enter')
  await page.waitForFunction(()=>!!window.finish)
  await page.evaluate(()=>window.finish(null))
  await dialog.getByText('GitHub didn’t return a release.',{exact:true}).waitFor()
  assert.match(await dialog.innerText(),/Last successful check[\s\S]*v0\.30\.3[\s\S]*Last known command-line release/)
  assert.equal(await dialog.locator('[data-outcome]').textContent(),'')
  await capture('publisher-empty-release-320')
})

test('a file outside the index stays listed and the source opens only on request',async t=>{
  const {page,dialog,find,capture,calls}=await visit(t,{light:true})
  await find.click()
  await dialog.getByRole('button',{name:'Show trending models'}).click()
  await dialog.locator('[data-publish=project][data-row="3"]').click()
  await dialog.locator('.publisher-item summary').first().click()
  assert.equal(await dialog.locator('[data-publish=choose]').count(),0)
  assert.match(await dialog.innerText(),/lmstudio-community/)
  await capture('publisher-outside-light')
  await dialog.locator('[data-publish=back]').click()
  await dialog.locator('[data-publish=project][data-row="0"]').click()
  await dialog.locator('.publisher-item').filter({hasText:'Q4_K_S'}).locator('summary').first().click()
  await capture('publisher-selected-light')
  await page.setViewportSize({width:320,height:640})
  const item = dialog.locator('.publisher-item[open]')
  const visible = async () => {
    const summary = item.locator('summary').first()
    const choose = item.locator('[data-publish=choose]')
    await page.waitForFunction(()=>{
      const active = document.querySelector('.publisher-item[open]')
      return active.querySelector('[data-publish=choose]').getBoundingClientRect().bottom<=innerHeight &&
        active.querySelector('summary').getBoundingClientRect().top>=document.querySelector('.sheet-head').getBoundingClientRect().bottom
    })
    assert(await summary.evaluate(el=>el===document.activeElement))
    assert(await choose.evaluate(el=>el.getBoundingClientRect().height>=44))
  }
  await visible()
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('publisher-selected-320')
  const third = dialog.locator('.publisher-item').nth(2).locator('summary').first()
  await third.press('Enter')
  assert.equal(await item.count(),0)
  await third.press('Enter')
  await visible()
  await page.keyboard.press('Tab')
  assert(await item.locator('[data-publish=choose]').evaluate(el=>el===document.activeElement))
  assert(!(await calls()).some(c=>c.name==='open_source'))
})

test('a partial split and a search miss never inherit a catalog result',async t=>{
  const {page,capture,find,input,dialog}=await visit(t,{empty:true})
  await page.setViewportSize({width:320,height:640})
  await find.click()
  await input.fill('empty')
  await input.press('Enter')
  await dialog.getByText(/No public text/).waitFor()
  await capture('publisher-empty-320')
  await input.fill(sample.split.data.value.repo)
  await input.press('Enter')
  await dialog.getByText(/No complete file sets/).waitFor()
  assert.equal(await dialog.locator('[data-publish=choose]').count(),0)
  await capture('publisher-split-320')
  await dialog.locator('[data-publish=back]').click()
  await input.fill(project)
  await input.press('Enter')
  await dialog.locator('.publisher-files').waitFor()
  await capture('publisher-choices-320')
  await dialog.getByText('Publisher details').click()
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('publisher-files-320')
})

test('an incomplete split can open the reviewed file and return to the public results offline', async t=>{
  const {page,dialog,find,input,online}=await visit(t)
  await page.setViewportSize({width:375,height:600})
  await find.click()
  await input.fill('qwen4')
  await input.press('Enter')
  const project=dialog.locator('[data-publish=project][data-row="2"]')
  await project.press('Enter')
  const local=dialog.locator('[data-index=from-publisher]')
  await local.press('Enter')
  await dialog.getByText('Will it fit?').waitFor()
  await dialog.locator('[data-index=listing]').press('Enter')
  assert(await local.evaluate(el=>el===document.activeElement))
  await dialog.locator('[data-publish=back]').press('Enter')
  assert.equal(await input.inputValue(),'qwen4')
  assert(await project.evaluate(el=>el===document.activeElement))
  assert.deepEqual(await online(),[{kind:'search',text:'qwen4'},{kind:'files',repo:sample.split.data.value.repo}])
})

test('a model page can look up other sizes offline and a changed file blocks the handoff',async t=>{
  const {page,capture,dialog,online}=await visit(t,{saved:true,changed:true})
  await page.locator('[data-index=model][data-id=q35-08]').click()
  const opener = dialog.locator('[data-index=sizes]')
  await opener.click()
  await dialog.locator('.publisher-files').waitFor()
  await dialog.getByText(/Reviewed version/).waitFor()
  assert.deepEqual(await online(),[])
  await dialog.locator('[data-publish=back]').click()
  assert(await opener.evaluate(el=>el===document.activeElement))
  await opener.click()
  await dialog.locator('.publisher-item').filter({hasText:'Q4_K_S'}).locator('summary').first().click()
  await dialog.locator('[data-publish=choose][data-row="1"]').click()
  await page.getByRole('heading',{name:'File changed'}).waitFor()
  await capture('publisher-changed')
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args.choices.selected),id)
})

test('a moving upstream revision never silently switches back to the reviewed one', async t=>{
  const {page,dialog,find,input,capture,online}=await visit(t,{headChanged:true})
  await find.click()
  await input.fill(tiny)
  await input.press('Enter')
  const reviewed=dialog.locator('[data-publish=pinned]')
  await reviewed.waitFor()
  assert.equal(await dialog.getByRole('heading').first().innerText(),'Hugging Face')
  await capture('publisher-newer')
  await reviewed.click()
  await dialog.getByText(/Reviewed version/).waitFor()
  assert.equal(await dialog.getByRole('heading').first().innerText(),'Qwen3.5 0.8B')
  assert.deepEqual(await online(),[{kind:'files',repo:tiny}])
  await capture('publisher-check-pin')
  await dialog.locator('[data-publish=refresh]').click()
  await dialog.locator('.publisher-files').waitFor()
  assert.deepEqual((await online()).at(-1),{kind:'revision',repo:tiny,revision:sample.tiny.data.value.revision})
  await capture('publisher-pinned')
  await dialog.locator('[data-publish=back]').press('Enter')
  assert(await reviewed.evaluate(el=>el===document.activeElement))
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
})

test('daily consent only refreshes the public list and never sends a local query', async t=>{
  const {page,dialog,find,online}=await visit(t)
  await find.click()
  assert(!(await dialog.getByRole('checkbox').isChecked()))
  await dialog.getByRole('checkbox').check()
  await page.keyboard.press('Escape')
  await page.getByRole('searchbox').fill('private')
  await page.locator('[data-index=find-terms]').click()
  assert.deepEqual(await online(),[])
  assert.equal(await dialog.getByRole('searchbox').inputValue(),'private')
  await dialog.getByRole('button',{name:'Close'}).click()
  await dialog.waitFor({state:'hidden'})
  await page.locator('[data-index=clear]').click()
  await page.getByRole('searchbox').fill('Qwen')
  await find.click()
  await dialog.locator('.publisher-list').waitFor()
  assert.equal(await dialog.getByRole('searchbox').inputValue(),'')
  assert.equal(await page.locator('.catalog-search input').first().inputValue(),'Qwen')
  assert.deepEqual(await online(),[{kind:'trending'}])
  await page.keyboard.press('Escape')
  await find.click()
  await dialog.getByRole('checkbox').uncheck()
  await page.keyboard.press('Escape')
  await page.evaluate(()=>localStorage.removeItem('hubAttempt'))
  await find.click()
  assert.deepEqual(await online(),[{kind:'trending'}])
})

for (const route of ['Auto','review','check again','a later choice']) test('a retired publisher offer leads to '+route,async t=>{
  const {page,dialog,find,input,capture,online,calls}=await visit(t,{retired:true})
  await find.click()
  await input.fill(tiny)
  await input.press('Enter')
  const item=dialog.locator('.publisher-item').filter({hasText:'Q4_K_S'})
  await item.locator('summary').first().click()
  await item.locator('[data-publish=choose]').click()
  await page.getByText(/reviewed revision changed/).waitFor()
  assert.equal(await page.getByRole('button',{name:'Try again'}).count(),0)
  const previous = await online()
  if (route!=='Auto') {
    await page.setViewportSize({width:320,height:500})
    if(route==='review') await capture('publisher-retired')
    const before=await calls()
    const pending=route==='a later choice' && await holdNextReply(page,'browse')
    await page.getByRole('button',{name:'Review publisher files'}).press('Enter')
    if(pending) {
      await pending.wait()
      await page.getByRole('button',{name:'Home',exact:true}).press('Enter')
      await page.locator('.decision').waitFor()
      await pending.release()
      assert.equal(await dialog.count(),0)
      assert.deepEqual(await calls(),before)
      assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
      return
    }
    await input.waitFor()
    assert.equal(await input.inputValue(),tiny)
    assert(await input.evaluate(field=>field===document.activeElement))
    assert.equal(await page.locator('[data-index="view"][data-id="all"]').getAttribute('aria-pressed'),'true')
    assert.deepEqual(await online(),previous)
    assert.deepEqual(await calls(),before)
    if(route==='check again') {
      await dialog.getByRole('button',{name:'Check files',exact:true}).press('Enter')
      await dialog.locator('.publisher-item').first().waitFor()
      assert.deepEqual(await online(),[...previous,{kind:'files',repo:tiny}])
    } else {
      await capture('publisher-review-retry')
      // A native search field consumes Escape to clear the text first.
      await input.press('Escape')
      assert.equal(await input.inputValue(),'')
      assert.deepEqual(await calls(),before)
    }
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    assert(await find.evaluate(button=>button===document.activeElement))
    await page.getByRole('button',{name:'Home',exact:true}).press('Enter')
  } else {
    await page.getByRole('button',{name:'Let Gauge choose'}).click()
  }
  await page.locator('.decision').waitFor()
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args.choices.selected),null)
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
})

test('daily refresh fails closed when attempts cannot be saved',async t=>{
  const {page,dialog,find,online}=await visit(t)
  await page.evaluate(()=>{
    localStorage.setItem('hubDaily','yes')
    Storage.prototype.setItem=()=>{ throw new Error('quota') }
  })
  await find.click()
  await dialog.getByRole('checkbox').waitFor()
  await dialog.getByText(/Daily checks paused/).waitFor()
  assert(await dialog.getByRole('checkbox').isChecked())
  await dialog.getByRole('checkbox').uncheck()
  assert.equal(await page.evaluate(()=>localStorage.getItem('hubDaily')),null)
  assert.deepEqual(await online(),[])
  await dialog.getByRole('button',{name:'Show trending models'}).click()
  await dialog.locator('.publisher-list').waitFor()
  assert.deepEqual(await online(),[{kind:'trending'}])
})

test('a checkbox that cannot be saved stays off and explains why after reopening',async t=>{
  const {page,dialog,find,online,capture}=await visit(t)
  await page.setViewportSize({width:320,height:380})
  await page.evaluate(()=>{Storage.prototype.setItem=()=>{throw new Error('storage full')}})
  await find.press('Enter')
  const check = dialog.getByRole('checkbox')
  await check.press('Space')
  assert(!(await check.isChecked()))
  const note=dialog.locator('[data-preference]')
  assert.equal(await note.innerText(),'Gauge couldn’t save your preference for trending models on Hugging Face. Daily checks are off in this window.')
  assert(await note.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight))
  assert(await check.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().top>=document.querySelector('.sheet-head').getBoundingClientRect().bottom))
  await capture('daily-hub-storage-320')
  await page.keyboard.press('Escape')
  await page.setViewportSize({width:1220,height:820})
  await find.press('Enter')
  assert(!(await check.isChecked()))
  assert.match(await dialog.innerText(),/Daily checks are off in this window/)
  assert.equal(await page.evaluate(()=>localStorage.getItem('hubDaily')),null)
  assert.deepEqual(await online(),[])
  await capture('daily-hub-storage')
  await page.keyboard.press('Escape')
  await page.locator('[data-index=view][data-id=new]').press('Enter')
  await find.filter({visible:true}).press('Enter')
  assert(await note.isHidden())
  await check.press('Space')
  assert.equal(await note.innerText(),'Gauge couldn’t save your preference for new listings on Hugging Face. Daily checks are off in this window.')
  assert(!(await check.isChecked()))
  assert.deepEqual(await online(),[])
})

test('turning off a daily list explains when the saved choice can return next launch',async t=>{
  const {page,dialog,find,online,capture}=await visit(t)
  await page.setViewportSize({width:320,height:320})
  await find.press('Enter')
  const check=dialog.getByRole('checkbox')
  await check.press('Space')
  await page.evaluate(()=>{Storage.prototype.removeItem=()=>{throw new Error('read only')}})
  await check.press('Space')
  assert.equal(await page.evaluate(()=>localStorage.getItem('hubDaily')),'yes')
  assert(!(await check.isChecked()))
  const note=dialog.locator('[data-preference]')
  assert.equal(await note.innerText(),'Gauge couldn’t save your preference for trending models on Hugging Face. Daily checks are off in this window. Check the setting next time you open Gauge.')
  assert(await note.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight))
  assert(await check.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().top>=document.querySelector('.sheet-head').getBoundingClientRect().bottom))
  await capture('daily-hub-unsaved-off-320')
  await page.keyboard.press('Escape')
  await find.press('Enter')
  assert(!(await check.isChecked()))
  assert.deepEqual(await online(),[])
})

test('enabling a daily list during a slow local read takes effect at the next visit',async t=>{
  const {page,dialog,find,online}=await visit(t,{slowRead:true,saved:true,old:true,fresh:true})
  await find.press('Enter')
  await page.waitForFunction(()=>!!window.finishRead)
  await dialog.getByRole('checkbox').press('Space')
  await page.evaluate(()=>window.finishRead())
  await dialog.locator('.publisher-list').waitFor()
  assert.deepEqual(await online(),[])
  await page.keyboard.press('Escape')
  await page.evaluate(()=>{window.finishRead=null})
  await find.press('Enter')
  await page.waitForFunction(()=>!!window.finishRead)
  await page.evaluate(()=>window.finishRead())
  await dialog.getByText(/^Checked ·/).waitFor()
  assert.deepEqual(await online(),[{kind:'trending'}])
})

test('Enter on the daily checkbox never submits a local search, and clearing it returns to New',async t=>{
  const {page,dialog,input,online}=await visit(t,{saved:true,old:true})
  await page.evaluate(()=>localStorage.setItem('hubRecentDaily','yes'))
  await page.locator('[data-index=view][data-id=new]').press('Enter')
  await page.getByRole('searchbox').fill('private unsent')
  await page.locator('[data-index=find-terms]').press('Enter')
  assert.equal(await input.inputValue(),'private unsent')
  const daily=dialog.getByRole('checkbox',{name:'Refresh new listings daily on open'})
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  assert(await daily.evaluate(el=>el===document.activeElement && el.checked && !el.form))
  await page.keyboard.press('Enter')
  await page.keyboard.press('Space')
  assert(!(await daily.isChecked()))
  assert.deepEqual(await online(),[])
  await input.fill('')
  await input.press('Enter')
  await dialog.getByText('New on Hugging Face').waitFor()
  assert.deepEqual(await online(),[{kind:'recent'}])
})

for (const saved of [false,true]) test(`an incomplete publisher check explains the waiting period ${saved?'beside the saved list':'on first use'}`,async t=>{
  const {page,dialog,find,online,capture} = await visit(t,{saved})
  const stamp = Date.parse('2026-12-28T10:00:00Z')
  await page.clock.setFixedTime(new Date(stamp+3_600_000))
  await page.evaluate(({saved,stamp})=>{
    localStorage.setItem(saved?'hubDaily':'hubRecentDaily','yes')
    localStorage.setItem(saved?'hubAttempt':'hubRecentAttempt',String(stamp))
  },{saved,stamp})
  await page.setViewportSize({width:320,height:560})
  if (!saved) await page.locator('[data-index=view][data-id=new]').press('Enter')
  await find.filter({visible:true}).press('Enter')
  const hint = dialog.locator('[data-daily-reminder]')
  assert.match(await hint.innerText(),/No update saved.*reopen this list.*29 Dec 2026/)
  assert.equal(await dialog.locator('.publisher-list').count(),Number(saved))
  assert.deepEqual(await online(),[])
  assert(await dialog.evaluate(el=>el.scrollWidth===el.clientWidth))
  await capture(saved?'daily-saved-reopen-fixture':'daily-empty-reopen-fixture')
  const search = dialog.getByRole('searchbox')
  for (const [text,label] of [['private note','Search Hugging Face'],[tiny,'Check files']]) {
    await search.fill(text)
    assert(await hint.isHidden())
    assert.equal(await dialog.locator('button[type=submit]').innerText(),label)
    await search.fill('')
    assert(await hint.isVisible())
  }
  assert.deepEqual(await online(),[])
  if (saved) {
    await dialog.getByRole('checkbox').press('Space')
    assert.equal(await hint.count(),0)
  }
  await dialog.locator('button[type=submit]').press('Enter')
  await dialog.getByText(saved?'No changes to this Hugging Face list.':'New on Hugging Face',{exact:true}).waitFor()
  assert.equal(await hint.count(),0)
  assert.deepEqual(await online(),[{kind:saved?'trending':'recent'}])
})

test('correcting an old clock unblocks an opted-in check once and keeps its failure visible',async t=>{
  const {page,dialog,find,online}=await visit(t,{fail:'Offline. Try again later.'})
  await page.evaluate(()=>{
    localStorage.setItem('hubRecentDaily','yes')
    localStorage.setItem('hubRecentAttempt',String(Date.now()+365*86400000))
  })
  await page.locator('[data-index=view][data-id=new]').press('Enter')
  await find.filter({visible:true}).press('Enter')
  await dialog.getByText('Offline. Try again later.').waitFor()
  await dialog.getByRole('checkbox').press('Space')
  await dialog.getByRole('checkbox').press('Space')
  assert.match(await dialog.innerText(),/Offline\. Try again/)
  await page.keyboard.press('Escape')
  await find.filter({visible:true}).press('Enter')
  await dialog.getByRole('checkbox').waitFor()
  assert.deepEqual(await online(),[{kind:'recent'}])
})

test('New opens its own dated list without sending a query or spending consent for trending',async t=>{
  const {page,dialog,find,input,online,capture,calls}=await visit(t,{saved:true,old:true,light:true})
  await page.setViewportSize({width:320,height:640})
  await page.evaluate(()=>localStorage.setItem('hubDaily','yes'))
  await page.locator('[data-index=view][data-id=new]').press('Enter')
  await find.filter({visible:true}).press('Enter')
  await dialog.getByRole('heading',{name:'New on Hugging Face'}).waitFor()
  const list=dialog.locator('.publisher-list')
  assert.equal(await list.locator('button').count(),1)
  assert.match(await list.innerText(),/21 Dec 2025 · 05:15\sGMT-5/)
  assert.doesNotMatch(await list.innerText(),/2 Mar/)
  assert.deepEqual((await calls()).map(c=>c.args.query),[{kind:'recent'}])
  const daily=dialog.getByRole('checkbox')
  assert(!(await daily.isChecked()))
  await daily.check()
  assert.equal(await page.evaluate(()=>localStorage.getItem('hubRecentDaily')),'yes')
  await page.keyboard.press('Escape')
  await find.filter({visible:true}).press('Enter')
  await dialog.getByText(/^Checked ·/).waitFor()
  assert.deepEqual(await online(),[{kind:'recent'}])
  assert.equal(await page.evaluate(()=>localStorage.getItem('hubAttempt')),null)
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('publisher-recent-320-fixture')
  await input.fill('unsent')
  assert(await dialog.locator('[data-publish=switch]').isHidden())
  await input.fill('')
  await dialog.locator('[data-publish=switch]').press('Enter')
  await dialog.getByRole('heading',{name:'Trending on Hugging Face'}).waitFor()
  assert.equal(await list.locator('button').count(),4)
  assert.match(await list.innerText(),/ISTA-DASLab.*Reviewed version available/)
  await page.evaluate(()=>window.scenario.fail='Could not reach Hugging Face.')
  await dialog.locator('[data-publish=switch]').press('Enter')
  await dialog.getByText(/Showing the last successful check/).waitFor()
  assert.equal(await list.locator('button').count(),1)
  assert.match(await list.innerText(),/21 Dec 2025/)
  assert.deepEqual(await online(),[{kind:'recent'},{kind:'trending'},{kind:'recent'}])
  await capture('publisher-recent-offline-fixture')
})

test('a proxy refusal after switching feeds keeps the full saved-list message in view',async t=>{
  const fail = 'The proxy needs sign-in. Check your network settings.'
  const {page,dialog,find,capture,online} = await visit(t,{saved:true,old:true,fail})
  const requests = []
  for (const [width,height] of [[320,300],[320,380],[375,310],[920,810]]) {
    await page.setViewportSize({width,height})
    await find.press('Enter')
    const stamp = dialog.locator('[data-list-date]')
    const saved = await stamp.innerText()
    await dialog.getByRole('button',{name:'New listings'}).press('Enter')
    await dialog.getByRole('heading',{name:'New on Hugging Face'}).waitFor()
    await dialog.getByRole('button',{name:'Trending models'}).press('Enter')
    await dialog.getByRole('heading',{name:'Trending on Hugging Face'}).waitFor()
    const note = dialog.locator('.publisher-status p')
    await note.filter({hasText:fail}).waitFor()
    assert.equal(await note.innerText(),fail+' Showing the last successful check.')
    assert.equal(await stamp.innerText(),saved)
    requests.push({kind:'recent'},{kind:'trending'})
    assert.deepEqual(await online(),requests)
    await capture(`publisher-proxy-return-${width}x${height}`)
    const state = await note.evaluate(el=>{
      const edge = el.closest('dialog').querySelector('.sheet-head').getBoundingClientRect().bottom
      const inside = node=>node.getBoundingClientRect().top>=edge && node.getBoundingClientRect().bottom<=innerHeight
      return {message:inside(el), focus:inside(document.activeElement), onMessage:el===document.activeElement}
    })
    assert(state.message && state.focus,`${width} × ${height}: ${JSON.stringify(state)}`)
    if (height===300 || height===810) assert.equal(state.onMessage,height===300)
    await page.keyboard.press('Escape')
  }
})

test('a review can check the latest matching file and return without an online loop',async t=>{
  const {page,dialog,online,capture}=await visit(t,{saved:true,headChanged:true})
  await page.locator('[data-index=model][data-id=q35-08]').click()
  const sizes=dialog.locator('[data-index=sizes]')
  await sizes.press('Enter')
  await dialog.locator('.publisher-files').waitFor()
  assert.deepEqual(await online(),[])
  const latest=dialog.locator('[data-publish=latest]')
  await capture('publisher-sizes-fixture')
  await latest.press('Enter')
  await dialog.getByText(/The file for Q4_K_M still matches/).waitFor()
  assert.equal(await dialog.locator('[data-publish=pinned]').count(),0)
  assert.equal(await dialog.locator('[data-publish=choose]').count(),1)
  await capture('publisher-latest-fixture')
  await dialog.getByRole('button',{name:'Back to review'}).press('Enter')
  assert(await latest.evaluate(el=>el===document.activeElement))
  await dialog.locator('[data-publish=back]').press('Enter')
  assert(await sizes.evaluate(el=>el===document.activeElement))
  assert.deepEqual(await online(),[{kind:'files',repo:tiny}])
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
})

test('a reviewed split still needs both exact parts when the live revision is different',async t=>{
  const {page,dialog,find,input,online,capture}=await visit(t,{split:true})
  await page.setViewportSize({width:320,height:690})
  await find.click()
  await input.fill(sample.split.data.value.repo)
  await input.press('Enter')
  await dialog.getByText(/Both files for IQ3_XXS still match/).waitFor()
  await dialog.getByText('Split files · 2 sets').press('Enter')
  assert.match(await dialog.innerText(),/Gauge confirmed a complete set for IQ3_XXS\.[\s\S]*No verified pairing for Q3_K\./)
  assert.equal(await dialog.locator('[data-publish=choose]').count(),1)
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('publisher-shared-fixture')
  await dialog.locator('.publisher-item > summary').press('Enter')
  const parts=dialog.getByText('2 files and SHA-256',{exact:true})
  await checkSplitIdentifiers(parts,catalog.models.find(m=>m.id==='q4-35').files)
  await parts.evaluate(el=>el.scrollIntoView({block:'start'}))
  await capture('publisher-shared-identifiers-320')
  const pin=dialog.locator('[data-publish=pinned]')
  await pin.press('Enter')
  await dialog.getByText(/Reviewed version/).waitFor()
  assert.equal(await dialog.locator('[data-publish=latest]').count(),0)
  await dialog.locator('[data-publish=back]').press('Enter')
  assert(await pin.evaluate(el=>el===document.activeElement))
  assert.deepEqual(await online(),[{kind:'files',repo:sample.split.data.value.repo}])
})

test('a changed second path cannot inherit a review from the first file',async()=>{
  const data=indexFixture()
  const {model}=data.rows.find(r=>r.setup.model.id==='q4-35').setup
  for (const change of [{source:'renamed.gguf'},{sha256:'9'.repeat(64)},{bytes:1}]) {
    const report=structuredClone(sample.split)
    const parts=structuredClone(model.files)
    Object.assign(parts[1],change)
    report.data.value.files=[{quant:model.quant,files:parts}]
    report.choices=[{kind:'indexed',id:model.id}]
    const html=results(report,data,{kind:'files',repo:model.repo})
    assert.match(html,/No exact match/)
    assert.doesNotMatch(html,/still match|Check fit on Home|when loaded/)
    assert(!html.includes(model.files[1].name))
    assert(html.includes(parts[1].source))
    assert(html.includes(parts[1].sha256))
  }
})

for (const when of ['before','after']) {
  test(`a saved review that arrives ${when} Back belongs to its original page`,async t=>{
    const {page,dialog,calls,online}=await visit(t,{saved:true,delayedKind:'revision',headChanged:true})
    await page.locator('[data-index=model][data-id=q35-08]').click()
    await dialog.locator('[data-index=sizes]').press('Enter')
    await page.waitForFunction(()=>window.finishRead)
    const latest=dialog.getByRole('button',{name:'Check latest files'})
    await latest.press('Enter')
    await dialog.getByText(/Latest publisher files/).waitFor()
    const finish=()=>page.evaluate(async()=>{window.finishRead();await new Promise(requestAnimationFrame)})
    if (when==='before') await finish()
    assert.match(await dialog.innerText(),/Latest publisher files/)
    assert.equal(await dialog.locator('[data-publish=choose]').count(),1)
    await dialog.getByRole('button',{name:'Back to review'}).press('Enter')
    if (when==='after') await finish()
    await dialog.locator('.publisher-files').waitFor()
    assert.match(await dialog.innerText(),/Reviewed version/)
    assert.equal(await dialog.locator('[data-publish=choose]').count(),3)
    assert(await latest.evaluate(el=>el===document.activeElement))
    assert.deepEqual(await online(),[{kind:'files',repo:tiny}])
    assert.equal((await calls()).filter(c=>c.args?.query?.kind==='revision').length,1)
  })
}

test('returning from a typed repo restores the pending new listings without submitting the text again',async t=>{
  const {page,dialog,input,find,online}=await visit(t,{saved:true,delayedKind:'recent'})
  await page.locator('[data-index=view][data-id=new]').press('Enter')
  await find.filter({visible:true}).press('Enter')
  await page.waitForFunction(()=>window.finishRead)
  await input.fill(tiny)
  await input.press('Enter')
  await dialog.locator('.publisher-files').waitFor()
  await dialog.locator('[data-publish=back]').press('Enter')
  await page.evaluate(()=>window.finishRead())
  await dialog.getByText('New on Hugging Face').waitFor()
  assert.equal(await input.inputValue(),tiny)
  assert(await input.evaluate(el=>el===document.activeElement))
  assert.deepEqual(await online(),[{kind:'files',repo:tiny}])
})
