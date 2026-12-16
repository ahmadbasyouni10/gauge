import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {fixture,open} from './browser.mjs'
import {browser} from './suite.mjs'
import {indexFixture} from './catalog-fixture.mjs'
import {queryFor} from '../dist/publisher-view.js'

// A small selection of public file metadata recorded with gauge discover.
// Membership, an incomplete split response, transport errors and the computer are controlled.
const sample = JSON.parse(readFileSync(new URL('publisher-files.json',import.meta.url)))
const project = sample.files.data.value.repo
const tiny = sample.tiny.data.value.repo
const id = sample.tiny.choices[1].id

async function visit(t, options={}) {
  const index=indexFixture()
  if(options.disk) for(const {setup} of index.rows) {
    setup.installed=setup.model.id===options.disk
    setup.modelBytes=setup.installed?0:setup.model.files.reduce((n,f)=>n+f.bytes,0)
  }
  if (options.added) {
    const row=structuredClone(index.rows.find(r=>r.setup.model.id==='q35-08'))
    const file=sample.tiny.data.value.files[1]
    Object.assign(row.setup.model,file,{id})
    row.publisherCheckedAt=sample.tiny.checkedAt
    Object.assign(row.setup,{installed:true,modelBytes:0})
    if(options.missed) {
      row.answer={...fixture().setup.last,identity:file.files[0].sha256,title:row.setup.model.title,quant:file.quant,
        checkLevel:'standard',checks:['Chat follow-up','Follow instructions','Extract JSON'].map((name,i)=>({name,passed:!i,detail:'Fixture'})),
        verdict:{grade:'cooked',reason:'failed',passed:1,expected:5}}
      row.ruledOut=true
      Object.assign(row.setup,{last:row.answer,checkRunId:row.answer.id,failedChecks:true})
    }
    index.rows.push(row)
  }
  const app = await open(browser,{index})
  t.after(app.close)
  const {page,action}=app
  await page.evaluate(({sample,options})=>{
    const bridge = window.__TAURI__.core
    const original = bridge.invoke
    let token = 0
    window.publisher=[]
    window.scenario=options
    bridge.invoke=async (name,args)=>{
      if(name==='home' && args.choices.selected===sample.tiny.choices[1].id && !options.changed){
        if(options.retired) throw 'Check this file on Hugging Face again. Its listing or reviewed revision changed.'
        const picked = window.index.rows.find(r=>r.setup.model.id==='q35-08').setup
        const setup = structuredClone(picked)
        setup.model={...setup.model,...sample.tiny.data.value.files[1],id:args.choices.selected}
        setup.modelBytes=setup.model.files[0].bytes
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
      if(options.headChanged && kind==='files'){
        result.data.value.revision='c'.repeat(40)
        result.choices=result.choices.map(c=>c.kind==='additional'?{kind:'listed'}:c)
      }
      if(options.changedSource && kind==='files') result.data.value.files[0].files[0].source='new-name.gguf'
      if(!refreshId){
        if (options.old && result) result.checkedAt=sample.files.checkedAt
        if(options.slowRead) return new Promise(r=>window.finishRead=()=>r(result))
        return options.saved?result:null
      }
      if(window.scenario.delay) return new Promise((resolve,reject)=>{
        window.abort=reject
        window.finish=()=>resolve(result)
      })
      if(window.scenario.fail) throw window.scenario.fail
      if(window.scenario.empty && kind==='search') result.data.value=[]
      return result
    }
  },{sample,options})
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
  assert.match(text[1],/Q4_K_M\s+Reviewed/)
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
  assert.match(await page.locator('.catalog-summary').innerText(),/19 indexed \+ 1 added here/)
  assert.match(await row.innerText(),/Q4_K_S[\s\S]*On disk/)
  await row.click()
  assert.match(await dialog.innerText(),/Publisher checked/)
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
  await page.keyboard.press('Escape')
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
  assert.match(await page.locator('.decision').innerText(),/hugging face.*Q4_K_S/i)
  assert.match(await page.locator('.decision').innerText(),/0\.47\sGiB download/)
  await capture('publisher-offer')
  await page.locator('[data-action=setup]').click()
  await dialog.getByText('Publisher checked').waitFor()
  assert.equal(await dialog.getByText('Catalog checked').count(),0)
  assert.match(await dialog.innerText(),/Q4_K_S · 0\.47\sGiB/)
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
  await dialog.getByRole('button',{name:'Show trending models'}).click()
  await dialog.page().waitForFunction(()=>window.finish)
  await capture('publisher-checking')
  await dialog.getByRole('button',{name:'Cancel'}).click()
  await dialog.getByText(/Check cancelled/).waitFor()
  await capture('publisher-cancelled')
  assert.equal((await calls()).find(c=>c.name==='cancel_refresh').args.id,'1')
  await dialog.page().evaluate(()=>Object.assign(window.scenario,{delay:false,fail:'Hugging Face limited requests. Try again in 2 minutes.'}))
  await dialog.getByRole('button',{name:'Show trending models'}).click()
  await dialog.getByText(/limited requests/).waitFor()
  assert.match(await dialog.innerText(),/Last checked/)
  await capture('publisher-limited')
  await dialog.page().evaluate(()=>window.scenario.fail='Could not reach Hugging Face. Check your connection or proxy.')
  await dialog.locator('[data-publish=project]').first().click()
  await dialog.getByText(/Could not reach Hugging Face/).waitFor()
  assert.equal(await dialog.locator('.publisher-item').count(),4)
  await capture('publisher-offline')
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
  await capture('publisher-github-unavailable')
  await dialog.getByText('Releases on GitHub').click()
  assert.deepEqual((await calls()).at(-1).args,{url:sample.release.link})
  await dialog.getByText('Back',{exact:true}).click()
  assert(await release.evaluate(el=>el===document.activeElement))
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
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
  await capture('publisher-newer')
  await reviewed.click()
  await dialog.getByText(/Reviewed version/).waitFor()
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
  await page.keyboard.press('Escape')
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

test('when a publisher offer expires the person can still return to Auto',async t=>{
  const {page,dialog,find,input,capture}=await visit(t,{retired:true})
  await find.click()
  await input.fill(tiny)
  await input.press('Enter')
  const item=dialog.locator('.publisher-item').filter({hasText:'Q4_K_S'})
  await item.locator('summary').first().click()
  await item.locator('[data-publish=choose]').click()
  await page.getByText(/reviewed revision changed/).waitFor()
  await capture('publisher-retired')
  await page.getByRole('button',{name:'Return to automatic choice'}).click()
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
  assert(await dialog.getByRole('checkbox').isChecked())
  await dialog.getByRole('checkbox').uncheck()
  assert.equal(await page.evaluate(()=>localStorage.getItem('hubDaily')),null)
  assert.deepEqual(await online(),[])
  await dialog.getByRole('button',{name:'Show trending models'}).click()
  await dialog.locator('.publisher-list').waitFor()
  assert.deepEqual(await online(),[{kind:'trending'}])
})
