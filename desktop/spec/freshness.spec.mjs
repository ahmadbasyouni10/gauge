import assert from 'node:assert/strict'
import { test } from 'node:test'
import { open } from './browser.mjs'
import { indexFixture } from './catalog-fixture.mjs'
import { browser } from './suite.mjs'

// 15 June UTC is still the 14th in the browser’s New York time zone.
const june = '2027-06-15T00:05:00Z'
const source = (index,id) => index.rows.find(r=>r.setup.model.id===id).setup.model.source

async function visit(t,index,now=june) {
  const ui = await open(browser,{index})
  t.after(ui.close)
  const {page,action} = ui
  await page.clock.setFixedTime(new Date(now))
  await action('explore').press('Enter')
  await page.locator('.catalog').waitFor()
  const view = id => page.locator(`[data-index="view"][data-id="${id}"]`).press('Enter')
  const ids = () => page.locator('.catalog-row').evaluateAll(rows=>rows.map(row=>row.dataset.id))
  const why = () => page.locator('.catalog-why').innerText()
  const empty = () => page.locator('.catalog-empty').innerText()
  const offline = async () => assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>
    ['discover','reserve_refresh','open_source','start'].includes(c.name) || c.name==='browse' && c.args.refreshId)),[])
  return {...ui,view,ids,why,empty,offline}
}

function releases(reviewed,dates) {
  const index = indexFixture()
  index.families.asOf = reviewed
  for (const family of index.families.families) family.released = null
  for (const [id,date] of Object.entries(dates))
    index.families.families.find(f=>f.source===source(index,id)).released = date
  return index
}

async function nearbyActions(page) {
  const empty = page.locator('.catalog-empty')
  const find = empty.getByRole('button',{name:'Find on Hugging Face'})
  const all = empty.getByRole('button',{name:'Browse all files'})
  const primary = empty.locator('.primary')
  assert.equal(await primary.count(),1)
  assert.equal(await page.getByRole('button',{name:'Find on Hugging Face'}).count(),1)
  assert.equal(await find.getAttribute('aria-haspopup'),'dialog')
  for (const control of [find,all,primary]) assert(await control.evaluate(el=>{
    const r = el.getBoundingClientRect()
    return r.height>=24 && r.width>=24 && r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight
  }))
}

test('a June check of unchanged December notes cannot make a December release new again',async t=>{
  const index = releases('2026-12-15T12:00:00Z',{'q4-35':'2026-12-04T00:00:00Z'})
  index.catalogDate = index.families.asOf
  index.cache.checkedAt = Date.parse(june)
  const {page,capture,view,ids,why,empty,offline} = await visit(t,index)
  await view('new')
  assert.deepEqual(await ids(),[])
  assert.match(await why(),/90 days.*18 Mar 2027 to 15 Jun 2027 UTC.*15 Dec 2026/s)
  assert.match(await empty(),/No models reviewed in this period/)
  await capture('dormant-new-fixture')
  await page.setViewportSize({width:320,height:640})
  await nearbyActions(page)
  await capture('dormant-new-narrow-fixture')
  await page.locator('[data-index="all"]').press('Enter')
  assert((await ids()).includes('q4-35'))
  assert(await page.getByLabel('Conversation length').isVisible())
  await offline()
})

test('a day missing likes keeps one named earlier week, while stars stay current',async t=>{
  const index = indexFixture()
  index.trends = {captures:6,since:'2027-06-08',through:'2027-06-15',likes:{},
    stars:{'Aider-AI/aider':{from:2,to:3}},
    earlierLikes:{since:'2027-06-06',through:'2027-06-13',changes:{
      [source(index,'q35-4')]:{from:8,to:18},[source(index,'q35-9')]:{from:2,to:4}}},
    earlierStars:{since:'2027-06-06',through:'2027-06-13',changes:{'Aider-AI/aider':{from:2,to:42}}}}
  const {page,view,ids,why,capture,offline} = await visit(t,index)
  await view('hot')
  assert.deepEqual(await ids(),['q35-4','q35-9'])
  assert.match(await why(),/Earlier week.*likes.*6 Jun 2027 to 13 Jun 2027 UTC.*ending 15 Jun 2027/s)
  assert.match(await page.locator('.reading').first().innerText(),/\+10/)
  await capture('earlier-week-fixture')
  await page.setViewportSize({width:320,height:640})
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await capture('earlier-week-narrow-fixture')
  await page.getByRole('combobox',{name:'Explore section'}).selectOption('harness')
  await view('hot')
  assert.deepEqual(await ids(),['aider'])
  assert.match(await why(),/GitHub stars.*8 Jun 2027 to 15 Jun 2027 UTC/)
  assert.doesNotMatch(await why(),/Earlier|Hugging Face|Historical/)
  assert.match(await page.locator('.reading').innerText(),/^\+1 star$/)
  await offline()
})

