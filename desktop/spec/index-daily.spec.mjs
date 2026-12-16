import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {holdNextReply,open} from './browser.mjs'
import {indexFixture} from './catalog-fixture.mjs'
import {browser} from './suite.mjs'
import {additions} from '../dist/index-check.js'

const now = Date.parse('2026-12-16T08:00:00Z')
const day = 86_400_000

const q06 = 'q3-06-q8_0'
const q17 = 'q3-17-q8_0'
const saved = JSON.parse(readFileSync(new URL('publisher-evidence.json',import.meta.url))).tied

async function setup(t,{daily=false,hold=false,holdHub=false,refuse=false,checkedAt=null,review=[],tools=[],withdraw=[]}={}) {
  const index = indexFixture()
  const additions = index.directory.tools.filter(t=>tools.includes(t.id))
  index.directory.tools = index.directory.tools.filter(t=>!tools.includes(t.id))
  if (additions.length) index.directory.asOf = '2026-10-01T17:50:00Z'
  const rows = index.rows.filter(r=>review.includes(r.setup.model.id))
  index.rows = index.rows.filter(r=>!review.includes(r.setup.model.id))
  if (review.length) index.catalogDate = '2026-12-15T12:00:00Z'
  index.cache.checkedAt = checkedAt
  const ui = await open(browser,{index})
  t.after(ui.close)
  const {page,action} = ui
  await page.clock.setFixedTime(new Date(now))
  await page.evaluate(({daily,hold,holdHub,refuse,rows,additions,withdraw,listing})=>{
    if (daily) localStorage.setItem('indexDaily','yes')
    if (holdHub) localStorage.setItem('hubDaily','yes')
    if (refuse) Storage.prototype.setItem=()=>{ throw Error('Full') }
    const bridge = window.__TAURI__.core
    const run = bridge.invoke
    let seq = 0
    window.activeRefresh = null
    bridge.invoke = async(name,args)=>{
      if (name==='reserve_refresh') {
        if (window.activeRefresh) throw 'The index is already updating.'
        window.commands.push({name,args})
        if (hold && !window.grant) await new Promise(resolve=>{window.grant=resolve})
        return String(++seq)
      }
      if (name==='cancel_refresh') {
        window.commands.push({name,args})
        return
      }
      if (name==='discover') {
        window.commands.push({name,args})
        if (args.query.kind==='files' && args.query.repo===listing.data.value.repo) {
          if (args.refreshId && window.offline) throw 'Hugging Face offline.'
          // The native reader checks even a saved listing against the index on disk.
          const {id} = listing.choices[0]
          return window.index.rows.some(row=>row.setup.model.id===id)
            ? listing : {...listing,choices:[{kind:'listed'}]}
        }
        if (holdHub && args.query.kind==='trending') {
          if (args.refreshId) {
            window.activeRefresh = args.refreshId
            await new Promise(resolve=>{window.releaseHub=resolve})
            window.activeRefresh = null
          }
          const {repo,revision,updated} = listing.data.value
          return {checkedAt:Date.now()-(args.refreshId ? 0 : 172_800_000),
            data:{kind:'projects',value:[{repo,revision,updated}]}}
        }
        return null
      }
      if (name==='browse' && args.refreshId) {
        window.commands.push({name,args})
        window.activeRefresh = args.refreshId
        return new Promise((resolve,reject)=>{
          window.finish = (error,change=false)=>{
            window.activeRefresh = null
            if (error) return reject(error)
            const next = structuredClone(window.index)
            if (rows.length) next.catalogDate = '2026-12-16T07:50:24Z'
            if (additions.length) next.directory.asOf = '2026-12-16T07:49:00Z'
            next.directory.tools.push(...additions.splice(0))
            next.rows.push(...rows.splice(0))
            next.rows = next.rows.filter(row=>!withdraw.includes(row.setup.model.id))
            if (change) next.rows.reverse()
            next.cache = {checkedAt:Date.now(),revision:'c'.repeat(40),activityCurrent:true}
            next.trends = {captures:1,through:'2026-12-15',since:null,likes:{},stars:{}}
            window.index = next
            resolve({...next,choices:args.choices})
          }
        })
      }
      return run(name,args)
    }
  },{daily,hold,holdHub,refuse,rows,additions,withdraw,listing:{...saved,choices:[{kind:'indexed',id:q06}]}})
  const button = key=>page.locator(`[data-index="${key}"]`)
  const calls = name=>page.evaluate(name=>window.commands.filter(c=>c.name===name).map(c=>c.args),name)
  const enter = async()=>{
    await action('explore').press('Enter')
    await button('about').waitFor()
  }
  const leave = async()=>{
    await action('home').press('Enter')
    await page.locator('.decision').waitFor()
  }
  const dialog = page.getByRole('dialog')
  const close = async()=>{
    await dialog.evaluate(el=>{window.closedSheet=new Promise(resolve=>el.addEventListener('close',()=>resolve(),{once:true}))})
    await page.keyboard.press('Escape')
    await page.evaluate(()=>window.closedSheet)
    await dialog.waitFor({state:'hidden'})
  }
  const check = dialog.getByRole('checkbox',{name:/Check GitHub daily/})
  const active = () => page.waitForFunction(()=>!!window.activeRefresh)
  const finish = (error=null,change=false)=>page.evaluate(([error,change])=>window.finish(error,change),[error,change])
  const pendingImport = async()=>{
    await action('history').press('Enter')
    const pick = await holdNextReply(page,'choose_folder')
    await action('results').press('Enter')
    await pick.wait()
    const home = await holdNextReply(page,'home')
    await pick.release({added:1,skipped:0,duplicates:0})
    await home.wait()
    await close()
    return home
  }
  return {...ui,button,calls,enter,leave,close,dialog,check,active,finish,pendingImport}
}

test('Check GitHub keeps cost and privacy in view before the first request',async t=>{
  const {page,button,enter,close,dialog,calls,capture,check} = await setup(t)
  await enter()
  for (const [width,height] of [[240,270],[320,270],[320,420],[640,360],[1220,820]]) {
    await page.setViewportSize({width,height})
    await button('about').press('Enter')
    await page.keyboard.press('Tab')
    const update = button('update')
    if (!await update.evaluate(el=>el===document.activeElement)) await page.keyboard.press('Tab')
    const note = dialog.locator('#index-disclosure')
    assert.match(await note.innerText(),/4 MiB.*No model download.*No tests or device details sent/)
    assert.equal(await check.getAttribute('aria-describedby'),'index-disclosure')
    assert.equal(await update.getAttribute('aria-describedby'),'index-disclosure')
    await capture(`github-disclosure-${width}-${height}`)
    const rects = await update.evaluate(el=>{
      const d = el.closest('dialog')
      return {focused:el===document.activeElement,top:d.querySelector('.sheet-body > p:first-child').getBoundingClientRect().top,
        edge:d.querySelector('.sheet-head').getBoundingClientRect().bottom,bottom:el.getBoundingClientRect().bottom}
    })
    assert.ok(rects.focused && rects.top>=rects.edge && rects.bottom<=height-4,JSON.stringify(rects))
    await close()
  }
  assert.deepEqual(await calls('reserve_refresh'),[])
})