test('flat readings beat earlier increases and a repository in another section proves nothing here',async t=>{
  const index = indexFixture()
  const key = source(index,'q35-4')
  index.trends = {captures:4,since:'2027-06-08',through:'2027-06-15',
    likes:{[key]:{from:8,to:8}}, stars:{'Aider-AI/aider':{from:5,to:4}},
    earlierLikes:{since:'2027-06-06',through:'2027-06-13',changes:{[key]:{from:3,to:12}}}}
  const {page,view,ids,why,empty,capture,offline} = await visit(t,index)
  await view('hot')
  assert.deepEqual(await ids(),[])
  assert.match(await why(),/8 Jun 2027 to 15 Jun 2027 UTC/)
  assert.match(await empty(),/No gain in likes/)
  await page.locator('[data-index="section"][data-id="runtime"]').press('Enter')
  await view('hot')
  assert.match(await empty(),/No paired star counts/)
  assert.match(await why(),/Hot compares GitHub stars seven days apart/)
  assert.doesNotMatch(await why(),/Gains in GitHub stars/)
  assert.doesNotMatch(await empty(),/No gain in (likes|stars)|No recorded gains/)
  await capture('missing-tool-week-fixture')
  await page.locator('[data-index="counts"]').press('Enter')
  assert.match(await page.getByRole('dialog').innerText(),/4 MiB/)
  await offline()
})

test('a fallback must be a whole earlier week with dates that exist',async t=>{
  const index = indexFixture()
  const changes = {[source(index,'q35-4')]:{from:1,to:10}}
  index.trends = {captures:4,since:null,through:'2027-06-14',likes:{},stars:{},
    earlierLikes:{since:'2027-06-08',through:'2027-06-15',changes},
    earlierStars:{since:'2027-02-29',through:'2027-03-08',changes:{'Aider-AI/aider':{from:2,to:3}}}}
  const {page,view,ids,why,empty,offline} = await visit(t,index)
  await view('hot')
  assert.deepEqual(await ids(),[])
  assert.match(await empty(),/Missing the earlier reading/)
  await page.locator('[data-index="section"][data-id="harness"]').click()
  await view('hot')
  assert.deepEqual(await ids(),[])
  assert.doesNotMatch(await why(),/Earlier week/)
  await offline()
})

test('a night left on New advances rows and dates without replacing the search input',async t=>{
  const index = releases('2027-06-15T12:00:00Z',{
    'q35-2':'2027-03-18T02:00:00Z','q35-4':'2027-03-19T13:55:00Z',
  })
  const {page,view,why,ids,offline} = await visit(t,index,'2027-06-15T23:59:59Z')
  await view('new')
  assert.deepEqual(await ids(),['q35-4','q35-2'])
  const input = page.getByRole('searchbox')
  await input.fill('Qwe')
  await page.clock.setFixedTime(new Date('2027-06-16T00:00:01Z'))
  await input.press('n')
  assert.deepEqual(await ids(),['q35-4'])
  assert.match(await why(),/19 Mar 2027 to 16 Jun 2027 UTC.*15 Jun 2027/s)
  assert.equal(await input.inputValue(),'Qwen')
  assert(await input.evaluate(el=>el===document.activeElement && el.selectionStart===4))
  await page.clock.setFixedTime(new Date('2027-06-17T00:00:01Z'))
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')))
  assert.deepEqual(await ids(),[])
  assert.match(await why(),/20 Mar 2027 to 17 Jun 2027 UTC/)
  assert(await input.evaluate(el=>el===document.activeElement))
  await offline()
})

test('a visible Hot tab ages automatically without losing the focused row',async t=>{
  const index = indexFixture()
  index.trends = {captures:2,since:'2027-06-07',through:'2027-06-14',
    likes:{[source(index,'q35-4')]:{from:8,to:9}},stars:{}}
  const {page,view,why,offline} = await visit(t,index,'2027-06-15T23:59:59Z')
  await view('hot')
  const row = page.locator('.catalog-row')
  await row.focus()
  await page.clock.setFixedTime(new Date('2027-06-16T00:00:00Z'))
  await page.locator('.catalog-why').filter({hasText:'Historical week'}).waitFor({timeout:4000})
  assert.match(await why(),/14 Jun 2027 UTC/)
  assert(await row.evaluate(el=>el===document.activeElement))
  await offline()
})

test('New includes the first UTC day and stops at the review even with a newer file index',async t=>{
  const index = releases('2027-06-10T12:00:00Z',{
    'q35-2':'2027-03-17T23:59:59Z','q35-4':'2027-03-18T00:00:00Z',
    'q35-9':'2027-06-10T12:00:00Z','q4-35':'2027-06-10T12:00:01Z',
  })
  index.catalogDate = june
  const {view,ids,why,capture} = await visit(t,index)
  await view('new')
  assert.deepEqual(await ids(),['q35-9','q35-4'])
  assert.match(await why(),/Reviewed only through 10 Jun 2027/)
  await capture('partial-new-fixture')
})

test('a future review never admits a future release or ranks a future week',async t=>{
  const index = releases('2027-06-16T12:00:00Z',{'q35-2':june,'q35-9':'2027-06-15T00:05:01Z'})
  index.catalogDate = index.families.asOf
  index.trends = {captures:2,since:'2027-06-09',through:'2027-06-16',
    likes:{[source(index,'q35-9')]:{from:0,to:3}},stars:{}}
  const {page,view,ids,why,empty,capture} = await visit(t,index)
  await page.setViewportSize({width:320,height:700})
  await view('new')
  assert.deepEqual(await ids(),['q35-2'])
  assert.match(await why(),/16 Jun 2027.*future.*clock/)
  assert.match(await page.locator('.index-date').innerText(),/Future index/)
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await capture('future-new-narrow-fixture')
  await view('hot')
  assert.deepEqual(await ids(),[])
  assert.match(await empty(),/16 Jun 2027 UTC.*future/)
})

test('saved gains keep their week and source even after a successful later fetch',async t=>{
  const index = indexFixture()
  index.trends = {captures:2,since:'2026-11-30',through:'2026-12-07',
    likes:{[source(index,'q35-9')]:{from:15,to:19}},stars:{'Aider-AI/aider':{from:0,to:1}}}
  index.cache = {checkedAt:Date.parse(june),revision:null,activityCurrent:true}
  const {page,view,ids,why,capture,offline} = await visit(t,index)
  await view('hot')
  assert.deepEqual(await ids(),['q35-9'])
  assert.match(await why(),/Historical week.*Hugging Face likes.*30 Nov 2026 to 7 Dec 2026 UTC.*trending/s)
  assert.match(await page.locator('.reading').innerText(),/\+4/)
  assert.equal(await page.locator('[data-index="find"]').count(),1)
  await capture('dormant-hot-fixture')
  await page.locator('[data-index="section"][data-id="harness"]').press('Enter')
  await view('hot')
  assert.deepEqual(await ids(),['aider'])
  assert.match(await why(),/Historical week.*GitHub stars.*7 Dec 2026 UTC/)
  assert.doesNotMatch(await why(),/Hugging Face/)
  await offline()
})

test('the last complete week becomes historical at the second UTC midnight',async t=>{
  const index = indexFixture()
  index.trends = {captures:2,since:'2027-06-07',through:'2027-06-14',
    likes:{[source(index,'q35-4')]:{from:8,to:9}},stars:{}}
  const {page,view,ids,why} = await visit(t,index,'2027-06-15T23:59:59Z')
  await view('hot')
  assert.match(await why(),/7 Jun 2027 to 14 Jun 2027 UTC/)
  assert.doesNotMatch(await why(),/Historical week/)
  assert.deepEqual(await ids(),['q35-4'])
  await page.clock.setFixedTime(new Date('2027-06-16T00:00:00Z'))
  await view('hot')
  assert.match(await why(),/Historical week.*7 Jun 2027 to 14 Jun 2027 UTC/)
  assert.deepEqual(await ids(),['q35-4'])
})