test('Hugging Face explains a search before any keyboard action can send it',async t=>{
  const {page,button,enter,close,dialog,calls,capture} = await setup(t)
  await enter()
  for (const [width,height] of [[240,270],[320,270],[320,420],[640,360],[1220,820]]) {
    await page.setViewportSize({width,height})
    await button('find').filter({visible:true}).first().press('Enter')
    const query = dialog.getByRole('searchbox')
    await query.focus()
    const note = dialog.locator('#hub-disclosure')
    assert.match(await note.innerText(),/Hugging Face gets your search.*1 MiB.*No model download/)
    assert.equal(await dialog.getByRole('checkbox').getAttribute('aria-describedby'),'hub-cost')
    for (const el of [query,dialog.locator('[type="submit"]'),dialog.locator('[data-publish="switch"]')]) {
      if (el!==query) await page.keyboard.press('Tab')
      assert.equal(await el.getAttribute('aria-describedby'),'hub-disclosure')
      assert.ok(await el.evaluate(target=>{
        const dialog = target.closest('dialog')
        const heading = dialog.querySelector('.sheet-head').getBoundingClientRect()
        const note = dialog.querySelector('#hub-disclosure').getBoundingClientRect()
        const box = target.getBoundingClientRect()
        return target===document.activeElement && Math.min(box.top,note.top)>=heading.bottom &&
          Math.max(box.bottom,note.bottom)<=innerHeight-4 && dialog.scrollWidth<=dialog.clientWidth
      }),`${width} × ${height} · ${await el.getAttribute('type')}`)
      if (await el.getAttribute('type')==='submit') await capture(`search-disclosure-${width}-${height}`)
    }
    await close()
  }
  assert.deepEqual(await calls('reserve_refresh'),[])
  // Opening the form reads the on-disk trend list once. Only a reserved
  // refresh can ask the publisher for data.
  assert.deepEqual(await calls('discover'),Array(5).fill({query:{kind:'trending'},refreshId:null}))
})

for (const width of [320,1220]) {
  test(`a fresh install after 90 days offers new listings before a download at ${width}px`,async t=>{
    const {page,dialog,button,action,enter,leave,close,calls,capture} = await setup(t)
    await page.setViewportSize({width,height:width===320?660:820})
    await page.evaluate(now=>{
      const {data,index} = window
      data.catalogDate = index.catalogDate = new Date(now).toISOString()
      Object.assign(data,{history:[],reviewable:{},measured:0})
      Object.assign(data.setup,{last:null,installed:false,modelBytes:data.setup.model.files[0].bytes})
      for (const row of index.rows) row.setup.last = null
    },now)
    const link = action('new-listings')
    await page.clock.setFixedTime(new Date(now+30*day))
    await enter()
    await leave()
    assert.equal(await link.count(),0)
    await page.clock.setFixedTime(new Date(now+90*day))
    await enter()
    await leave()
    const main = page.locator('.decision')
    assert.match(await main.innerText(),/List last reviewed 16 Dec 2026/)
    assert.match(await link.innerText(),/New listings on Hugging Face/)
    assert(await action('test').evaluate(el=>el.getBoundingClientRect().bottom <= innerHeight))
    assert(await link.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight && document.documentElement.scrollWidth<=innerWidth))
    assert.equal((await calls('discover')).length,0)
    await capture('older-review-home-'+width)
    await link.press('Enter')
    await dialog.getByRole('button',{name:'Show new listings'}).waitFor()
    assert.deepEqual((await calls('discover')).map(q=>[q.query.kind,q.refreshId]),[['recent',null]])
    assert.equal((await calls('reserve_refresh')).length,0)
    await capture('older-review-finder-'+width)
    await close()
    assert(await button('find').filter({visible:true}).evaluate(el=>el===document.activeElement))
    assert.equal(await page.locator('[data-index="view"][data-id="new"]').getAttribute('aria-pressed'),'true')
    await leave()
    assert(await link.isVisible())
    assert(!await page.evaluate(()=>window.commands.some(c=>['start','open_source','reserve_refresh'].includes(c.name))))
  })
}

test('a newly checked older list keeps its date and offers a direct path to the publisher and back',async t=>{
  const {page,dialog,button,action,enter,leave,active,finish,calls,capture,close} = await setup(t)
  await page.clock.setFixedTime(new Date(now+90*day))
  await page.setViewportSize({width:320,height:500})
  await enter()
  await button('about').press('Enter')
  const link = dialog.getByRole('button',{name:'New listings on Hugging Face'})
  await button('update').press('Enter')
  await active()
  assert(await link.isDisabled())
  await finish()
  await link.focus()
  await capture('older-review-checked')
  await page.keyboard.press('Enter')
  await dialog.getByRole('button',{name:'Show new listings'}).waitFor()
  assert.deepEqual((await calls('discover')).map(q=>[q.query.kind,q.refreshId]),[['recent',null]])
  assert.equal((await calls('reserve_refresh')).length,1)
  await dialog.getByRole('button',{name:'Trending models'}).press('Enter')
  await dialog.getByRole('button',{name:'Back to index'}).press('Enter')
  assert(await link.evaluate(el=>el===document.activeElement))
  assert.match(await dialog.innerText(),/Model files\s+16 Dec 2026/)
  assert.match(await dialog.innerText(),/Last successful check\s+16 Mar 2027/)
  assert.deepEqual((await calls('discover')).map(q=>[q.query.kind,q.refreshId]),
    [['recent',null],['trending',null],['trending','2']])
  await close()
  await leave()
  assert(await action('new-listings').isVisible())
  assert.equal((await calls('start')).length,0)
})

for (const state of ['reserving','checking','offline','cleared','project']) {
  test(`Back to index survives a publisher search while ${state}`,async t=>{
    const {page,button,calls,enter,dialog} = await setup(t)
    await page.setViewportSize({width:320,height:480})
    await enter()
    await button('about').press('Enter')
    await button('recent').press('Enter')
    const search = dialog.getByRole('searchbox')
    const gate = await holdNextReply(page,state==='reserving'?'reserve_refresh':'discover')
    await search.fill('qwen')
    await search.press('Enter')
    await gate.wait()
    const back = dialog.getByRole('button',{name:'Back to index'})
    if (state==='offline') {
      await gate.fail('Publisher offline.')
      await dialog.getByText(/Publisher offline/).waitFor()
    } else if (state==='project' || state==='cleared') {
      const {repo,revision,updated} = saved.data.value
      await gate.release({checkedAt:now,data:{kind:'projects',value:[{repo,revision,updated}]}})
      const model = dialog.locator('[data-publish="project"]')
      await model.waitFor()
      if (state==='project') {
        await model.press('Enter')
        await dialog.getByRole('button',{name:'Back',exact:true}).press('Enter')
        assert(await model.evaluate(el=>el===document.activeElement))
      } else {
        await search.fill('')
        await search.press('Enter')
        await dialog.locator('[data-publish="cancel"]').waitFor({state:'hidden'})
      }
    }
    await back.press('Enter')
    assert(await dialog.getByRole('heading',{name:'About this index'}).isVisible())
    if (state==='reserving' || state==='checking') {
      await gate.release()
      await page.waitForFunction(()=>window.commands.some(c=>c.name==='cancel_refresh'))
      assert.deepEqual(await calls('cancel_refresh'),[{id:'1'}])
      const sent = (await calls('discover')).filter(req=>req.refreshId)
      assert.equal(sent.length,state==='reserving'?0:1)
    }
    assert(await button('recent').evaluate(el=>el===document.activeElement))
    assert.deepEqual(await calls('start'),[])
  })
}