test('the first GitHub check can show a shared week without any local tests',async t=>{
  const index = indexFixture()
  for (const row of index.rows) row.setup.last = null
  const {page,view,empty,ids,why,capture,offline} = await visit(t,index)
  await page.setViewportSize({width:320,height:640})
  await view('hot')
  const section = page.getByRole('combobox',{name:'Explore section'})
  const check = page.locator('.catalog-empty .primary[data-index="counts"]')
  assert.match(await page.locator('.catalog-summary').innerText(),/0 measured here/)
  assert.match(await empty(),/No weekly like counts yet.*public Hugging Face likes in its GitHub index.*No test needed/s)
  assert.equal(await check.innerText(),'Check counts on GitHub')
  await nearbyActions(page)
  await capture('hot-first-look-fixture')
  await section.selectOption('runtime')
  await view('hot')
  assert.match(await empty(),/No weekly star counts yet.*GitHub stars are public.*No test needed/s)
  assert.equal(await check.getAttribute('aria-haspopup'),'dialog')
  await check.press('Enter')
  const dialog = page.getByRole('dialog')
  assert.match(await dialog.innerText(),/4 MiB.*No model download/s)
  assert(!await dialog.getByRole('checkbox').isChecked())
  await page.keyboard.press('Escape')
  assert(await check.evaluate(el=>document.activeElement===el))
  await section.selectOption('models')
  await view('hot')
  await check.press('Enter')
  await offline()
  await page.evaluate(source=>{
    const api = window.__TAURI__.core
    const invoke = api.invoke
    api.invoke = async (name,args)=>{
      if (name==='reserve_refresh') return 'weekly'
      const data = await invoke(name,args)
      if (name==='browse' && args.refreshId==='weekly') {
        data.cache = {checkedAt:Date.now(),revision:'c'.repeat(40),activityCurrent:true}
        data.rigs.revision = data.cache.revision
        data.trends = {captures:2,first:'2027-06-08',since:'2027-06-08',through:'2027-06-15',
          likes:{[source]:{from:4,to:9}},stars:{'ggml-org/llama.cpp':{from:8,to:9}}}
      }
      return data
    }
  },source(index,'q35-9'))
  await dialog.getByRole('button',{name:'Check GitHub',exact:true}).press('Enter')
  await dialog.getByText('Index and activity checked.').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.catalog-row').waitFor()
  assert.deepEqual(await ids(),['q35-9'])
  assert.match(await why(),/Hugging Face likes.*8 Jun 2027 to 15 Jun 2027 UTC/)
  assert.match(await page.locator('.reading').innerText(),/\+5/)
  await capture('hot-first-week-fixture')
  await section.selectOption('runtime')
  await view('hot')
  assert.deepEqual(await ids(),['llama-cpp'])
  assert.match(await why(),/GitHub stars.*8 Jun 2027 to 15 Jun 2027 UTC/)
  assert.equal(await page.locator('.reading').innerText(),'+1 star')
  assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>c.name==='browse').map(c=>c.args.refreshId)),[null,'weekly'])
})

test('a day of likes, a missing tool and a day of stars each keep their own dates',async t=>{
  const index = indexFixture()
  const first='2026-12-15', through='2026-12-16'
  const day = date => ({first:date,through:date})
  Object.assign(index.trends,{captures:2,first,through,observed:{
    likes:{[source(index,'q35-9')]:day(through),'old/repo':day(first)},
    stars:{'ggml-org/llama.cpp':day(first),'old/repo':day(through)}
  }})
  const {page,view,empty,capture,offline} = await visit(t,index,through+'T12:00:00Z')
  await page.setViewportSize({width:320,height:640})
  await view('hot')
  assert.match(await empty(),/One day of counts · 16 Dec 2026 UTC.*23 Dec 2026 UTC/s)
  await capture('hot-partial-likes-320-fixture')
  const section = page.getByRole('combobox',{name:'Explore section'})
  await section.selectOption('runtime')
  await view('hot')
  assert.match(await empty(),/One day of counts · 15 Dec 2026 UTC.*22 Dec 2026 UTC/s)
  await capture('hot-partial-stars-320-fixture')
  await section.selectOption('harness')
  await view('hot')
  assert.match(await empty(),/No weekly star counts yet/)
  assert.doesNotMatch(await empty(),/Dec 2026/)
  await offline()
})