test('leaving Home while the list is loading cancels the route to new listings',async t=>{
  const {page,action,enter,leave,dialog,calls} = await setup(t)
  await page.clock.setFixedTime(new Date(now+90*day))
  await enter()
  await leave()
  const gate = await holdNextReply(page,'browse')
  await action('new-listings').press('Enter')
  await gate.wait()
  await action('history').press('Enter')
  await dialog.getByRole('heading',{name:'Test history'}).waitFor()
  await gate.release()
  await page.locator('.catalog').waitFor()
  assert(await dialog.getByRole('heading',{name:'Test history'}).isVisible())
  assert.deepEqual(await calls('discover'),[])
  assert.deepEqual(await calls('reserve_refresh'),[])
})

test('review additions compare the ordered files and precision, excluding personal copies',()=>{
  const before = indexFixture()
  const next = structuredClone(before)
  const row = (data,id)=>data.rows.find(r=>r.setup.model.id===id)
  row(before,q06).publisherCheckedAt = now
  row(next,q17).publisherCheckedAt = now
  const old = row(next,'q35-9').setup.model
  old.id += '-renamed'
  old.title += ' renamed'
  row(next,'q4-35').setup.model.files.reverse()
  row(next,'q25-05').setup.model.quant = 'Q8_0'
  next.directory.tools[0].name = 'New project name'
  next.directory.tools[1].id = 'renamed'
  next.directory.tools[2].repo = 'AnotherOrg/new-home'
  assert.deepEqual(additions(before,next).map(m=>m.id).sort(),['q25-05',q06,'q4-35'].sort())
  assert.deepEqual(additions(next,next),[])
})

test('the next keystroke finds a new harness without moving focus or issuing another request', async t=>{
  const {page,enter,active,finish,button,calls,capture} = await setup(t,{daily:true,tools:['aider']})
  await enter()
  await active()
  await button('section').and(page.locator('[data-id="harness"]')).press('Enter')
  const query = page.getByRole('searchbox')
  await query.fill('Aider-AI/ider')
  await query.press('Home')
  await query.evaluate(input=>{window.typing=input;input.setSelectionRange(9,9)})
  const stamp = page.locator('[data-index-date]')
  assert.match(await stamp.innerText(),/1 Oct 2026/)
  await finish()
  await page.waitForFunction(()=>!document.querySelector('[data-index-status]').textContent.includes('Checking'))
  assert.equal(await button('tool').count(),0)
  assert.match(await stamp.innerText(),/1 Oct 2026/)
  await page.keyboard.type('a')
  assert.deepEqual(await button('tool').locator('strong').allInnerTexts(),['Aider'])
  assert(await query.evaluate(el=>el===window.typing && el===document.activeElement && el.selectionStart===10 && el.selectionEnd===10))
  assert.match(await stamp.innerText(),/16 Dec 2026/)
  await page.getByText('1 match in this list.').waitFor({state:'attached'})
  await capture('daily-new-harness-fixture')
  assert.deepEqual((await calls('browse')).map(c=>c.refreshId),[null,'1'])
  assert.deepEqual(await calls('discover'),[])
})

test('a search updates the file count, dates and results together, then lists tools and files in the receipt',async t=>{
  const {page,enter,active,finish,button,calls,capture,dialog} = await setup(t,{daily:true,review:[q06],tools:['aider']})
  const count = indexFixture().rows.length
  await enter()
  await active()
  const query = page.getByRole('searchbox')
  await query.fill('Qwen3 0.')
  await finish()
  await button('about').getByText('2 added to index').waitFor()
  const summary = page.locator('.catalog-summary')
  assert((await summary.innerText()).includes((count-1)+' indexed'))
  await page.keyboard.type('6')
  assert((await summary.innerText()).includes(count+' indexed'))
  assert.deepEqual(await button('model').evaluateAll(list=>list.map(r=>r.dataset.id)),[q06])
  assert.match(await page.locator('[data-index-date]').innerText(),/16 Dec 2026/)
  await page.setViewportSize({width:320,height:560})
  await button('about').press('Enter')
  const title = dialog.locator('#added-label')
  assert.equal(await title.innerText(),'Last update added 1 file and 1 harness')
  const item = button('addition').filter({hasText:'Aider'})
  await item.focus()
  assert(await dialog.evaluate(el=>el.scrollWidth===el.clientWidth))
  await capture('daily-file-and-tool-fixture')
  await item.press('Enter')
  assert.equal(await dialog.locator('.kicker').textContent(),'Harness · Listed')
  await button('release').press('Enter')
  await dialog.locator('[data-publish="back"]').press('Enter')
  await button('listing').press('Enter')
  assert(await item.evaluate(el=>el===document.activeElement))
  assert.deepEqual((await calls('discover')).map(c=>c.refreshId),[null])
  assert.deepEqual(await calls('start'),[])
})

test('a review names new files, keeps them after an offline retry and opens an exact quote',async t=>{
  const {page,button,enter,finish,active,dialog,capture,calls} = await setup(t,{review:[q06,q17]})
  await enter()
  await button('about').press('Enter')
  const update = async error=>{
    await button('update').press('Enter')
    await active()
    await finish(error)
    await button('cancel').waitFor({state:'hidden'})
  }
  await update()
  assert.deepEqual(await button('addition').allInnerTexts(),['Qwen3 0.6B · Q8_0','Qwen3 1.7B · Q8_0'])
  assert.match(await dialog.innerText(),/Last update added 2 files/)
  assert.equal(await dialog.locator('.refresh-note').getAttribute('aria-describedby'),'added-label')
  assert.equal(await dialog.locator('#added-label').innerText(),'Last update added 2 files')
  await capture('index-additions')
  const first = button('addition').first()
  const top = (await first.boundingBox()).y
  await update('Offline.')
  assert.match(await dialog.innerText(),/Offline\./)
  assert.equal((await first.boundingBox()).y,top)
  await first.press('Enter')
  assert.match(await dialog.innerText(),/Released\s+29 Apr 2025.*GGUF repository updated\s+9 May 2025.*File index\s+16 Dec 2026/s)
  await capture('index-addition-detail')
  await dialog.getByRole('button',{name:'Back to index'}).press('Enter')
  assert(await first.evaluate(el=>el===document.activeElement))
  await page.setViewportSize({width:320,height:640})
  await first.scrollIntoViewIfNeeded()
  assert(await dialog.evaluate(el=>el.scrollWidth===el.clientWidth))
  await capture('index-additions-320')
  await button('addition').last().press('Enter')
  await button('choose').press('Enter')
  await page.locator('.decision').waitFor()
  assert.equal((await calls('home')).at(-1).choices.selected,q17)
  assert.deepEqual(await calls('start'),[])
  assert.deepEqual(await calls('discover'),[])
})

test('a longer review restores its expanded group and a second check counts only further additions',async t=>{
  const {page,button,enter,active,finish,dialog,close} = await setup(t,{daily:true,review:[q06,q17,'q35-4','q35-2']})
  await page.setViewportSize({width:320,height:420})
  await enter()
  await active()
  await finish()
  await button('about').getByText('4 added to index').waitFor()
  await button('about').press('Enter')
  await dialog.getByText('Last update added 4 files').press('Enter')
  const last = button('addition').last()
  await last.press('Enter')
  await button('listing').press('Enter')
  assert(await last.evaluate(el=>el===document.activeElement && el.closest('details').open))
  assert(await dialog.evaluate(el=>el.scrollWidth===el.clientWidth))
  await button('update').press('Enter')
  await active()
  assert(await last.evaluate(el=>el.closest('[data-index-additions]').inert))
  await finish(null,true)
  await button('cancel').waitFor({state:'hidden'})
  assert.equal(await button('addition').count(),0)
  assert.equal(await dialog.locator('.refresh-note').getAttribute('aria-describedby'),null)
  await close()
  await page.waitForFunction(()=>document.activeElement?.dataset.index==='about')
})

for (const openFirst of [false,true]) {
  test(`Find uses the pending review when opened ${openFirst?'before':'after'} daily completion`,async t=>{
    const {page,button,enter,finish,active,dialog,calls} = await setup(t,{daily:true,review:[q06]})
    await enter()
    await active()
    if (openFirst) await button('find').press('Enter')
    await finish()
    await button('about').getByText('1 added to index').waitFor()
    assert.equal(await page.locator(`main [data-index="model"][data-id="${q06}"]`).count(),0)
    if (!openFirst) await button('find').press('Enter')
    // Re-enter from the previous search page, which started with the older review.
    for (let attempt=0; attempt<2; attempt++) {
      const box = dialog.getByRole('searchbox')
      await box.fill(saved.data.value.repo)
      await box.press('Enter')
      const item = dialog.locator('.publisher-item')
      await item.locator('summary').first().press('Enter')
      assert.match(await item.innerText(),/Reviewed · Check fit/)
      if (!attempt) await dialog.locator('[data-publish="back"]').press('Enter')
    }
    await dialog.locator('[data-publish="choose"]').press('Enter')
    await page.locator('.decision').waitFor()
    assert.equal((await calls('home')).at(-1).choices.selected,q06)
    assert.deepEqual(await calls('start'),[])
  })
}