for (const through of ['2026-12-16','2026-12-20']) {
  test(`two days of counts through ${through} use their first observation even with gaps`,async t=>{
    const index = indexFixture()
    const now = through+'T12:00:00Z'
    index.cache.checkedAt = Date.parse(now)
    Object.assign(index.trends,{captures:2,first:'2026-12-15',through})
    const {page,view,empty,ids,why,capture,offline} = await visit(t,index,now)
    await view('hot')
    const primary = page.locator('.catalog-empty .primary')
    for (const width of [640,320]) {
      await page.setViewportSize({width,height:640})
      await nearbyActions(page)
    }
    assert.deepEqual(await ids(),[])
    assert.match(await empty(),/First counts · 15 Dec 2026 UTC.*first possible comparison is 22 Dec 2026 UTC.*trending on Hugging Face now/s)
    assert.equal(await primary.getAttribute('data-index'),'find')
    await capture('hot-two-days-'+through+'-fixture')
    await page.getByRole('combobox',{name:'Explore section'}).selectOption('runtime')
    await view('hot')
    assert.match(await why(),/GitHub stars seven days apart/)
    assert.match(await empty(),/15 Dec 2026 UTC.*first possible comparison is 22 Dec 2026 UTC/s)
    assert.doesNotMatch(await empty(),/Hugging Face/)
    assert.equal(await primary.getAttribute('data-index'),'all')
    await page.clock.setFixedTime(new Date('2026-12-21T12:00:01Z'))
    await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')))
    assert.match(await empty(),/first possible comparison is 22 Dec 2026 UTC/)
    assert.equal(await primary.innerText(),'Check GitHub for newer counts')
    await page.clock.setFixedTime(new Date('2026-12-22T00:00:00Z'))
    await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')))
    assert.doesNotMatch(await empty(),/22 Dec|first possible/)
    assert.match(await empty(),/none from a week earlier/)
    assert.equal(await primary.innerText(),'Check GitHub for newer counts')
    await offline()
  })
}

test('checking an old single day offers current alternatives without asking for backfill',async t=>{
  const index = indexFixture()
  Object.assign(index.trends,{captures:1,through:'2026-12-15'})
  index.cache.checkedAt = Date.parse(june)
  const {page,view,empty,ids,capture,offline} = await visit(t,index)
  await page.setViewportSize({width:320,height:640})
  await view('hot')
  assert.deepEqual(await ids(),[])
  await nearbyActions(page)
  assert.match(await empty(),/After checking GitHub, Gauge has counts only for 15 Dec 2026 UTC.*trending on Hugging Face now/s)
  assert.doesNotMatch(await empty(),/22 Dec|needs readings|first possible|GitHub (still )?has/)
  await capture('hot-dormant-checked-fixture')
  await page.getByRole('combobox',{name:'Explore section'}).selectOption('runtime')
  await view('hot')
  assert.match(await empty(),/After checking GitHub, Gauge has counts only for 15 Dec 2026 UTC/)
  assert.doesNotMatch(await empty(),/Hugging Face|first possible/)
  await page.clock.setFixedTime(new Date('2027-06-17T00:05:00Z'))
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')))
  assert.match(await empty(),/15 Dec 2026 UTC but none from a week earlier.*Check GitHub for newer counts/s)
  await offline()
})