test('accepting a daily update restores the visible Find trigger in an empty New view',async t=>{
  const {page,enter,active,finish,button,dialog,close} = await setup(t,{daily:true})
  await page.clock.setFixedTime(new Date(now+200*day))
  await enter()
  await active()
  await button('view').and(page.locator('[data-id="new"]')).press('Enter')
  const trigger = page.locator('[data-index="find"]:visible')
  await trigger.focus()
  await finish()
  await button('about').getByText('GitHub checked').waitFor()
  await page.keyboard.press('Enter')
  await dialog.getByRole('searchbox').waitFor()
  await close()
  assert(await trigger.evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Tab')
  assert(await button('all').evaluate(el=>el===document.activeElement))
})

async function inspectSizes(t,changes) {
  const app = await setup(t,{daily:true,...changes})
  const {page,button,enter,dialog,active} = app
  const variants = indexFixture().rows.map(r=>r.setup.model).filter(m=>m.id.startsWith('q35-4'))
  const {repo,revision} = variants[0]
  assert.equal(variants.length,3)
  assert(variants.every(m=>m.repo===repo && m.revision===revision))
  await page.evaluate(variants=>{
    const bridge = window.__TAURI__.core
    const run = bridge.invoke
    bridge.invoke = async (name,args)=>{
      const {repo,revision,updated,license,source,architecture} = variants[0]
      if (name!=='discover' || args.query.repo!==repo) return run(name,args)
      window.commands.push({name,args})
      const available = new Set(window.index.rows.map(r=>r.setup.model.id))
      // The service returns rows in publisher order, independent of the review.
      const files = variants.map(({files,quant})=>({files,quant}))
      const choices = variants.map(({id})=>available.has(id)?{kind:'indexed',id}:{kind:'listed'})
      return {checkedAt:Date.now(),choices,
        data:{kind:'files',value:{repo,revision,updated,license,source,architecture,files}}}
    }
  },variants.reverse())
  await enter()
  await active()
  await button('model').and(page.locator('[data-id="q35-4"]')).press('Enter')
  const pub = key=>dialog.locator(`[data-publish="${key}"]`)
  const done = async()=>{
    await dialog.locator('.publisher-files').waitFor()
    await pub('cancel').waitFor({state:'hidden'})
  }
  return {...app,repo,revision,pub,done}
}

test('a newly reviewed size can be chosen from saved, pinned and latest listings',async t=>{
  const {page,button,finish,dialog,calls,capture,repo,revision,pub,done} =
    await inspectSizes(t,{review:['q35-4-q5_k_m','q35-4-q8_0']})
  await finish(null,true)
  await button('about').getByText('2 added to index').waitFor()
  await button('sizes').press('Enter')
  await done()
  assert.equal(await pub('choose').count(),3)
  assert.deepEqual(await calls('discover'),[{query:{kind:'revision',repo,revision},refreshId:null}])
  await pub('refresh').press('Enter')
  await done()
  assert.equal(await pub('choose').count(),3)
  await pub('latest').press('Enter')
  await done()
  assert.equal(await pub('choose').count(),3)
  const row = dialog.locator('.publisher-item').filter({hasText:'Q8_0'})
  await row.locator(':scope > summary').press('Enter')
  for (const compact of [false,true]) {
    if (compact) await page.setViewportSize({width:320,height:560})
    assert(await row.evaluate(el=>{
      const title = el.querySelector('summary')
      return title===document.activeElement &&
        el.querySelector('p').getBoundingClientRect().top - title.getBoundingClientRect().bottom >= 8
    }))
    await capture(compact?'daily-review-sizes-320-fixture':'daily-review-sizes-fixture')
  }
  await row.locator('[data-publish="choose"]').press('Enter')
  await page.locator('.decision').waitFor()
  assert.equal((await calls('home')).at(-1).choices.selected,'q35-4-q8_0')
  assert.deepEqual(await calls('start'),[])
})

test('a withdrawn size cannot reappear on Back from the updated review',async t=>{
  const {page,button,finish,dialog,calls,capture,pub,done,close} = await inspectSizes(t,{withdraw:['q35-4']})
  await button('sizes').press('Enter')
  await done()
  assert.equal(await pub('choose').count(),3)
  await pub('refresh').press('Enter')
  assert.equal((await calls('cancel_refresh')).length,1)
  await finish(null,true)
  await done()
  assert.equal(await pub('choose').count(),2)
  assert.equal(await dialog.locator('.publisher-item').filter({hasText:'Q4_K_M'}).locator('button').count(),0)
  await pub('back').press('Enter')
  assert.equal(await button('choose').count(),0)
  assert.match(await dialog.innerText(),/no longer includes/i)
  await capture('daily-review-withdrawn-fixture')
  await close()
  assert(await page.getByRole('searchbox').evaluate(el=>el===document.activeElement))
  assert.deepEqual(await calls('start'),[])
})

async function submitFiles({button,dialog}) {
  await button('find').press('Enter')
  const box = dialog.getByRole('searchbox')
  await box.fill(saved.data.value.repo)
  await box.press('Enter')
}

for (const withdrawn of [false,true]) {
  test(`a review saved just before cancellation ${withdrawn?'withdraws a saved choice offline':'enables the fresh file'}`,async t=>{
    const app = await setup(t,{daily:true,...(withdrawn ? {withdraw:[q06]} : {review:[q06]})})
    const {page,enter,active,finish,dialog,calls} = app
    await enter()
    await active()
    if (withdrawn) await page.evaluate(()=>{window.offline=true})
    await submitFiles(app)
    assert.deepEqual(await calls('cancel_refresh'),[{id:'1'}])
    assert.equal((await calls('reserve_refresh')).length,1)
    // The native reader has committed the review, but its reply was still in flight.
    await finish()
    await dialog.locator('[data-publish=cancel]').waitFor({state:'hidden'})
    const row = dialog.locator('.publisher-item')
    await row.locator('summary').first().press('Enter')
    const choose = row.locator('[data-publish=choose]')
    if (withdrawn) {
      assert.match(await dialog.innerText(),/Hugging Face offline/)
      assert.match(await dialog.innerText(),/Gauge can’t test this file yet/)
      assert.match(await row.innerText(),/Est\. .*GiB RAM/)
      assert.doesNotMatch(await row.innerText(),/Reviewed · Check fit/)
      assert.equal(await choose.count(),0)
      assert.equal(await page.locator(`main [data-index=model][data-id="${q06}"]`).count(),0)
    } else {
      assert.match(await row.innerText(),/Reviewed · Check fit/)
      await choose.press('Enter')
      await page.locator('.decision').waitFor()
      assert.equal((await calls('home')).at(-1).choices.selected,q06)
    }
    assert.deepEqual((await calls('browse')).map(c=>c.refreshId),[null,'1'])
    assert.deepEqual((await calls('discover')).filter(c=>c.refreshId),[
      {query:{kind:'files',repo:saved.data.value.repo},refreshId:'2'},
    ])
    assert.deepEqual(await calls('start'),[])
  })
}

for (const dismiss of [false,true]) {
  test(`${dismiss?'closing Find':'going back'} abandons the waiting lookup without losing the committed review`,async t=>{
    const app = await setup(t,{daily:true,review:[q06]})
    const {page,enter,active,finish,button,dialog,calls,close} = app
    await enter()
    await active()
    await submitFiles(app)
    if (dismiss) await close()
    else await dialog.locator('[data-publish=back]').press('Enter')
    await finish()
    await button('about').getByText('1 added to index').waitFor()
    assert.equal((await calls('reserve_refresh')).length,1)
    assert.deepEqual((await calls('discover')).filter(c=>c.refreshId),[])
    if (dismiss) {
      assert(await dialog.isHidden())
      await button('find').press('Enter')
    }
    const box = dialog.getByRole('searchbox')
    if (!dismiss) assert.equal(await box.inputValue(),saved.data.value.repo)
    await box.fill(saved.data.value.repo)
    const savedRead = await holdNextReply(page,'discover')
    await box.press('Enter')
    await savedRead.wait()
    const item = dialog.locator('.publisher-item')
    await item.getByText(/Reviewed · Check fit/).waitFor()
    await savedRead.fail('Delayed read failed.')
    await page.evaluate(()=>new Promise(requestAnimationFrame))
    assert.doesNotMatch(await dialog.innerText(),/Delayed read failed/)
    assert.match(await item.innerText(),/Reviewed · Check fit/)
    assert.equal((await calls('discover')).filter(c=>c.refreshId).length,1)
    assert.deepEqual(await calls('start'),[])
  })
}

for (const hold of [false,true]) {
  test(`both opted-in checks finish when Find opens during the index ${hold?'reservation':'read'}`,async t=>{
    const {page,enter,active,finish,button,dialog,calls} = await setup(t,{daily:true,holdHub:true,hold,review:[q06]})
    await enter()
    if (hold) await page.waitForFunction(()=>!!window.grant)
    else await active()
    await button('find').press('Enter')
    const project = dialog.locator('[data-publish=project]')
    const original = await project.innerText()
    assert(await dialog.getByRole('searchbox').isEnabled())
    assert.equal(await page.evaluate(()=>localStorage.getItem('hubAttempt')),null)
    assert.equal((await calls('reserve_refresh')).length,1)
    assert.doesNotMatch(original,/In\sGauge/)
    if (hold) {
      await page.evaluate(()=>window.grant())
      await active()
    }
    assert.deepEqual(await calls('cancel_refresh'),[])
    await finish()
    await page.waitForFunction(()=>!!window.releaseHub)
    await page.evaluate(()=>window.releaseHub())
    await dialog.locator('[data-publish=cancel]').waitFor({state:'hidden'})
    assert.equal(await project.innerText(),original)
    await dialog.getByRole('button',{name:'Show updated list'}).press('Enter')
    assert.match(await project.innerText(),/In\sGauge/)
    assert.deepEqual((await calls('browse')).map(c=>c.refreshId),[null,'1'])
    assert.deepEqual((await calls('discover')).map(c=>c.refreshId),[null,'2'])
    assert.deepEqual(await calls('cancel_refresh'),[])
    assert.deepEqual(await calls('start'),[])
  })
}

test('a typed search takes priority over a queued daily list and stays private',async t=>{
  const {page,enter,active,finish,button,dialog,calls} = await setup(t,{daily:true,holdHub:true})
  await enter()
  await active()
  await button('find').press('Enter')
  await dialog.locator('[data-publish=project]').waitFor()
  const search = dialog.getByRole('searchbox')
  await search.fill('keep this here')
  await finish()
  await button('about').getByText('GitHub checked').waitFor()
  assert.equal(await search.inputValue(),'keep this here')
  assert.deepEqual((await calls('discover')).map(c=>c.refreshId),[null])
  assert.equal((await calls('reserve_refresh')).length,1)
  assert.equal(await page.evaluate(()=>localStorage.getItem('hubAttempt')),null)
})

for (const daily of [true,false]) {
  test(`a late history import leaves the ${daily?'daily':'manual'} check usable until dismissal`,async t=>{
    const {enter,pendingImport,button,active,finish,dialog,calls,close} = await setup(t,{daily})
    await enter()
    const imported = await pendingImport()
    await button('about').press('Enter')
    if (!daily) await button('update').press('Enter')
    await active()
    await imported.release()
    await finish('Offline.')
    assert.deepEqual(await calls('cancel_refresh'),[])
    await dialog.getByText(/Offline\..*still browse/).waitFor()
    assert(await button('update').isEnabled())
    assert(await button('cancel').isHidden())
    assert.deepEqual((await calls('browse')).map(a=>a.refreshId),[null,'1'])
    await close()
    await button('about').waitFor()
    assert.deepEqual((await calls('browse')).map(a=>a.refreshId),[null,'1',null])
    assert.deepEqual(await calls('start'),[])
  })
}

for (const missing of [true,false]) {
  test(`a late import cannot replace an open file when the next quote ${missing?'fails':'names a different file'}`,async t=>{
    const {page,action,enter,pendingImport,button,active,finish,calls} = await setup(t,{daily:true})
    await enter()
    await active()
    const imported = await pendingImport()
    const old = 'q35-9-q5_k_m'
    await page.locator(`main [data-index=model][data-id="${old}"]`).press('Enter')
    await page.evaluate(id=>{window.index.rows=window.index.rows.filter(r=>r.setup.model.id!==id)},old)
    await finish()
    await button('about').getByText('GitHub checked').waitFor()
    await imported.release()
    const quote = await holdNextReply(page,'home')
    await button('choose').press('Enter')
    await quote.wait()
    assert.equal((await calls('home')).at(-1).choices.selected,old)
    // A rejected quote and a quote for a replacement file both require a fresh choice.
    if (missing) await quote.fail('This file is absent from the current catalog.')
    else await quote.release()
    await page.getByRole('heading',{name:missing?'Could not check this file':'File changed'}).waitFor()
    await action(missing?'reset':'home').press('Enter')
    await page.locator('.decision').waitFor()
    assert.equal((await calls('home')).at(-1).choices.selected,null)
    assert.deepEqual(await calls('start'),[])
  })
}

test('index consent starts after the next local list and a background reply never moves a row under the pointer',async t=>{
  const {page,enter,leave,button,check,calls,close,active,finish,capture,dialog} = await setup(t)
  await enter()
  await button('about').press('Enter')
  assert(!(await check.isChecked()))
  await check.press('Space')
  assert(await check.isChecked())
  assert.deepEqual(await calls('reserve_refresh'),[])
  await close()
  await leave()
  await enter()
  await active()
  const search = page.getByRole('searchbox')
  await search.fill('Qwen')
  const results = page.locator('[data-index="model"]')
  const ids = ()=>results.evaluateAll(rows=>rows.map(row=>row.dataset.id))
  const first = await ids()
  assert(first.length>2)
  await capture('daily-check-progress')
  await finish(null,true)
  await button('about').getByText('GitHub checked').waitFor()
  assert.deepEqual(await ids(),first)
  assert(await search.evaluate(el=>el===document.activeElement))
  await capture('daily-check-ready')
  await button('about').press('Enter')
  assert.match(await dialog.innerText(),/Index and activity checked\. Showing earlier rig reports\..*16 Dec 2026.*GMT-5/s)
  assert(await check.isChecked())
  await capture('daily-check-received')
  await close()
  assert.deepEqual(await ids(),[first[0],...first.slice(1).reverse()])
  assert.equal(await search.inputValue(),'Qwen')
  assert.deepEqual((await calls('browse')).map(a=>a.refreshId),[null,null,'1'])
  assert.deepEqual(await calls('discover'),[])
  assert.deepEqual(await calls('start'),[])
  await leave()
  await enter()
  assert.equal((await calls('reserve_refresh')).length,1)
  await button('about').press('Enter')
  await check.uncheck()
  await close()
  await leave()
  await page.clock.setFixedTime(new Date(now+2*day))
  await enter()
  assert.equal((await calls('reserve_refresh')).length,1)
})

test('dismissing file details leaves the scheduled index check alone in either completion order',async t=>{
  const {page,enter,leave,active,finish,dialog,close,button,calls} = await setup(t,{daily:true})
  for (const closeFirst of [true,false]) {
    await enter()
    await active()
    await button('model').first().press('Enter')
    const title = await dialog.locator('h2').innerText()
    if (closeFirst) {
      await close()
      assert.deepEqual(await calls('cancel_refresh'),[])
    }
    await finish(null,true)
    await button('about').getByText('GitHub checked').waitFor()
    if (!closeFirst) {
      assert.equal(await dialog.locator('h2').innerText(),title)
      await close()
    }
    await button('about').press('Enter')
    assert.match(await dialog.innerText(),closeFirst ? /Index and activity checked/ : /Only past activity is available/)
    await close()
    await leave()
    await page.clock.setFixedTime(new Date(now+2*day))
  }
  assert.deepEqual(await calls('cancel_refresh'),[])
  assert.deepEqual((await calls('browse')).map(a=>a.refreshId),[null,'1',null,'2'])
})

test('a second manual check waits for an earlier stop and ignores its late result',async t=>{
  const {page,enter,active,finish,dialog,close,button,calls} = await setup(t)
  await enter()
  await button('about').press('Enter')
  await button('update').press('Enter')
  await active()
  await close()
  await page.waitForFunction(()=>window.commands.some(c=>c.name==='cancel_refresh'))
  await button('about').press('Enter')
  await button('update').press('Enter')
  assert.equal((await calls('reserve_refresh')).length,1)
  await finish('Old message')
  await active()
  assert.equal((await calls('reserve_refresh')).length,2)
  assert.doesNotMatch(await dialog.innerText(),/Old message|already updating/)
  await finish()
  assert.match(await dialog.innerText(),/Index and activity checked/)
  assert.deepEqual(await calls('cancel_refresh'),[{id:'1'}])
})

test('a successful manual or CLI index check suppresses the next daily request for 24 hours',async t=>{
  const {page,enter,leave,active,finish,calls,button,dialog,capture,close} = await setup(t,{daily:true,checkedAt:now-day+1})
  await enter()
  assert.deepEqual(await calls('reserve_refresh'),[])
  await button('about').press('Enter')
  assert.equal(await dialog.locator('[data-daily-reminder]').count(),0)
  await close()
  await leave()
  await page.clock.setFixedTime(new Date(now+1))
  await enter()
  await active()
  await finish('Could not reach GitHub.')
  assert.match(await button('about').innerText(),/GitHub check failed/)
  await button('about').press('Enter')
  assert.match(await page.getByRole('dialog').innerText(),/Could not reach GitHub.*still browse/s)
  await close()
  await leave()
  await page.clock.setFixedTime(new Date(now+3_600_000))
  await enter()
  assert.equal((await calls('reserve_refresh')).length,1)
  await button('about').press('Enter')
  const hint = dialog.locator('[data-daily-reminder]')
  assert.match(await hint.innerText(),/No update saved.*reopen Explore.*17 Dec 2026/)
  assert.match(await dialog.innerText(),/Last successful check/)
  await capture('daily-index-reopen-fixture')
  await button('update').press('Enter')
  await active()
  assert.equal(await hint.count(),0)
  await finish()
  await close()
  await leave()
  await enter()
  await button('about').press('Enter')
  assert.equal(await hint.count(),0)
  assert.deepEqual((await calls('browse')).filter(c=>c.refreshId).map(c=>c.refreshId),['1','2'])
})

test('turning daily checks off before GitHub is contacted releases the reservation and leaves no request',async t=>{
  const {page,enter,button,calls,check,dialog,capture} = await setup(t,{daily:true,hold:true})
  await enter()
  await page.waitForFunction(()=>!!window.grant)
  await button('about').press('Enter')
  await page.setViewportSize({width:320,height:640})
  assert(await button('cancel').isVisible())
  const update = dialog.getByRole('button',{name:'Check GitHub',exact:true})
  const size = await update.boundingBox()
  assert.equal(size.height,48)
  await capture('daily-check-cancel-320')
  await check.press('Space')
  await page.evaluate(()=>window.grant())
  await dialog.getByText(/before contacting GitHub/).waitFor()
  assert.deepEqual(await update.boundingBox(),size)
  assert.match(await button('about').innerText(),/Check cancelled/)
  assert(!(await check.isChecked()))
  assert.deepEqual(await calls('cancel_refresh'),[{id:'1'}])
  assert.deepEqual((await calls('browse')).map(a=>a.refreshId),[null])
  assert.equal(await page.evaluate(()=>localStorage.getItem('indexDaily')),null)
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
})

test('leaving a pending daily check cannot repaint Home or reopen Explore',async t=>{
  const {page,enter,leave,calls,active,finish} = await setup(t,{daily:true})
  await enter()
  await active()
  await leave()
  await finish(null,true)
  assert(await page.locator('.decision').isVisible())
  assert.deepEqual(await calls('cancel_refresh'),[{id:'1'}])
  assert.equal(await page.locator('.catalog').count(),0)
  assert.deepEqual(await calls('start'),[])
})

test('daily checks pause when the profile cannot record a time and manual access still works',async t=>{
  const {enter,button,calls,dialog,check,close,active,finish,capture} = await setup(t,{daily:true,refuse:true})
  await enter()
  await button('about').press('Enter')
  assert.match(await dialog.innerText(),/Daily checks paused/)
  assert(await check.isChecked())
  assert.deepEqual(await calls('reserve_refresh'),[])
  await capture('daily-check-storage')
  await check.press('Space')
  await check.press('Space')
  assert(!(await check.isChecked()))
  await close()
  await button('about').press('Enter')
  assert.equal(await dialog.locator('[data-preference]').innerText(),'Gauge couldn’t save your preference for the GitHub index. Daily checks are off in this window.')
  await button('update').press('Enter')
  await active()
  await finish()
  assert.equal((await calls('reserve_refresh')).length,1)
})

test('a publisher request waits for the cancelled GitHub reader to release the native slot',async t=>{
  const {page,enter,button,calls,dialog,active,finish} = await setup(t,{daily:true})
  await enter()
  await active()
  await button('find').press('Enter')
  await dialog.getByRole('button',{name:'Show trending models'}).press('Enter')
  assert.deepEqual(await calls('cancel_refresh'),[{id:'1'}])
  assert.equal((await calls('reserve_refresh')).length,1)
  await finish('Update cancelled.')
  await dialog.getByText('Hugging Face didn’t return a listing.',{exact:true}).waitFor()
  assert.deepEqual((await calls('discover')).map(c=>c.refreshId),[null,'2'])
  assert.deepEqual(await calls('start'),[])
  assert.equal(await page.locator('.refresh-note').count(),0)
})

test('a GitHub check waits for a cancelled Hugging Face read even after leaving Explore',async t=>{
  const {page,enter,leave,active,finish,button,calls,dialog,close} = await setup(t,{holdHub:true})
  await enter()
  await button('find').press('Enter')
  await active()
  await close()
  await leave()
  await enter()
  await button('about').press('Enter')
  await button('update').press('Enter')
  await button('cancel').waitFor()
  assert.deepEqual(await calls('cancel_refresh'),[{id:'1'}])
  assert.equal((await calls('reserve_refresh')).length,1)
  await page.evaluate(()=>window.releaseHub())
  await active()
  assert.deepEqual((await calls('browse')).map(c=>c.refreshId),[null,null,'2'])
  await finish()
  assert.match(await dialog.innerText(),/Index and activity checked/)
  assert.doesNotMatch(await dialog.innerText(),/No publisher response|didn’t return a listing|already updating/)
})

test('a daily response keeps the active preference and scroll position and returns focus after dismissal',async t=>{
  const {page,enter,leave,active,finish,button,dialog,close,check} = await setup(t,{daily:true})
  for (const [width,height,error] of [[320,420,null],[1220,820,'Offline.']]) {
    await page.setViewportSize({width,height})
    await enter()
    await active()
    await button('about').press('Enter')
    await check.focus()
    await dialog.evaluate(el=>{el.scrollTop=120})
    const top = await dialog.evaluate(el=>el.scrollTop)
    assert(top>0)
    await finish(error,true)
    await dialog.getByText(error ? /Offline/ : /Index and activity checked/).first().waitFor()
    assert(await check.evaluate(el=>el===document.activeElement))
    assert.equal(await dialog.evaluate(el=>el.scrollTop),top)
    await close()
    await page.waitForFunction(()=>document.activeElement?.dataset.index==='about')
    await leave()
    await page.clock.setFixedTime(new Date(now+2*day))
  }
})

test('a late click on Cancel cannot trigger another check when the result wins',async t=>{
  const {page,enter,active,finish,button,dialog,calls} = await setup(t)
  await enter()
  for (const [width,height] of [[320,220],[320,420],[1220,820]]) {
    await page.setViewportSize({width,height})
    if (!await dialog.isVisible()) await button('about').press('Enter')
    await button('update').press('Enter')
    await active()
    const count = (await calls('reserve_refresh')).length
    const box = await button('cancel').boundingBox()
    const x=box.x+box.width/2, y=box.y+box.height/2
    assert(await page.evaluate(([x,y])=>document.elementFromPoint(x,y)?.dataset.index==='cancel',[x,y]))
    await page.mouse.move(x,y)
    const error = height===220 ? 'Could not contact GitHub. Check your connection or proxy.' : null
    await finish(error)
    await button('cancel').waitFor({state:'hidden'})
    const enabled = await button('update').boundingBox()
    assert(enabled.x+enabled.width < box.x)
    await page.mouse.click(x,y)
    assert.equal((await calls('reserve_refresh')).length,count)
    assert.equal(await page.evaluate(()=>localStorage.getItem('indexDaily')),null)
    assert.match(await dialog.innerText(),error ? /Could not contact GitHub/ : /Index and activity checked/)
  }
})

test('a short window reveals a manual update outcome only if the reader stayed on that action',async t=>{
  const {page,enter,active,finish,button,dialog,check,capture} = await setup(t)
  await page.setViewportSize({width:320,height:380})
  await enter()
  await button('about').press('Enter')
  const note = dialog.locator('.refresh-note')
  for (const stop of [false,true]) {
    await dialog.evaluate(el=>{el.scrollTop=0})
    await button('update').press('Enter')
    await active()
    assert(await note.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight))
    assert(await button('cancel').evaluate(el=>el===document.activeElement &&
      el.getBoundingClientRect().top>=document.querySelector('.sheet-head').getBoundingClientRect().bottom))
    if (stop) {
      await button('cancel').press('Enter')
      await note.filter({hasText:'Stopping'}).waitFor()
    }
    await finish(stop ? 'Check cancelled.' : 'Could not contact GitHub. Check your connection or proxy.')
    await note.filter({hasText:/browse your local copy/}).waitFor()
    assert(await note.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().bottom<=innerHeight &&
      el.getBoundingClientRect().top>=document.querySelector('.sheet-head').getBoundingClientRect().bottom))
    await capture(stop?'index-stop-short-fixture':'index-offline-short-fixture')
  }
  await button('update').press('Enter')
  await active()
  await check.focus()
  await dialog.evaluate(el=>{el.scrollTop=0})
  await finish('Offline.')
  await note.filter({hasText:'Offline.'}).waitFor()
  assert(await check.evaluate(el=>el===document.activeElement))
  assert.equal(await dialog.evaluate(el=>el.scrollTop),0)
  // When both cannot fit, keep the focused Cancel control in reach.
  await page.setViewportSize({width:320,height:260})
  await button('update').press('Enter')
  await active()
  assert(await button('cancel').evaluate(el=>el===document.activeElement && el.getBoundingClientRect().bottom<=innerHeight &&
    el.getBoundingClientRect().top>=document.querySelector('.sheet-head').getBoundingClientRect().bottom))
  await finish()
})