test('a failed GitHub check leaves the last dates alone and a partial retry describes only the saved counts',async t=>{
  const index = indexFixture()
  Object.assign(index.trends,{captures:2,first:'2026-12-15',through:'2026-12-16'})
  index.cache.checkedAt = Date.parse('2026-12-16T12:00:00Z')
  const {page,view,empty,capture,offline} = await visit(t,index)
  await page.setViewportSize({width:320,height:640})
  await view('hot')
  const before = await empty()
  assert.match(before,/16 Dec 2026 UTC but none from a week earlier.*Check GitHub for newer counts/s)
  await nearbyActions(page)
  await page.evaluate(()=>{
    const api = window.__TAURI__.core
    const invoke = api.invoke
    let attempts = 0
    api.invoke = async (name,args)=>{
      if (name==='reserve_refresh') return String(++attempts)
      if (name==='browse' && args.refreshId) {
        if (args.refreshId==='1') throw new Error('Offline.')
        window.index.cache.checkedAt = Date.now()
      }
      return invoke(name,args)
    }
  })
  const check = page.locator('[data-index="counts"]')
  const dialog = page.getByRole('dialog')
  const update = dialog.getByRole('button',{name:'Check GitHub',exact:true})
  await check.press('Enter')
  await offline()
  await update.press('Enter')
  await dialog.getByText(/Offline/).waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await empty(),before)
  await check.press('Enter')
  await update.press('Enter')
  await dialog.getByText(/Only past activity/).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.catalog-empty .primary[data-index="find"]').waitFor()
  assert.match(await empty(),/After checking GitHub, Gauge has counts through 16 Dec 2026 UTC.*trending on Hugging Face now/s)
  assert.doesNotMatch(await empty(),/GitHub (still )?has|first possible/)
  await nearbyActions(page)
  await capture('hot-checked-without-new-counts-fixture')
})

test('a missing weekly comparison after a check points to trending without sending search terms',async t=>{
  const index = indexFixture()
  index.cache.checkedAt = Date.parse(june)
  const {page,view,empty,capture,offline} = await visit(t,index)
  await view('hot')
  await page.setViewportSize({width:320,height:640})
  assert.match(await empty(),/No weekly like counts yet.*no saved counts.*trending on Hugging Face/s)
  await nearbyActions(page)
  await capture('missing-hot-narrow-fixture')
  const search = page.getByRole('searchbox')
  const review = page.locator('[data-index="find-terms"]')
  await search.fill('Qwen')
  assert.equal(await review.count(),0)
  assert.match(await empty(),/All files/)
  assert(await page.locator('.catalog-head [data-index="find"]').isVisible())
  await search.fill('private <em>words</em>')
  assert.equal(await page.locator('.catalog-empty em').count(),0)
  assert.equal(await review.getAttribute('aria-haspopup'),'dialog')
  assert.equal(await page.locator('[data-index="find"]').count(),1)
  assert(await page.locator('.catalog-head [data-index="find"]').isHidden())
  assert.equal(await page.getByRole('button',{name:/Hugging Face/}).count(),1)
  assert.match(await empty(),/shorter name.*Q4_K_M.*until you send it/)
  assert(await search.evaluate(el=>el===document.activeElement))
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  assert(await review.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight))
  await capture('local-miss-narrow-fixture')
  await page.locator('[data-index="clear"]').press('Enter')
  assert.equal(await search.inputValue(),'')
  assert.equal(await review.count(),0)
  await nearbyActions(page)
  await offline()
})

test('the empty list opens publisher search by keyboard and returns to the same button',async t=>{
  const index = releases('2026-12-15',{})
  index.trends = {captures:2,since:'2026-11-30',through:'2026-12-07',likes:{},stars:{}}
  const {page,view,offline} = await visit(t,index)
  await page.evaluate(()=>{
    const bridge = window.__TAURI__.core
    const invoke = bridge.invoke
    window.reads = []
    bridge.invoke = async (name,args)=>{
      if (name!=='discover') return invoke(name,args)
      window.reads.push(args)
      return null
    }
  })
  for (const tab of ['new','hot']) {
    await view(tab)
    for (const width of [640,320]) {
      await page.setViewportSize({width,height:640})
      await nearbyActions(page)
    }
    const find = page.locator('.catalog-empty [data-index="find"]')
    await find.press('Enter')
    const dialog = page.getByRole('dialog')
    assert.equal(await dialog.getByRole('searchbox').inputValue(),'')
    const name = tab==='new' ? 'Show new listings' : 'Show trending models'
    assert(await dialog.getByRole('button',{name,exact:true}).isVisible())
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    assert(await find.evaluate(el=>el===document.activeElement))
  }
  assert.deepEqual(await page.evaluate(()=>window.reads),['recent','trending'].map(kind=>({query:{kind},refreshId:null})))
  await offline()
})