test('a mismatched update keeps the selected task and the last reviewed files in reach',async t=>{
  const {page,enter,active,finish,button,dialog,capture,close,calls} = await setup(t,{review:[q06]})
  await page.setViewportSize({width:320,height:380})
  await enter()
  const task=page.getByLabel('Task')
  await task.selectOption('math')
  await button('about').press('Enter')
  const prior=await dialog.locator('[data-index-dates]').innerText()
  const reply=await holdNextReply(page,'browse')
  await button('update').press('Space')
  await active()
  await finish()
  await reply.wait()
  const other=indexFixture()
  other.choices.level='json'
  await reply.release(other)
  const note=dialog.locator('.refresh-note[data-failed]')
  assert.equal(await note.innerText(),'The index used a different test. Your selection is Arithmetic. You can still browse your local copy.')
  assert(await note.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().bottom<=innerHeight))
  assert.equal(await dialog.locator('[data-index-dates]').innerText(),prior)
  assert.equal(await button('addition').count(),0)
  await capture('index-task-mismatch-320')
  await close()
  assert.equal(await task.inputValue(),'math')
  assert.equal(await page.locator(`[data-index="model"][data-id="${q06}"]`).count(),0)
  assert.deepEqual(await calls('start'),[])
})

test('a failed retry reports the latest outcome without discarding the preceding success',async t=>{
  const {page,enter,active,finish,button,dialog,close} = await setup(t)
  await enter()
  await button('about').press('Enter')
  await button('update').press('Enter')
  await active()
  await finish(null,true)
  await dialog.getByText(/Index and activity checked/).waitFor()
  const dates = dialog.locator('[data-index-dates]')
  const top = (await dates.boundingBox()).y
  await button('update').press('Enter')
  await active()
  assert.equal((await dates.boundingBox()).y,top)
  await finish('Could not connect.')
  await dialog.getByText(/Could not connect/).waitFor()
  assert.equal((await dates.boundingBox()).y,top)
  assert(await dialog.locator('.refresh-note[data-failed]').isVisible())
  assert.match(await button('about').innerText(),/GitHub check failed/)
  assert.match(await dialog.innerText(),/Last successful check.*16 Dec 2026/s)
  await close()
  assert(await button('about').evaluate(el=>el===document.activeElement))
  await button('about').press('Enter')
  assert.match(await dialog.innerText(),/Could not connect.*Last successful check.*16 Dec 2026/s)
  await dialog.locator('[data-index-revision] summary').press('Enter')
  assert.equal(await page.locator('[data-index-revision] .hash').innerText(),'c'.repeat(40))
})

for (const [feed,width,height,result] of [
  ['recent',390,844,'changed'], ['trending',390,844,'same'],
  ['recent',320,640,'redirect'], ['trending',1220,820,'timeout'],
]) {
  test(`a queued ${feed} check keeps the same repository under a stationary pointer · ${width} · ${result}`,async t=>{
    const {page,dialog,button,calls,enter,active,finish,capture} = await setup(t,{daily:true})
    await page.setViewportSize({width,height})
    await page.evaluate(feed=>localStorage.setItem(feed==='recent'?'hubRecentDaily':'hubDaily','yes'),feed)
    await enter()
    await active()
    await page.locator(`[data-index=view][data-id=${feed==='recent'?'new':'hot'}]`).press('Enter')
    const savedList = await holdNextReply(page,'discover')
    await button('find').filter({visible:true}).press('Enter')
    await savedList.wait()
    const value = Array.from({length:9},(_,i)=>({
      repo:'Fixture/Model-'+(i+1),revision:'a'.repeat(40),created:'2026-11-20T00:00:00Z',updated:'2026-12-10T00:00:00Z',
    }))
    const data = {kind:'projects',value}
    await savedList.release({checkedAt:now-2*day,data})
    const second = dialog.locator('[data-publish=project]').nth(1)
    await second.focus()
    await second.scrollIntoViewIfNeeded()
    const original = await second.elementHandle()
    const box = await second.locator('strong').boundingBox()
    const results = dialog.locator('.publisher-results')
    const top = (await results.boundingBox()).y
    const point = [Math.round(box.x+box.width/2),Math.round(box.y+box.height/2)]
    await page.mouse.move(...point)
    const check = async()=>{
      assert.equal((await results.boundingBox()).y,top)
      assert.deepEqual(await second.locator('strong').boundingBox(),box)
      assert(await original.evaluate((el,[x,y])=>el===document.activeElement && el.contains(document.elementFromPoint(x,y)),point))
    }
    await check()
    const reply = await holdNextReply(page,'discover')
    await finish()
    await reply.wait()
    await check()
    const status = dialog.locator('.publisher-status [role=status]')
    assert.match(await status.innerText(),/Checking Hugging Face/)
    if (result==='redirect') await reply.fail('Hugging Face redirected this request. Check the repository spelling and capitalization, or search by model name.')
    else if (result==='timeout') await reply.fail('Hugging Face timed out. Check your connection or proxy.')
    else {
      if (result==='changed') value.reverse()
      await reply.release({checkedAt:now,data})
    }
    await dialog.locator('[data-publish=cancel]').waitFor({state:'hidden'})
    await check()
    const outcome = result==='changed' ? /Showing the previous/ : result==='same' ? /No changes/ : /Showing the last successful check/
    assert.match(await status.innerText(),outcome)
    assert(await dialog.locator('.publisher-status').evaluate(el=>el.scrollHeight<=el.clientHeight))
    await capture('publisher-queued-'+result)
    await page.mouse.click(...point)
    await dialog.locator('.publisher-title').filter({hasText:'Fixture/Model-2'}).waitFor()
    await dialog.locator('[data-publish=back]').press('Enter')
    assert(await second.evaluate(el=>el===document.activeElement))
    assert.deepEqual((await calls('discover')).filter(c=>c.refreshId).map(c=>c.query),[
      {kind:feed},{kind:'files',repo:'Fixture/Model-2'},
    ])
  })
}
