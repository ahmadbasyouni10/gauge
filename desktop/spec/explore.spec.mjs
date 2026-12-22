import assert from 'node:assert/strict'
import { catalog, indexFixture, read } from './catalog-fixture.mjs'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { fixture, open } from './browser.mjs'
import { data as codingFixture } from './coding-fixture.mjs'

const GiB = 1024 ** 3

const entry = (data,id) => data.rows.find(r=>r.setup.model.id===id)
function answer(data,id,failed = false,decode = 21) {
  const row = entry(data,id)
  const ref = fixture().setup.last
  // Only these synthetic checks have app readings throughout the test.
  data.machine.appsKnown = true
  const {platform,arch,threads,gpus} = data.machine
  const driver = gpus.find(g=>g.name===ref.gpu && g.backend===ref.backend).driver
  const names = ['Chat follow-up','Follow instructions','Extract JSON','Call a tool','Calculate totals','Find two records']
  row.ruledOut = failed
  row.answer = {...ref,identity:row.setup.model.files.map(f=>f.sha256).join('.'),
    id:'test-'+id,title:row.setup.model.title,quant:row.setup.model.quant,layers:row.setup.layers,decode,apps:[...data.machine.apps],
    environment:{platform,arch,threads,driver,status:'stable'},
    checks:names.map((name,i)=>({name,passed:!failed || i<5,detail:'Fixture only'})),
    checkLevel:'deep',elapsedMs:12_000,output:128,
    verdict:{grade:failed?'cooked':'cooking',reason:failed?'failed':'passed',passed:failed?5:6,expected:6}}
  Object.assign(row.setup,{last:row.answer,checkRunId:row.answer.id,failedChecks:failed})
  return row.answer
}

// Synthetic task results share the first question with chat but use a
// separate suite, clock and verdict. Browse returns only the requested one.
function extraction(data,id,decode,failed = false) {
  const row = entry(data,id)
  const chat = row.answer
  const base = chat ?? answer(data,id)
  row.answer = chat
  row.focused = {...structuredClone(base),id:'json-'+id,at:Date.parse('2025-08-07T18:00:00Z'),
    checkLevel:'json',decode,checkMs:4100,elapsedMs:18000,
    checks:['Extract JSON','List open orders','Apply a correction'].map((name,i)=>({
      name,passed:!failed || i!==1,detail:'Fixture only'})),
    verdict:{grade:failed?'cooked':'cooking',reason:failed?'failed':'passed',expected:3,passed:failed?2:3}}
  if (!chat) row.setup.last = row.focused
  return row.focused
}

async function visit(t,index = indexFixture(),options = {}) {
  const home = fixture()
  home.coding = index.coding
  const ui = await open(browser,{data:home,index,...options})
  t.after(ui.close)
  const {page,action} = ui
  const button = (name,id) => page.locator(`[data-index="${name}"]` + (id ? `[data-id="${id}"]` : ''))
  const calls = name => page.evaluate(key=>window.commands.filter(c=>c.name===key).map(c=>c.args),name)
  if (index.rows.some(r=>r.focused)) await page.evaluate(()=>{
    const api = window.__TAURI__.core
    const next = api.invoke
    api.invoke = async(name,args)=>{
      const data = await next(name,args)
      if (name==='browse') for (const row of data.rows) {
        const {level} = args.choices
        if (row.focused?.checkLevel!==level) delete row.focused
        const proof = ['quick','standard','deep'].includes(level) ? row.answer : row.focused
        row.setup.checkRunId = proof?.id
        row.setup.failedChecks = row.ruledOut = proof?.verdict.reason==='failed'
      }
      return data
    }
  })
  if (!options.smoke) {
    await action('explore').press('Enter')
    await page.locator('.catalog').waitFor()
  }
  return {...ui,button,calls,dialog:page.getByRole('dialog')}
}

test('a search outside Top keeps its words when opening the matching files',async t=>{
  const {page,button,calls,capture} = await visit(t,indexFixture(),{manualClock:true})
  await page.clock.fastForward(Date.parse(catalog.asOf) - fixture().machine.at + 1000)
  await page.setViewportSize({width:320,height:640})
  const field=page.getByRole('searchbox')
  for (const [query,count] of [['Qwen3.5 9B',3],['9B Q5_K_M',1]]) {
    await button('view','top').press('Enter')
    await field.fill(query)
    await page.clock.runFor(350)
    const note=count===1?'1 match in All files':'3 matches in All files'
    assert.equal(await page.locator('[data-search-status]').textContent(),note+'.')
    assert.equal(await page.locator('.catalog-empty h2').innerText(),note)
    const reveal=page.getByRole('button',{name:'Show matching files'})
    await reveal.focus()
    if(count===3) await capture('explore-matches-elsewhere')
    await page.keyboard.press('Enter')
    assert.equal(await field.inputValue(),query)
    assert.equal(await button('model').count(),count)
    assert(await button('view','all').evaluate(b=>b===document.activeElement && b.getAttribute('aria-pressed')==='true'))
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
  }
  assert.equal((await calls('browse')).length,1)
  for(const name of ['reserve_refresh','discover','open_source','start']) assert.deepEqual(await calls(name),[])
})

test('search recognizes exact filenames and Ollama blobs for any part without contacting the Hub',async t=>{
  const data=indexFixture()
  const installed=entry(data,'q35-9').setup.model.files[0]
  const table=entry(data,'q4-35').setup.model.files[1]
  const blob='sha256-'+installed.sha256
  const unknown='sha256-'+'f'.repeat(64)
  assert.notEqual(table.name,table.source)
  const {page,button,calls,capture}=await visit(t,data,{manualClock:true})
  await page.clock.fastForward(Date.parse(catalog.asOf) - fixture().machine.at + 1000)
  await page.setViewportSize({width:320,height:640})
  const search=page.getByRole('searchbox')
  for (const [text,id] of [
    [installed.name,'q35-9'],[installed.name.toUpperCase().slice(0,-5),'q35-9'],
    ['"C:\\Users\\Test Ω\\My models\\'+installed.name+'"','q35-9'],
    ["'/home/Test Ω/"+installed.name+"'",'q35-9'],
    [blob,'q35-9'],['"D:\\Ágnes 許\\Models cache\\blobs\\'+blob.toUpperCase()+'"','q35-9'],
    ['~/.ollama/models/blobs/sha256-'+table.sha256,'q4-35'],['SHA256:'+table.sha256,'q4-35'],
    [entry(data,'q35-9').setup.model.repo+' Q8_0','q35-9-q8_0'],
    [table.name,'q4-35'],[table.source,'q4-35'],[table.source.split('/').at(-1),'q4-35'],
    [table.sha256.toUpperCase(),'q4-35'],
  ]) {
    await search.fill(text)
    await page.clock.runFor(350)
    assert.deepEqual(await button('model').evaluateAll(rows=>rows.map(r=>r.dataset.id)),[id],text)
    assert.equal(await button('find-terms').count(),0)
    assert(!(await page.locator('[data-search-status]').textContent()).includes(text))
    if (text === installed.name || text === blob) {
      assert.match(await button('model').innerText(),/On disk/)
      await capture(text===blob?'explore-ollama-blob':'explore-exact-file')
    }
  }
  await search.fill('Q8_0')
  assert.equal(await button('model','q4-35').count(),0,'a table format is not the model precision')
  for (const text of ['C:\\Private folder\\missing.gguf','/home/local/unknown.GGUF','f'.repeat(64),
    unknown,blob.slice(0,-1),blob+'0',blob.slice(0,-1)+'g','SHA256:'+table.sha256+'.partial',
    '"'+blob,'blobs/'+unknown,
    '..\\folder\\another file','elsewhere/'+installed.name]) {
    await search.fill(text)
    await page.clock.runFor(350)
    assert.equal(await button('model').count(),0)
    assert.equal(await button('find-terms').count(),0,text)
    assert.equal(await button('clear').count(),1)
    if (text===unknown) await capture('explore-ollama-miss')
    assert(!((await page.locator('.catalog-empty').innerText())+(await page.locator('[data-search-status]').textContent())).includes(text))
  }
  for (const name of ['reserve_refresh','discover','open_source','start']) assert.deepEqual(await calls(name),[])
})

test('a search for a harness outside Hot opens its own list without a lookup',async t=>{
  const {page,button,calls} = await visit(t)
  await button('section','harness').click()
  await button('view','hot').click()
  await page.getByRole('searchbox').fill('Aider')
  await page.getByRole('button',{name:'Show matching harnesses'}).press('Enter')
  assert.equal(await page.getByRole('searchbox').inputValue(),'Aider')
  assert(await button('tool','aider').isVisible())
  assert.deepEqual(await calls('discover'),[])
})

test('local search describes each section, includes the project study and never announces the query',async t=>{
  const {page,button,calls,capture} = await visit(t,indexFixture(),{manualClock:true})
  await page.clock.fastForward(Date.parse(catalog.asOf) - fixture().machine.at + 1000)
  assert(await page.getByRole('group',{name:'Explore section',exact:true}).isVisible())
  assert(await page.getByRole('group',{name:'Models view',exact:true}).isVisible())
  await page.setViewportSize({width:320,height:640})
  const section = page.getByRole('combobox',{name:'Explore section',exact:true})
  const status = page.locator('[data-search-status]')
  const title = page.locator('.catalog-empty h2')
  for (const [id,name] of [['harness','Harnesses'],['runtime','Runtimes'],['benchmark','Benchmarks']]) {
    await section.selectOption(id)
    const kind = name.toLowerCase()
    const search = page.getByRole('searchbox',{name:'Search '+kind,exact:true})
    assert(await page.getByRole('group',{name:name+' view',exact:true}).isVisible())
    await search.fill('private <b>terms</b>')
    await page.clock.runFor(300)
    assert.equal(await title.innerText(),'No matching '+kind)
    assert.equal(await status.textContent(),'No matching '+kind+'.')
    assert.equal(await button('find-terms').count(),0)
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if (id==='harness') await capture('explore-harness-miss-320')
    await button('clear').press('Space')
    assert(await search.evaluate(el=>el===document.activeElement && !el.value))
  }
  await button('view','hot').press('Enter')
  const field=page.getByRole('searchbox',{name:'Search benchmarks'})
  await field.fill('burnt 9B')
  await page.clock.runFor(300)
  assert.equal(await title.innerText(),'1 match in All benchmarks')
  assert.equal(await status.textContent(),'1 match in All benchmarks.')
  await page.getByRole('button',{name:'Show matching benchmarks'}).press('Space')
  assert.equal(await field.inputValue(),'burnt 9B')
  assert.equal(await page.locator('.catalog-row').count(),1)
  assert(await button('study').isVisible())
  assert(await button('view','all').evaluate(b=>b===document.activeElement))
  for(const name of ['reserve_refresh','discover','open_source','start']) assert.deepEqual(await calls(name),[])
})

test('first visit stays offline, keeps speed history and distinguishes missing evidence from no fit',async t=>{
  const {page,button,calls,capture} = await visit(t)
  const models = page.locator('.catalog-row')
  assert.match(await button('about').innerText(),/^Sources & updates\s+(Older index|Index|Future index) · /)
  assert.equal(await models.count(),catalog.models.length)
  assert.equal(await models.first().getAttribute('data-id'),'q35-9')
  assert.match(await page.locator('.catalog-summary').innerText(),/1 measured/)
  assert.match(await page.locator('.catalog-summary').innerText(),/10\.0\sGiB GPU budget/)
  assert.match(await button('model','q35-9').innerText(),/Speed only/)
  assert.match(await button('model','q35-2').innerText(),/2\.0\sGiB GPU/)
  assert.match(await button('model','q35-9').innerText(),/5\.7\sGiB GPU/)
  assert.match(await button('model','q35-9-q8_0').innerText(),/9\.8\sGiB GPU/)
  assert.match(await button('model','q3-coder').innerText(),/GPU \+ RAM/)
  assert.match(await button('model','q4-35').innerText(),/short · RAM/)
  assert.equal((await calls('browse'))[0].refreshId,null)
  await capture('explore-first-fixture')
  await button('view','personal').press('Enter')
  assert.match(await page.locator('.catalog-empty').innerText(),/No local answers/)
  assert.equal(await page.locator('[data-filter="job"] option[value="code"]').count(),0)
  await capture('explore-personal-empty-fixture')
  await button('view','top').click()
  assert.match(await page.locator('.catalog-empty').innerText(),/No tests to rank\s+Run the Quick chat test on Home\./)
  await capture('explore-top-empty-fixture')
  await button('view','hot').click()
  assert.equal(await models.count(),0)
  assert.equal(await page.locator('.catalog-empty h2').innerText(),'No weekly like counts yet')
  await capture('explore-missing-snapshots-fixture')
  await page.clock.setFixedTime(new Date(read('families').asOf))
  await button('view','new').click()
  const recent = new Set(read('families').families.filter(f=>{
    const diff = Date.parse(read('families').asOf)-Date.parse(f.released)
    return diff>=0 && diff<90*86_400_000
  }).map(f=>f.source))
  assert.equal(await models.count(),recent.size)
  await capture('explore-new-fixture')
  await button('view','all').click()
  await page.getByRole('searchbox').fill('9b Q5_k_m')
  assert.equal(await models.count(),1)
  await page.getByRole('searchbox').fill('missing file')
  assert.equal(await models.count(),0)
  assert.match(await page.locator('.catalog-empty').innerText(),/No matching files in Gauge/)
  assert.match(await page.locator('.catalog-empty').innerText(),/Q4_K_M/)
  await capture('explore-search-empty-fixture')
  await button('clear').click()
  assert(await page.getByRole('searchbox').evaluate(el=>el===document.activeElement))
  assert.equal((await calls('browse')).length,1)
  for (const name of ['reserve_refresh','open_source','start']) assert.deepEqual(await calls(name),[])
})

test('when every file is blocked, All files still explains what this computer needs',async t=>{
  const data = indexFixture()
  for (const row of data.rows) row.setup.blocked='runtimeUnavailable'
  entry(data,'q35-9').setup.blocked='diskUnknown'
  entry(data,'q35-4').setup.blocked='memoryUnknown'
  entry(data,'q35-2').setup.blocked='repairBlocked'
  const {page,dialog,button,calls,capture} = await visit(t,data)
  await page.setViewportSize({width:320,height:640})
  await button('view','personal').press('Enter')
  assert.equal(await page.locator('.catalog-empty h2').innerText(),'No file is ready to test')
  assert.match(await page.locator('.catalog-empty').innerText(),/Open a file to see what it needs/)
  await capture('explore-blocked-files-320')
  await button('all').press('Space')
  for (const [id,reason] of [['q35-9','Disk space unknown'],['q35-4','Free memory unknown'],['q35-2','Check engine'],['q35-08','Engine unavailable']]) {
    assert.equal(await button('model',id).locator('.capacity').innerText(),reason)
  }
  await button('model','q35-9').press('Enter')
  assert.match(await dialog.innerText(),/could not check free disk space[\s\S]*Can’t test this file right now\./)
  assert.equal(await button('choose').count(),0)
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('explore-disk-unknown-320')
  assert.deepEqual(await calls('start'),[])
})

test('a conflicting model in Explore can be replaced from Home without a download',async t=>{
  const data=indexFixture()
  const {setup}=entry(data,'q35-9')
  setup.blocked='modelCopy'
  const {page,button,action,calls,capture}=await visit(t,data)
  await button('model','q35-9').click()
  await button('choose').waitFor()
  await capture('explore-model-copy')
  await button('choose').click()
  await action('replace-copy').waitFor()
  assert.equal(await action('test').count(),0)
  assert.equal(await action('chat').count(),0)
  await capture('model-copy-home')
  await page.evaluate(()=>{
    const invoke=window.__TAURI__.core.invoke
    window.__TAURI__.core.invoke=async(name,args)=>{
      const result=await invoke(name,args)
      if(name==='choose_folder') {
        window.index.rows.find(r=>r.setup.model.id==='q35-9').setup.blocked=null
        return {added:1}
      }
      return result
    }
  })
  await action('replace-copy').click()
  await action('test').waitFor()
  assert.deepEqual(await calls('start'),[])
  assert.deepEqual((await calls('choose_folder')).at(-1),{source:'models',replacing:setup.model.files.map(f=>f.sha256).join('.')})
})

test('a Deep failure leads to the quoted Deep retest, through a new Home quote only',async t=>{
  const data = indexFixture()
  answer(data,'q35-9',true)
  const {page,button,dialog,action,calls,capture} = await visit(t,data)
  await button('view','personal').click()
  assert.equal(await page.locator('.catalog-empty h2').innerText(),'No file qualifies for Quick chat')
  assert.match(await page.locator('.catalog-empty').innerText(),/fit, pass your Quick chat test and clear any earlier failures/)
  await capture('explore-personal-failed-fixture')
  await button('all').click()
  assert.match(await page.locator('.catalog-summary').innerText(),/1 measured here/)
  assert.match(await button('model','q35-9').innerText(),/Deep chat · 5 of 6 passed\s+21 tokens\/s/)
  await button('model','q35-9').click()
  const text = await dialog.innerText()
  assert(text.includes('Find two records') && text.indexOf('Find two records')<text.indexOf('Review a Deep retest'))
  assert.match(text,/Deep · About 12 s/)
  await capture('explore-review-fixture')
  await button('choose').click()
  await page.locator('.decision').waitFor()
  assert.equal((await calls('home')).at(-1).choices.level,'deep')
  assert.match(await action('levels').innerText(),/Deep test/)
  assert.deepEqual(await calls('start'),[])
})

test('one task is not a complete grade, and different foreground apps exclude a speed ranking',async t=>{
  const data = indexFixture()
  answer(data,'q35-9',true,66)
  answer(data,'q35-4',false,42).apps = ['game']
  answer(data,'q35-2',false,19)
  const {page,button,dialog} = await visit(t,data)
  const list = page.locator('.catalog-row')
  assert.equal(await list.count(),2)
  await button('view','top').click()
  assert.equal(await list.count(),1)
  assert.equal(await list.first().getAttribute('data-id'),'q35-2')
  await page.getByLabel('Task').selectOption('json')
  assert.equal(await list.count(),2)
  assert.equal(await list.first().getAttribute('data-id'),'q35-9')
  await list.first().click()
  assert.match(await dialog.innerText(),/Extract JSON passed\. The full chat test missed a check\./)
  assert.match(await dialog.innerText(),/Cooked/)
  await page.keyboard.press('Escape')
  await page.getByLabel('Task').selectOption('recall')
  await button('model','q35-2').waitFor()
  assert.equal(await list.count(),1)
})

// The chat decision remains Deep. The Quick run supplies only its three
// attempted questions, with the opposite outcome on Extract JSON.
function quickAfterDeep(data,id,passed,speed) {
  const deep = answer(data,id,true,80)
  deep.at = Date.parse('2025-08-05T16:00:00Z')
  deep.checks[2].passed = !passed
  deep.checks[5].passed = passed
  const quick = {...structuredClone(deep),id:'quick-'+id,at:Date.parse('2025-08-22T17:30:00Z'),
    checkLevel:'quick',decode:speed,verdict:{grade:passed?'cooking':'cooked',
      reason:passed?'passed':'failed',passed:passed?3:2,expected:3}}
  quick.checks.length = 3
  Object.assign(quick.checks[2],{passed,detail:passed?'Both fields matched.':'The reply was not valid JSON.'})
  const row = entry(data,id)
  row.taskRunIds = Object.fromEntries(quick.checks.map(c=>[c.name,quick.id]))
  row.setup.last = quick
  return quick
}

test('a new missed question leaves both lists and stays visible beside the older chat decision',async t=>{
  const data = indexFixture()
  quickAfterDeep(data,'q35-9',false,59)
  const {page,button,dialog,capture} = await visit(t,data)
  await button('view','personal').click()
  await page.getByLabel('Task').selectOption('json')
  assert.equal(await page.locator('.catalog-empty h2').innerText(),'No file qualifies for JSON extraction')
  assert.match(await page.locator('.catalog-empty').innerText(),/No fitting file passed “Extract JSON” on its latest attempt/)
  await button('view','top').click()
  assert.equal(await page.locator('.catalog-row').count(),0)
  await button('all').press('Enter')
  const row = page.locator('.catalog-row[data-id="q35-9"]')
  assert.equal(await page.getByLabel('Task').inputValue(),'json')
  assert.match(await row.innerText(),/One chat question · 59 tokens\/s\s+Missed this check · 22 Aug 2025/)
  await row.press('Enter')
  assert.match(await dialog.innerText(),/Extract JSON failed\.[\s\S]*Find two records[\s\S]*Review test on Home\s+JSON extraction · 3 questions/)
  await page.keyboard.press('Escape')
  await page.getByLabel('Task').selectOption('chat')
  assert.match(await row.innerText(),/Deep chat · 5 of 6 passed\s+80 tokens\/s · 5 Aug 2025/)
  await row.press('Enter')
  const text = await dialog.innerText()
  assert.match(text,/Extract JSON failed\.\s+Quick · 22 Aug 2025 · 13:30 · 59 tokens\/s\s+The reply was not valid JSON\./)
  assert.match(text,/Cooked · Deep chat · 5 Aug 2025/)
  for (const name of ['Extract JSON failed','Find two records']) {
    assert(text.indexOf(name)>=0 && text.indexOf(name)<text.indexOf('Review a Deep retest'))
  }
  await capture('explore-task-missed')
})

test('task rows, ranking, version details and retest respect the separate dates and outcomes',async t=>{
  const data = indexFixture()
  quickAfterDeep(data,'q35-9',true,21)
  quickAfterDeep(data,'q35-9-q5_k_m',false,65)
  answer(data,'q35-4',false,40)
  const {page,button,dialog,calls,capture} = await visit(t,data)
  const ids = () => page.locator('.catalog-row').evaluateAll(rows=>rows.map(r=>r.dataset.id))
  assert.deepEqual(await ids(),['q35-4'])
  await page.getByLabel('Task').selectOption('json')
  assert.deepEqual((await ids()).sort(),['q35-4','q35-9'])
  await button('view','top').click()
  assert.deepEqual(await ids(),['q35-4','q35-9'])
  const row = button('model','q35-9')
  assert.match(await row.innerText(),/21 tokens\/s\s+Passed this check · 22 Aug 2025/)
  await capture('explore-task-top')
  await row.press('Enter')
  const lead = dialog.locator('.sheet-body > p').first()
  assert.match(await lead.innerText(),/Extract JSON passed\. The earlier Deep test missed a check\.\s+Quick · 22 Aug 2025 · 13:30 · 21 tokens\/s/)
  assert.match(await lead.innerText(),/Both fields matched\. Same settings and app categories\./)
  assert.match(await dialog.innerText(),/Cooked · Deep chat · 5 Aug 2025/)
  assert.match(await dialog.innerText(),/Deep chat on this computer\s+Measured here on 5 Aug 2025/)
  assert.match(await dialog.innerText(),/Q4_K_M and Q5_K_M differed on “Extract JSON”/)
  await capture('explore-task-passed')
  const other = dialog.locator('[data-id="q35-9-q5_k_m"]')
  assert.match(await other.innerText(),/65 tokens\/s\s+One chat question · Quick · Extract JSON failed · 22 Aug 2025/)
  await other.click()
  assert.match(await lead.innerText(),/Extract JSON failed\.[\s\S]*The reply was not valid JSON\./)
  await dialog.locator('[data-id="q35-9"]').click()
  await page.setViewportSize({width:320,height:640})
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('explore-task-narrow')
  assert.equal(await button('choose').innerText(),'Review test on Home')
  assert.match(await dialog.innerText(),/JSON extraction · 3 questions/)
  await button('choose').press('Enter')
  await page.locator('.decision').waitFor()
  const choices = (await calls('home')).at(-1).choices
  assert.equal(choices.selected,'q35-9')
  assert.equal(choices.level,'json')
  assert.deepEqual(await calls('start'),[])
})

test('Top checks the task’s own apps and driver even when the chat sample matches',async t=>{
  const data = indexFixture()
  for (const id of ['q35-9','q35-4','q35-2']) {
    const quick = quickAfterDeep(data,id,true,29)
    const row = entry(data,id)
    row.setup.last = row.answer
    row.taskRuns = [quick]
    if (id==='q35-9') quick.apps = []
    if (id==='q35-4') quick.environment.driver = 'other'
    if (id==='q35-2') delete quick.environment
  }
  const {page,button,dialog} = await visit(t,data)
  await button('view','personal').click()
  await page.getByLabel('Task').selectOption('json')
  assert.equal(await page.locator('.catalog-row').count(),3)
  for (const [id,notice] of [['q35-9',/Different kinds of apps/],['q35-4',/driver has changed/],
    ['q35-2',/didn’t track open apps/]]) {
    await button('model',id).click()
    assert.match(await dialog.locator('.sheet-body > p').first().innerText(),notice)
    await page.keyboard.press('Escape')
  }
  await button('view','top').click()
  assert.equal(await page.locator('.catalog-row').count(),0)
  assert.equal(await page.locator('.catalog-empty h2').innerText(),'No tests to rank')
})

test('a different driver keeps the answers but calls for a new writing sample at the chosen depth',async t=>{
  const data = indexFixture()
  const deep = answer(data,'q35-9',false,2)
  deep.environment.driver = 'older'
  deep.elapsedMs = 98_000
  Object.assign(deep.verdict,{grade:'cooked',reason:'verySlow'})
  // The planner keeps the decisive test and omits timing for a different driver.
  const {page,button,dialog,calls,capture} = await visit(t,data)
  const row = button('model','q35-9')
  assert.equal(await button('view','personal').getAttribute('aria-pressed'),'true')
  assert.match(await row.innerText(),/Recheck speed\s+Deep · 6 passed/)
  assert.doesNotMatch(await row.innerText(),/tokens\/s|Too slow|Cooked/)
  await capture('explore-recheck-driver')
  await button('view','top').press('Enter')
  assert.equal(await page.locator('.catalog-row').count(),0)
  assert.equal(await page.locator('.catalog-empty h2').innerText(),'Graphics driver changed since testing')
  await capture('explore-top-driver-changed')
  await button('all').press('Enter')
  await page.setViewportSize({width:320,height:640})
  assert.match(await row.innerText(),/Recheck speed\s+Deep · 6 passed/)
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await capture('explore-recheck-driver-narrow')
  await row.press('Enter')
  assert.match(await dialog.innerText(),/Cooked · Deep chat[\s\S]*2 tokens\/s[\s\S]*graphics driver has changed/)
  const beforeAction = (await dialog.innerText()).split('Review a Quick retest')[0]
  assert.match(beforeAction,/graphics driver has changed since this test\. Recheck writing speed\./)
  assert.equal((await dialog.innerText()).match(/graphics driver has changed/g).length,1)
  await capture('explore-recheck-sheet-narrow')
  assert.equal(await button('choose').innerText(),'Review a Quick retest')
  await button('choose').press('Enter')
  await page.locator('.decision').waitFor()
  assert.equal((await calls('home')).at(-1).choices.level,'quick')
  assert.match(await page.locator('.decision .reason').innerText(),/passed the checks.*Test again/)
  assert.equal(await page.locator('.decision [data-action="chat"]').count(),0)
  assert.deepEqual(await calls('start'),[])
})

test('a stale speed cannot hide task answers or erase a failure at another depth',async t=>{
  const data = indexFixture()
  const deep = answer(data,'q35-9',true)
  deep.environment.driver = 'older'
  const full = extraction(data,'q35-9',2)
  const clue = quickAfterDeep(data,'q35-2',true,2)
  clue.apps = entry(data,'q35-2').answer.apps = []
  for (const trial of [full,clue]) {
    trial.elapsedMs = 98_000
    Object.assign(trial.verdict,{grade:'cooked',reason:'verySlow'})
  }
  extraction(data,'q35-4',25,true).environment.driver = 'older'
  const {page,button,dialog,calls,capture} = await visit(t,data)
  await button('view','personal').press('Enter')
  assert.equal(await page.locator('.catalog-row').count(),0)
  await page.getByLabel('Task').selectOption('json')
  const rows = page.locator('.catalog-row')
  assert.deepEqual(await rows.evaluateAll(list=>list.map(r=>r.dataset.id)),['q35-9','q35-2'])
  assert.match(await rows.first().innerText(),/Recheck speed\s+3 of 3 passed/)
  assert.match(await rows.last().innerText(),/Recheck speed\s+Chat check passed/)
  await capture('explore-recheck-task')
  await button('view','top').press('Enter')
  assert.equal(await rows.count(),0)
  await button('view','personal').press('Enter')
  await rows.last().press('Enter')
  assert.match(await dialog.innerText(),/One chat question.*Different kinds of apps are open now\. Recheck writing speed\..*Review test on Home/s)
  await page.keyboard.press('Escape')
  await rows.first().press('Enter')
  assert.match(await dialog.innerText(),/3 of 3 passed[\s\S]*Find two records[\s\S]*Review test on Home/)
  assert.match(await dialog.innerText(),/3 of 3 passed.*graphics driver has changed since this test\. Recheck writing speed\..*Deep chat/s)
  await capture('explore-recheck-sheet-task')
  await button('choose').press('Enter')
  await page.locator('.decision').waitFor()
  assert.equal((await calls('home')).at(-1).choices.level,'json')
  assert.deepEqual(await calls('start'),[])
})

test('three JSON answers outweigh one chat answer without changing chat or mixing their speeds',async t=>{
  const data = indexFixture()
  const failedChat = answer(data,'q35-9',true,88)
  failedChat.at = Date.parse('2025-08-04T18:00:00Z')
  extraction(data,'q35-9',19)
  const laterChat = answer(data,'q35-9-q5_k_m',false,68)
  laterChat.checkLevel = 'quick'
  laterChat.checks.length = laterChat.verdict.expected = laterChat.verdict.passed = 3
  extraction(data,'q35-9-q5_k_m',60,true)
  answer(data,'q35-9-q8_0',false,94)
  extraction(data,'q35-4',37)
  extraction(data,'q35-2',71).apps = []
  const {page,button,dialog,capture,calls} = await visit(t,data)
  const ids = () => page.locator('.catalog-row').evaluateAll(rows=>rows.map(r=>r.dataset.id))
  const chatRows = await ids()
  assert.deepEqual(chatRows.sort(),['q35-9-q5_k_m','q35-9-q8_0'])
  await page.getByLabel('Task').selectOption('json')
  assert.equal((await calls('browse')).at(-1).choices.level,'json')
  const matches = await ids()
  assert.equal(matches.at(-1),'q35-9-q8_0')
  assert.deepEqual(matches.sort(),['q35-2','q35-4','q35-9','q35-9-q8_0'])
  assert.match(await button('model','q35-9-q8_0').innerText(),/One chat question · 94 tokens\/s/)
  assert.match(await button('model','q35-9').innerText(),/19 tokens\/s\s+3 of 3 passed · 7 Aug 2025/)
  await capture('explore-focused-mixed')
  await page.setViewportSize({width:320,height:640})
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await capture('explore-focused-narrow')
  await page.setViewportSize({width:1220,height:820})
  await button('view','top').click()
  assert.deepEqual(await ids(),['q35-4','q35-9'])
  assert.match(await page.locator('.catalog-why').innerText(),/all three JSON extraction checks/)
  await capture('explore-focused-top')
  await button('model','q35-9').press('Enter')
  const text = await dialog.innerText()
  assert.match(text,/Cooking · JSON extraction · 7 Aug 2025[\s\S]*3 of 3 passed[\s\S]*19 tokens\/s/)
  assert.match(text,/Cooked · Deep chat · 4 Aug 2025[\s\S]*Find two records[\s\S]*Review test on Home\s+JSON extraction · 3 questions/)
  assert.match(text,/Whole test\s+18 s[\s\S]*Deep chat on this computer[\s\S]*88 tokens\/s/)
  assert.match(text,/Q4_K_M and Q5_K_M differed on “List open orders”/)
  assert.doesNotMatch(text,/Q8_0 differed/)
  await capture('explore-focused-passed')
  await dialog.locator('[data-id="q35-9-q8_0"]').click()
  assert.doesNotMatch(await dialog.innerText(),/differed on|same result/)
  await dialog.locator('[data-id="q35-9-q5_k_m"]').click()
  const failed = await dialog.innerText()
  assert.match(failed,/Cooked · JSON extraction[\s\S]*2 of 3 passed. Missed “List open orders”[\s\S]*Review test on Home\s+JSON extraction · 3 questions/)
  assert.match(failed,/Quick chat on this computer[\s\S]*68 tokens\/s/)
  await capture('explore-focused-failed')
  await page.setViewportSize({width:320,height:640})
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  assert(await dialog.locator('.file-measure').evaluateAll(elements=>elements.every(el=>el.getClientRects().length===1)))
  await capture('explore-focused-failed-narrow')
  await page.setViewportSize({width:1220,height:820})
  await page.keyboard.press('Escape')
  await button('view','all').click()
  assert.match(await page.locator('.catalog-row[data-id="q35-9-q5_k_m"]').innerText(),/2 of 3 passed\s+60 tokens\/s/)
  await button('model','q35-4').click()
  assert.doesNotMatch(await dialog.innerText(),/chat on this computer/i)
  await page.keyboard.press('Escape')
  await page.getByLabel('Task').selectOption('chat')
  await button('view','personal').click()
  assert.deepEqual((await ids()).sort(),chatRows)
  assert.deepEqual(await calls('start'),[])
})

test('a fast retest keeps the earlier missed answer first and dates the samples separately',async t=>{
  const data = indexFixture()
  quickAfterDeep(data,'q35-9',true,83)
  entry(data,'q35-9').setup.timing = 'responsive'
  const {button,page} = await visit(t,data)
  const row = button('model','q35-9')
  assert.match(await row.innerText(),/Deep chat · 5 of 6 passed · 5 Aug 2025\s+83 tokens\/s · 22 Aug 2025/)
  await page.setViewportSize({width:320,height:640})
  assert.deepEqual(await row.locator('.file-measure').allInnerTexts(),['5 Aug 2025','22 Aug 2025'])
  assert(await row.evaluate(el=>el.scrollWidth<=el.clientWidth))
})

test('a missed answer and a slower sample keep both warnings',async t=>{
  const data = indexFixture()
  quickAfterDeep(data,'q35-9',true,2.5)
  entry(data,'q35-9').setup.timing = 'tooSlow'
  const {button} = await visit(t,data)
  assert.match(await button('model','q35-9').innerText(),
    /Deep chat · 5 of 6 passed · 5 Aug 2025\s+Too slow · 2\.5 tokens\/s · 22 Aug 2025/)
})

test('Explore ranks a separate writing sample and keeps the original answers and dates',async t=>{
  const data = indexFixture()
  const chat = answer(data,'q35-9',true,63)
  chat.at = Date.parse('2025-08-09T16:00:00Z')
  const json = extraction(data,'q35-9',2)
  json.elapsedMs = 98_000
  Object.assign(json.verdict,{grade:'cooked',reason:'verySlow'})
  entry(data,'q35-9').setup.timing = 'responsive'
  extraction(data,'q35-4',37)
  const later = answer(data,'q35-2',false,2.5)
  later.elapsedMs = 86_000
  Object.assign(later.verdict,{grade:'cooked',reason:'verySlow'})
  later.at = chat.at
  extraction(data,'q35-2',97)
  entry(data,'q35-2').setup.timing = 'tooSlow'
  const {page,button,dialog,capture,calls} = await visit(t,data)
  const ids = () => page.locator('.catalog-row').evaluateAll(rows=>rows.map(r=>r.dataset.id))
  await button('view','personal').click()
  await page.getByLabel('Task').selectOption('json')
  assert.deepEqual((await ids()).sort(),['q35-4','q35-9'])
  await button('view','top').click()
  assert.deepEqual(await ids(),['q35-9','q35-4'])
  const row = button('model','q35-9')
  assert.match(await row.innerText(),/63 tokens\/s · 9 Aug 2025\s+3 of 3 passed · 7 Aug 2025/)
  assert.doesNotMatch(await row.innerText(),/Cooking|Cooked/)
  assert.match(await page.locator('.catalog-why').innerText(),/separate tests/)
  await capture('explore-speed-and-answers')
  await row.press('Enter')
  const body = await dialog.innerText()
  assert.match(body,/Cooked · JSON extraction · 7 Aug 2025[\s\S]*3 of 3 passed[\s\S]*2 tokens\/s/)
  assert.match(body,/Cooked · Deep chat · 9 Aug 2025[\s\S]*Find two records/)
  assert.match(body,/Latest matching speed · 63 tokens\/s\s+Deep chat test · 9 Aug 2025 · 12:00\. This clears the 3 tokens\/s minimum/)
  assert.match(body,/Already downloaded · About 98 s/)
  await capture('explore-speed-and-answers-file')
  await page.keyboard.press('Escape')
  await page.setViewportSize({width:320,height:640})
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await capture('explore-speed-and-answers-narrow')
  await button('view','all').click()
  const slow = button('model','q35-2')
  assert.match(await slow.innerText(),/Too slow\s+2\.5 tokens\/s[\s\S]*3 of 3 passed/)
  await slow.click()
  assert.match(await dialog.innerText(),/2\.5 tokens\/s\s+Deep chat test[\s\S]*Below the 3 tokens\/s minimum[\s\S]*Review test on Home/)
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('explore-speed-limit-narrow')
  assert.deepEqual(await calls('start'),[])
})

test('a passing chat clue under the writing minimum explains an empty task list',async t=>{
  const data = indexFixture()
  const chat = answer(data,'q35-9',true,2.5)
  const row = entry(data,'q35-9')
  row.setup.timing = 'tooSlow'
  assert(chat.checks.find(c=>c.name==='Extract JSON').passed)
  const {page,button,dialog} = await visit(t,data)
  await page.getByLabel('Task').selectOption('json')
  for (const view of ['personal','top']) {
    await button('view',view).click()
    assert.equal(await page.locator('.catalog-row').count(),0)
    assert.equal(await page.locator('.catalog-empty h2').innerText(),view==='top'?'No tests to rank':'No file qualifies for JSON extraction')
    assert.match(await page.locator('.catalog-empty').innerText(),/under 3 tokens\/s/)
  }
  await button('all').click()
  await button('model','q35-9').click()
  assert.match(await dialog.innerText(),/Latest matching speed · 2\.5 tokens\/s[\s\S]*Extract JSON passed[\s\S]*Find two records[\s\S]*Review test on Home/)
})

test('a slow chat verdict never invents a missed answer beside a passing question',async t=>{
  const data = indexFixture()
  const chat = answer(data,'q35-9',false,2.5)
  Object.assign(chat.verdict,{grade:'cooked',reason:'verySlow'})
  const {page,button,dialog,capture} = await visit(t,data)
  await page.setViewportSize({width:320,height:640})
  await page.getByLabel('Task').selectOption('json')
  await button('model','q35-9').press('Enter')
  assert.match(await dialog.innerText(),/Extract JSON passed\. Writing was under 3 tokens\/s in the full chat test\.[\s\S]*6 of 6 passed[\s\S]*2\.5 tokens\/s/)
  assert(await dialog.getByText('3 tokens/s',{exact:true}).evaluate(el=>el.getClientRects().length===1))
  assert.doesNotMatch(await dialog.innerText(),/missed a check|fell short|didn’t pass/)
  await capture('explore-task-slow-chat-320')
})

test('an early stop offers the missing task directly and returns to the selected file on Home',async t=>{
  const data = indexFixture()
  const deep = answer(data,'q35-9',true)
  deep.checks.length = 3
  deep.checks[0].passed = deep.checks[1].passed = false
  deep.verdict.passed = 1
  const {page,button,dialog,action,capture,calls} = await visit(t,data)
  assert.match(await button('model','q35-9').innerText(),/Deep chat · 1 passed, 2 failed, 3 skipped\s+21 tokens\/s/)
  const task = page.getByLabel('Task')
  await button('view','personal').press('Enter')
  await task.selectOption('recall')
  const empty = page.locator('.catalog-empty')
  assert.match(await empty.innerText(),/“Find two records” was never asked[\s\S]*three-question Record lookup test on Home/)
  assert(await task.evaluate(el=>el===document.activeElement))
  await capture('explore-skipped-records')
  await action('theme').click()
  await page.setViewportSize({width:320,height:640})
  await button('view','top').press('Enter')
  assert.match(await empty.innerText(),/Chat stopped early/)
  assert.doesNotMatch(await page.locator('.catalog').innerText(),/Each file passed/)
  await capture('explore-skipped-narrow')
  const browse = await button('all').boundingBox()
  assert(browse.y+browse.height<=640,`Browse ends at ${browse.y+browse.height}`)
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await button('all').press('Enter')
  assert.equal(await task.inputValue(),'recall')
  const file = button('model','q35-9')
  assert.match(await file.innerText(),/Deep chat/)
  await file.press('Enter')
  assert.match(await dialog.innerText(),/Deep chat stopped early.*“Find two records” was never asked/)
  assert.doesNotMatch(await dialog.innerText(),/Review a Deep retest/)
  assert.match(await dialog.innerText(),/Record lookup · 3 questions\s+Already downloaded · Allow/)
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  assert((await button('choose').boundingBox()).height>=36)
  await capture('explore-skipped-file')
  await button('choose').press('Enter')
  await page.locator('.decision').waitFor()
  const choices = (await calls('home')).at(-1).choices
  assert.equal(choices.level,'recall')
  assert.equal(choices.selected,'q35-9')
  await action('explore').press('Enter')
  assert.equal(await task.inputValue(),'recall')
  assert.match(await empty.innerText(),/Chat stopped early/)
  await task.selectOption('chat')
  assert.equal((await calls('browse')).at(-1).choices.level,'quick')
  for (const name of ['reserve_refresh','open_source','start']) assert.deepEqual(await calls(name),[])
})

test('a skipped task uses the last attempt, without repairing an incomplete reference from chat',async t=>{
  const data = indexFixture()
  const deep = answer(data,'q35-9',true,45)
  const prior = {...structuredClone(deep),id:'previous',at:Date.parse('2025-08-02T16:00:00Z'),decode:19}
  prior.checks[4].detail = 'Both totals matched.'
  deep.checks.length = 3
  deep.checks[0].passed = deep.checks[1].passed = false
  deep.verdict.passed = 1
  const row = entry(data,'q35-9')
  row.taskRuns = [prior]
  row.taskRunIds = Object.fromEntries(prior.checks.slice(3).map(c=>[c.name,prior.id]))
  answer(data,'q35-4')
  entry(data,'q35-4').taskRunIds = {'Calculate totals':'missing'}
  const {page,button,dialog} = await visit(t,data)
  await button('view','top').click()
  await page.getByLabel('Task').selectOption('math')
  const item = button('model','q35-9')
  await item.waitFor()
  assert.equal(await page.locator('.catalog-row').count(),1)
  assert.match(await item.innerText(),/19 tokens\/s\s+Passed this check · 2 Aug 2025/)
  await item.click()
  assert.match(await dialog.locator('.sheet-body > p').first().innerText(),/Calculate totals passed\.[\s\S]*Both totals matched\./)
  assert.match(await dialog.innerText(),/1 passed, 2 failed, 3 skipped/)
})

test('the comparison reports individual changes only for matched local checks',async t=>{
  const data = indexFixture()
  answer(data,'q35-9',true,54)
  answer(data,'q35-9-q5_k_m',false,49)
  answer(data,'q35-9-q8_0',false,42).apps = ['game']
  const {dialog,button,capture} = await visit(t,data)
  await button('view','all').click()
  await button('model','q35-9').click()
  assert.match(await dialog.innerText(),/Q4_K_M and Q5_K_M differed on “Find two records”/)
  assert.match(await dialog.locator('.options').innerText(),/49 tokens\/s/)
  await dialog.locator('.options').scrollIntoViewIfNeeded()
  await capture('explore-precision-comparison-fixture')
  await dialog.locator('[data-id="q35-9-q8_0"]').click()
  assert.doesNotMatch(await dialog.innerText(),/differed on|same result/)
})

test('older checks stay in For you with a qualified comparison and no speed ranking',async t=>{
  const data = indexFixture()
  delete answer(data,'q35-9').environment
  delete answer(data,'q35-9-q5_k_m').environment
  answer(data,'q35-9-q8_0').environment.status = 'unknown'
  const {page,dialog,button,capture} = await visit(t,data)
  assert.equal(await page.locator('.catalog-row').count(),3)
  await button('model','q35-9').click()
  assert.match(await dialog.innerText(),/Q4_K_M and Q5_K_M had the same result.*didn’t track open apps/)
  await capture('explore-legacy-conditions')
  assert.doesNotMatch(await dialog.innerText(),/Same settings and app categories/)
  await dialog.locator('[data-id="q35-9-q8_0"]').click()
  assert.match(await dialog.innerText(),/App readings were incomplete/)
  assert.doesNotMatch(await dialog.innerText(),/differed on|same result|Same settings and app categories/)
  await page.keyboard.press('Escape')
  await button('view','top').click()
  assert.match(await page.locator('.catalog-empty').innerText(),/No tests to rank/)
})

test('an interrupted current scan cannot confirm a match even when the lists are empty',async t=>{
  const data = indexFixture()
  data.machine.apps = []
  answer(data,'q35-9')
  data.machine.appsKnown = false
  const {page,dialog,button,capture} = await visit(t,data)
  await button('model','q35-9').click()
  assert.match(await dialog.innerText(),/couldn’t check which apps are open now/)
  assert.doesNotMatch(await dialog.innerText(),/Same settings|Different kinds of apps/)
  await page.keyboard.press('Escape')
  await button('view','top').click()
  assert.equal(await page.locator('.catalog-empty h2').innerText(),'Can’t check open apps')
  assert.match(await page.locator('.catalog-empty').innerText(),/Reopen Models/)
  await capture('explore-unknown-apps')
})

test('an unreported Vulkan driver is disclosed in Top and on the file',async t=>{
  const data = indexFixture()
  const run = answer(data,'q35-9')
  const gpu = data.machine.gpus.find(g=>g.name===run.gpu)
  gpu.backend = run.backend = entry(data,'q35-9').setup.backend = 'vulkan'
  gpu.driver = run.environment.driver = null
  const {page,dialog,button,capture} = await visit(t,data)
  await button('view','top').click()
  assert.match(await page.locator('.catalog-why').innerText(),/Graphics driver versions weren’t available/)
  await capture('explore-vulkan-no-driver')
  await button('model','q35-9').click()
  assert.match(await dialog.innerText(),/Graphics driver versions weren’t available/)
  await capture('explore-vulkan-file')
})

test('a shared early stop never counts as evidence for a skipped question',async t=>{
  const data = indexFixture()
  for (const id of ['q35-9','q35-9-q5_k_m']) {
    const a = answer(data,id,true)
    a.checks.pop()
    a.checks[1].passed = a.checks[4].passed = false
    a.verdict.passed = 3
  }
  answer(data,'q35-9-q8_0',true)
  const {dialog,button} = await visit(t,data)
  await button('model','q35-9').click()
  assert.match(await dialog.innerText(),/Q4_K_M and Q5_K_M had the same result on all 5 checks attempted. Each skipped 1 of 6/)
})

test('different files of a model show their own cost and never auto-accept a replacement',async t=>{
  const {page,button,action,calls,dialog} = await visit(t)
  await page.getByLabel('Conversation length').selectOption('8192')
  await button('model','q35-9').click()
  assert.match(await dialog.innerText(),/8,192 tokens/)
  await dialog.locator('[data-id="q35-9-q5_k_m"]').click()
  assert.match(await dialog.locator('h2').innerText(),/Q5_K_M/)
  assert.match(await dialog.innerText(),/download/)
  await page.evaluate(()=>{ window.swapped = true })
  await button('choose').click()
  await page.getByRole('heading',{name:'File changed'}).waitFor()
  const selected = (await calls('home')).at(-1).choices
  assert.equal(selected.selected,'q35-9-q5_k_m')
  assert.equal(selected.context,8192)
  assert.equal(selected.layers,null)
  assert.equal(await action('test').count(),0)
  assert.deepEqual(await calls('start'),[])
})

test('the installed smoke route reaches the exact Auto choice without asking for data or starting a job',async t=>{
  const {calls,page} = await visit(t,indexFixture(),{smoke:'explore'})
  assert.deepEqual((await calls('rendered')).at(-1),{ready:true,completed:true,reason:'explore',display:undefined})
  assert.equal((await calls('home')).at(-1).choices.selected,'q25-05')
  assert.equal((await calls('browse'))[0].refreshId,null)
  assert.equal(await page.locator('.decision h1').innerText(),entry(indexFixture(),'q25-05').setup.model.title)
  assert.deepEqual(await calls('start'),[])
})

function repairs() {
  const index = indexFixture()
  const c = index.coding = codingFixture().coding
  for (const p of c.report.study.rows) {
    const m = entry(index,p.modelId==='large'?'q4-35':'q35-9').setup.model
    Object.assign(p,{modelId:m.id,quant:m.quant,title:m.title,identity:m.files.map(f=>f.sha256).join('.')})
  }
  return index
}

test('a retry preserves the requested task and context, while coding restores the previous chat level',async t=>{
  const {page,action,button,calls,dialog,capture} = await visit(t,repairs())
  await action('home').click()
  await action('levels').click()
  await dialog.locator('[data-action="level"][data-value="standard"]').click()
  await action('explore').click()
  await page.getByLabel('Conversation length').selectOption('8192')
  const task = page.getByLabel('Task')
  await task.selectOption('tools')
  assert.equal((await calls('browse')).at(-1).choices.level,'tools')
  await page.evaluate(()=>{
    const api = window.__TAURI__.core
    const next = api.invoke
    let reads = 0
    api.invoke = async(name,args)=>{
      const result = await next(name,args)
      if (name==='browse' && args.choices.level==='math') {
        if (!reads++) throw new Error('Gauge couldn’t read the saved file list.')
        if (reads===2) result.choices.level = 'tools'
      }
      return result
    }
  })
  await task.selectOption('math')
  await page.getByText('Gauge couldn’t read the saved file list.',{exact:true}).waitFor()
  assert(await button('retry').evaluate(el=>el===document.activeElement))
  await button('retry').press('Enter')
  await page.getByText('The index used a different test. Your selection is Arithmetic.',{exact:true}).waitFor()
  assert.equal(await button('choose').count(),0)
  await capture('explore-task-mismatch-fixture')
  await button('retry').press('Enter')
  assert.equal(await task.inputValue(),'math')
  for (const request of (await calls('browse')).slice(-3)) {
    assert.equal(request.choices.level,'math')
    assert.equal(request.choices.context,8192)
    assert.equal(request.refreshId,null)
  }
  await button('view','top').click()
  await task.selectOption('code')
  assert.equal((await calls('browse')).at(-1).choices.level,'standard')
  await button('view','all').click()
  assert.equal(await task.inputValue(),'chat')
  assert.equal(await task.locator('option[value="code"]').count(),0)
  await button('model','q35-9').click()
  assert.match(await dialog.innerText(),/Standard · Allow/)
  await page.keyboard.press('Escape')
  await button('view','personal').click()
  await task.selectOption('tools')
  await page.evaluate(()=>{ window.index.coding = null })
  await task.selectOption('code')
  assert.equal(await task.inputValue(),'chat')
  assert.equal(await task.locator('option[value="code"]').count(),0)
  assert.equal((await calls('browse')).at(-1).choices.level,'standard')
  assert.deepEqual(await calls('start'),[])
})

test('a direct Harnesses visit starts with the full directory and keeps Tool requests for Models',async t=>{
  const data = indexFixture()
  answer(data,'q35-9')
  const ui = await open(browser,{index:data})
  t.after(ui.close)
  const {page} = ui
  await page.evaluate(async()=>{
    const {Explorer} = await import('./explore.js')
    const root = document.getElementById('workspace')
    const sheet = document.getElementById('sheet')
    new Explorer(root,sheet,{...window.index.choices,level:'tools'},[],spec=>{window.selected=spec},()=>{},{section:'harness'})
  })
  const pressed = page.locator('.catalog-tabs [aria-pressed="true"]')
  assert.equal(await pressed.getAttribute('data-id'),'all')
  await page.locator('[data-index="tool"][data-id="opencode"]').waitFor()
  await page.locator('[data-index="section"][data-id="models"]').press('Enter')
  assert.equal(await pressed.getAttribute('data-id'),'all')
  assert.equal(await page.getByLabel('Task').inputValue(),'tools')
  await page.locator('[data-index="model"][data-id="q35-9"]').press('Enter')
  await page.locator('[data-index="choose"]').press('Enter')
  assert.equal(await page.evaluate(()=>window.selected.level),'tools')
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='browse').length),1)
})

test('All counts each exact file with a repair study once, even without a writing test',async t=>{
  const index = repairs()
  for (const row of index.rows) row.setup.last = null
  const {page,button,dialog,capture} = await visit(t,index)
  await button('view','all').press('Enter')
  assert.match(await page.locator('.catalog-summary').innerText(),/2 measured here/)
  assert.equal(await page.locator('.catalog-row').filter({hasText:'Code tested'}).count(),2)
  assert.match(await button('model','q35-9').innerText(),/Code tested/)
  assert.match(await button('model','q4-35').innerText(),/Code tested/)
  await button('model','q35-9').press('Enter')
  await dialog.getByRole('heading',{name:'Code repairs'}).waitFor()
  assert.match(await dialog.innerText(),/hidden tests/)
  await capture('repairs-only-file')
})

for (const [reason,expect] of [
  ['driver',/Driver changed or unknown.*current graphics driver/s],
  ['blocked',/Aider · Qwen4.*Keep at least 128 MiB free.*saves tests/s],
  ['tie',/Two pairs tied.*Total times matched/s],
  ['missed',/No repair passed.*hidden check/s],
]) {
  test(`For you tells me why repairs made no pick · ${reason}`,async t=>{
    const index = repairs()
    const c = index.coding
    const {rows} = c.report.study
    if (reason!=='blocked') c.advice.pick = null
    if (reason==='driver') c.advice.sameDriver = false
    if (reason==='blocked') c.blocked = 'Keep at least 128 MiB free on the drive where Gauge saves tests.'
    if (reason==='tie') rows[2] = {...rows[3],client:rows[2].client}
    if (reason==='missed') for (const row of rows) Object.assign(row,{solved:0,reliable:0})
    const {page,button,capture} = await visit(t,index)
    await button('view','personal').click()
    await page.getByLabel('Task').selectOption('code')
    assert.match(await page.locator('.catalog-empty').innerText(),expect)
    assert.equal(await page.locator('.catalog-row').count(),0)
    await capture('repairs-empty-'+reason)
    if (reason==='missed') {
      await button('view','top').click()
      assert.match(await page.locator('.catalog-empty').innerText(),expect)
    }
    await button('comparison').press('Enter')
    await page.locator('.ranking').waitFor()
  })
}

test('a repair row names a tool, distinct problems and real study context, separate from attempts',async t=>{
  const {page,button,capture,dialog} = await visit(t,repairs())
  await button('view','top').click()
  await page.getByLabel('Task').selectOption('code')
  assert.match(await page.locator('.catalog-summary').innerText(),/16,384 tokens/)
  assert.equal(await page.locator('select[data-filter="context"]').count(),0)
  const first = page.locator('.catalog-row').first()
  assert.match(await first.innerText(),/Aider/)
  assert.match(await first.innerText(),/3\/5 repairs solved twice/)
  assert.match(await first.innerText(),/7\/10 attempts passed/)
  await capture('explore-repairs-fixture')
  await first.click()
  assert.match(await dialog.locator('h2').innerText(),/Aider · Qwen4/)
  assert.match(await dialog.innerText(),/3 of 5 repairs/)
  await page.keyboard.press('Escape')
  await button('view','personal').click()
  assert.equal(await page.locator('.catalog-row').count(),1)
  await button('section','harness').click()
  assert.match(await button('tool','opencode').innerText(),/Measured here/)
  await button('tool','aider').click()
  assert.match(await dialog.innerText(),/Code repairs on this computer/)
  await capture('explore-harness-measured-fixture')
  await dialog.locator('[data-index="comparison"]').click()
  await page.locator('.ranking').waitFor()
})

test('a ticket opened from Explore returns to its exact repair even if Home has no study',async t=>{
  const index = repairs()
  const {page,button,dialog,calls,capture} = await visit(t,index,{data:fixture()})
  await button('view','top').click()
  await page.getByLabel('Task').selectOption('code')
  await page.locator('.catalog-row').first().press('Enter')
  const from = await dialog.locator('h2').innerText()
  assert.match(from,/Aider · Qwen4/)
  await dialog.getByRole('button',{name:'Kitchen ticket'}).press('Enter')
  assert.deepEqual(await calls('preview_ticket'),[{source:{kind:'coding',id:index.coding.report.study.id,row:3}}])
  // A failed preview still has to return to the supplying study.
  await dialog.getByText(/Couldn’t prepare/).waitFor()
  await dialog.getByRole('button',{name:'Back'}).press('Enter')
  assert.equal(await dialog.locator('h2').innerText(),from)
  assert.match(await dialog.innerText(),/3 of 5 repairs/)
  await capture('ticket-explore-back')
  await page.keyboard.press('Escape')
  assert.equal(await page.getByLabel('Task').inputValue(),'code')
})

test('only the exact file can inherit repair scores',async t=>{
  const index = indexFixture()
  const c = index.coding = codingFixture().coding
  for (const p of c.report.study.rows) {
    const m = entry(index,'q35-9').setup.model
    Object.assign(p,{modelId:m.id,quant:m.quant,title:m.title})
  }
  const {page,button,capture} = await visit(t,index)
  await button('view','top').click()
  await page.getByLabel('Task').selectOption('code')
  assert.equal(await page.locator('.catalog-row').count(),0)
  assert.match(await page.locator('.catalog-empty').innerText(),/No match for repairs/)
  await capture('explore-repairs-empty-fixture')
  await button('comparison').click()
  await page.locator('.ranking').waitFor()
})

test('no confirmed releases or gains leaves both lists empty with access to all files',async t=>{
  const index = indexFixture()
  for (const family of index.families.families) family.released = null
  const source = entry(index,'q35-9').setup.model.source
  index.trends = {captures:2,since:'2026-11-30',through:'2026-12-07',
    likes:{[source]:{from:10,to:10}},stars:{}}
  const {page,button,capture,calls} = await visit(t,index)
  await page.clock.setFixedTime(new Date(index.families.asOf))
  for (const [view,reason] of [['new','No recent releases'],['hot','No gain in likes']]) {
    await button('view',view).click()
    assert.equal(await page.locator('.catalog-row').count(),0)
    assert.equal(await page.locator('.catalog-empty h2').innerText(),reason)
    await capture('explore-'+view+'-empty-fixture')
    await button('all').press('Enter')
    assert.equal(await page.locator('.catalog-row').count(),catalog.models.length)
  }
  assert.equal((await calls('browse')).length,1)
  assert.deepEqual(await calls('reserve_refresh'),[])
})

test('Hot deduplicates upstream models and reports observed gains only',async t=>{
  const index = indexFixture()
  const source = id => entry(index,id).setup.model.source
  index.trends = {captures:8,since:'2026-11-30',through:'2026-12-07',
    likes:{[source('q35-9')]:{from:88,to:90},[source('q35-4')]:{from:19,to:28},[source('q35-2')]:{from:3,to:0}},
    stars:{'Aider-AI/aider':{from:101,to:102}}}
  const {page,button,capture} = await visit(t,index)
  await button('view','hot').click()
  const items = page.locator('.catalog-row')
  assert.equal(await items.count(),2)
  assert.match(await items.first().innerText(),/\+9/)
  assert.match(await page.locator('.catalog-why').innerText(),/30 Nov 2026 to 7 Dec 2026 UTC/)
  await capture('explore-two-observations-fixture')
  await button('section','harness').click()
  await button('view','hot').click()
  assert.equal(await items.count(),1)
  assert.match(await items.first().innerText(),/\+1 star/)
  await capture('explore-harness-hot-fixture')
})

test('a compatible engine that still needs downloading is listed without denying its install path',async t=>{
  const data = indexFixture()
  for (const row of data.rows) {
    row.setup.runtimeBytes = 25741203
    row.setup.last = row.answer = row.focused = null
  }
  const {button,calls,dialog,capture} = await visit(t,data)
  await button('section','runtime').click()
  await button('tool','llama-cpp').press('Enter')
  assert.equal(await dialog.locator('.kicker').textContent(),'Runtime · Listed')
  assert.match(await dialog.innerText(),/Home shows the download size/)
  assert.doesNotMatch(await dialog.innerText(),/won’t install/)
  assert.deepEqual(await calls('start'),[])
  await capture('explore-engine-pending-fixture')
})

test('a failed source stays beside the focused link without following a reader who moved away',async t=>{
  const {button,page,dialog,capture} = await visit(t)
  await page.setViewportSize({width:320,height:380})
  await page.evaluate(()=>{
    const api = window.__TAURI__.core
    const next = api.invoke
    window.sources = []
    api.invoke = (name,args)=>name==='open_source'
      ? new Promise((_,reject)=>window.sources.push(reject))
      : next(name,args)
  })
  await button('model','q35-9').press('Enter')
  const links = button('source')
  const note = dialog.locator('.source-error')
  await links.first().press('Enter')
  await page.evaluate(()=>window.sources[0]('No browser.'))
  await note.filter({hasText:'No browser.'}).waitFor()
  assert(await note.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight))
  assert(await links.first().evaluate(el=>el===document.activeElement &&
    el.getBoundingClientRect().top>=document.querySelector('.sheet-head').getBoundingClientRect().bottom))
  await capture('explore-source-failure-short-fixture')
  await page.keyboard.press('Tab')
  assert(await links.nth(1).evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Enter')
  await links.nth(2).press('Enter')
  await dialog.getByRole('button',{name:'Close',exact:true}).focus()
  await dialog.evaluate(el=>{el.scrollTop=0})
  await page.evaluate(()=>{
    window.sources[2]('Current failure.')
    window.sources[1]('Earlier failure.')
  })
  assert.equal(await note.innerText(),'Current failure. '+await links.nth(2).getAttribute('data-url'))
  assert.equal(await dialog.evaluate(el=>el.scrollTop),0)
  assert(await dialog.getByRole('button',{name:'Close',exact:true}).evaluate(el=>el===document.activeElement))
})

test('a model or tool source opens only by deliberate click, leaving a usable link on failure',async t=>{
  const {button,page,calls,dialog,capture} = await visit(t)
  await page.evaluate(()=>{
    const api = window.__TAURI__.core
    const next = api.invoke
    api.invoke = (name,args)=>{
      if (name!=='open_source') return next(name,args)
      window.commands.push({name,args})
      return Promise.reject('Unable to open your browser.')
    }
  })
  await button('section','harness').click()
  await button('tool','opencode').waitFor()
  await capture('explore-harness-list-fixture')
  await button('tool','opencode').click()
  assert.equal(await dialog.locator('.kicker').textContent(),'Harness · Listed')
  assert.match(await dialog.innerText(),/Gauge won’t install or start it/)
  await capture('explore-harness-detail-fixture')
  const link = button('source').first()
  const url = await link.getAttribute('data-url')
  assert.deepEqual(await calls('open_source'),[])
  await link.press('Enter')
  assert.deepEqual(await calls('open_source'),[{url}])
  assert((await dialog.innerText()).includes(url))
  await capture('explore-source-error-fixture')
  await page.keyboard.press('Escape')
  await button('tool','nemoclaw').click()
  assert.equal(await dialog.locator('.kicker').textContent(),'Bundle · Listed')
  await capture('explore-bundle-detail-fixture')
  await page.keyboard.press('Escape')
  await button('section','runtime').click()
  await button('tool','llama-cpp').waitFor()
  await capture('explore-runtime-list-fixture')
  await button('tool','llama-cpp').click()
  assert.equal(await dialog.locator('.kicker').textContent(),'Runtime · Measured here')
  await capture('explore-runtime-detail-fixture')
  await page.keyboard.press('Escape')
  await button('section','benchmark').click()
  await button('tool').first().click()
  assert.match(await dialog.innerText(),/What it tests/)
  await capture('explore-benchmark-detail-fixture')
})

test('a failed project setup is readable offline and never becomes a local run', async t=>{
  const {page,button,calls,capture,action} = await visit(t)
  await button('section','benchmark').click()
  await capture('benchmark-list')
  await button('view','hot').press('Enter')
  assert.equal(await button('study').count(),0)
  await button('view','all').press('Enter')
  const search = page.locator('input[type="search"]')
  await search.fill('Terminal-Bench')
  assert.equal(await button('study').count(),0)
  await search.fill('burnt 9B')
  assert.equal(await button('tool').count(),0)
  await button('study').press('Enter')
  const article = page.getByRole('article',{name:'The Burnt Pile'})
  assert.equal(await page.evaluate(()=>document.activeElement.id),'study-title')
  const rows = article.locator('tbody tr:has(td)')
  assert.equal(await rows.count(),4)
  assert.deepEqual(await article.locator('tbody td').allTextContents(),[
    '51.8 tokens/s','0 of 10','35.4 tokens/s','6 of 10',
    '53.5 tokens/s','0 of 10','35.6 tokens/s','5 of 10',
  ])
  assert.match(await article.innerText(),/13 Dec 2026 UTC/)
  assert.match(await article.innerText(),/15 Dec 2026/)
  await capture('burnt-pile')
  const calendar = article.locator('summary').first()
  await calendar.press('Enter')
  assert.match(await article.innerText(),/\[11, 13\], \[3, 5\], \[4, 7\]/)
  await article.locator('summary').last().press('Space')
  assert.deepEqual(await article.locator('details').last().locator('dl > *').allTextContents(),[
    'OpenCode','Qwen3.5 9B solved 2 of 10 Qwen4 35B A3B solved 6 of 10',
    'Aider','Qwen3.5 9B solved 0 of 10 Qwen4 35B A3B solved 4 of 10',
  ])
  await capture('burnt-pile-detail')
  for (const width of [960,801,800,610,550,414,360,320]) {
    if (width===960) await action('theme').click()
    await page.setViewportSize({width,height:670})
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`overflow at ${width}`)
    const gap = await rows.first().evaluate(tr=>{
      const [rate,solved] = tr.querySelectorAll('td')
      const text = document.createRange()
      text.selectNodeContents(solved)
      return text.getBoundingClientRect().left-rate.getBoundingClientRect().right
    })
    assert(gap>=16,`${gap}px between speed and attempts at ${width}`)
    assert.deepEqual(await article.locator('[scope="rowgroup"]:visible').allTextContents(),['OpenCode','Aider'])
    if ([960,414,320].includes(width)) await capture(`burnt-pile-${width}`)
  }
  await button('benchmarks').press('Enter')
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.index),'study')
  assert.equal(await search.inputValue(),'burnt 9B')
  await page.locator('select[data-filter="section"]').selectOption('models')
  assert.equal(await article.count(),0)
  await page.locator('select[data-filter="section"]').selectOption('benchmark')
  assert.equal(await button('study').count(),1)
  await capture('benchmark-small')
  await button('study').click()
  await page.setViewportSize({width:1100,height:680})
  await button('section','runtime').click()
  assert.equal(await article.count(),0)
  assert.equal((await calls('browse')).length,1)
  for (const key of ['open_source','start','reserve_refresh']) assert.deepEqual(await calls(key),[])
})

test('a speed recheck keeps missing driver evidence distinct from a known change',async t=>{
  const data = indexFixture()
  for (const id of ['q35-9','q35-2','q35-4']) {
    const trial = answer(data,id,false,2)
    Object.assign(trial.verdict,{grade:'cooked',reason:'verySlow'})
    if (id==='q35-9') trial.environment.driver = null
    if (id==='q35-2') delete trial.environment
  }
  const {page,button,dialog} = await visit(t,data)
  for (const [id,reason] of [['q35-9','couldn’t verify the graphics driver'],['q35-2','didn’t track open apps'],['q35-4','no matching speed']]) {
    const row = button('model',id)
    assert.match(await row.innerText(),/Recheck speed/)
    await row.press('Enter')
    const message = (await dialog.innerText()).split('Review a Quick retest')[0]
    assert(message.includes(reason),message)
    assert.doesNotMatch(message,/driver has changed/)
    await page.keyboard.press('Escape')
  }
})

test('a file quotes each memory pool after the reserve at the same reading as the file mark',async t=>{
  const data = indexFixture()
  const {page,button,dialog,capture,calls} = await visit(t,data)
  const row = button('model','q35-9')
  assert.match(await row.locator('.capacity').getAttribute('title'),/5\.7\sGiB of 10\.0\sGiB/)
  await row.press('Enter')
  const table = dialog.getByRole('table',{name:'Estimated memory use'})
  const text = () => table.innerText().then(t=>t.replace(/\s+/g,' '))
  assert.equal(await text(),'Memory Estimated need Available Graphics 5.7 GiB 10.0 GiB System 0.9 GiB 13.0 GiB')
  const finding = () => dialog.locator('p:has(+ .file-memory)').innerText()
  assert.match(await finding(),/It should fit\. Loading may temporarily use 5\.7\sGiB of system memory, within the space left after the reserve for other apps/)
  assert.match(await dialog.innerText(),/Memory checked 14 Dec 2026 · 23:57/)
  await capture('explore-budget-file')
  await page.keyboard.press('Escape')
  await page.setViewportSize({width:320,height:720})
  await button('model','q3-coder').press('Enter')
  assert.equal(await text(),'Memory Estimated need Available Graphics 9.8 GiB 10.0 GiB System 9.0 GiB 13.0 GiB')
  assert.match(await finding(),/should fit while running\. Loading may temporarily use 17\.8\sGiB of system memory, above the 13\.0\sGiB available after the reserve/)
  assert.match(await finding(),/may still load if Windows frees cached file pages/)
  assert.equal((await dialog.innerText()).match(/17\.8\sGiB/g).length,1)
  assert.equal(await button('choose').innerText(),'Check fit on Home')
  assert.match(await dialog.innerText(),/may still load.*Check fit on Home.*17\.3\sGiB download/s)
  assert(await dialog.getByText(/17\.3\sGiB download/).evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight))
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('explore-budget-split-320')
  await page.setViewportSize({width:1220,height:820})
  await capture('explore-budget-split')
  assert.deepEqual(await calls('start'),[])
})

test('loading can dip into the reserve without exhausting free RAM or ruling out the file',async t=>{
  const data = indexFixture()
  const {setup} = entry(data,'q3-coder')
  data.machine.ramAvailable = setup.loadingRam
  const {page,button,dialog,capture} = await visit(t,data)
  await page.setViewportSize({width:320,height:720})
  await button('model','q3-coder').press('Enter')
  assert.match(await dialog.innerText(),/Check fit on Home.*After reserving space for other apps, 15\.8\sGiB is available\. Loading may temporarily use 17\.8\sGiB of system memory and dip into that reserve/s)
  assert.match(await dialog.getByRole('table').innerText(),/System\s+9\.0\sGiB\s+15\.8\sGiB/)
  assert.equal(await button('choose').innerText(),'Check fit on Home')
  await capture('explore-budget-reserve-320')
})

test('one byte around the reserve limit never looks like an exact fit',async t=>{
  const data = indexFixture()
  for (const [id,extra] of [['q35-9',1],['q35-2',0],['q35-4',-1]]) {
    const {setup} = entry(data,id)
    setup.gpuNeeded = data.machine.gpus[0].free-setup.reserveGpu+extra
    setup.blocked = extra>0?'gpu':null
  }
  const {page,button,dialog,capture} = await visit(t,data)
  await page.setViewportSize({width:320,height:700})
  for (const [id,note] of [['q35-9',''],['q35-2',' Exact fit'],['q35-4',' <0.1 GiB left']]) {
    const row = button('model',id)
    if (id==='q35-9') assert.match(await row.innerText(),/<0\.1\sGiB short · GPU/)
    await row.press('Enter')
    const graphics = dialog.getByRole('row',{name:/Graphics/})
    assert.equal((await graphics.innerText()).replace(/\s+/g,' '),'Graphics 10.0 GiB 10.0 GiB'+note)
    assert.match(await dialog.innerText(),id==='q35-9'?/graphics figures match only after rounding/:/It should fit/)
    assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
    if (id==='q35-9') {
      assert.match(await dialog.locator('.obstacle').innerText(),/short by less than 0\.1\u00a0GiB.*Close other apps/)
      assert.equal((await dialog.innerText()).match(/short/g).length,1)
      assert.doesNotMatch(await dialog.innerText(),/It won’t fit|It should fit/)
      assert.equal(await button('choose').count(),0)
      await capture('explore-budget-short-byte-320')
    }
    await page.keyboard.press('Escape')
  }
})

test('ambiguous cards and missing system readings stay unknown while a processor fallback has one budget',async t=>{
  const data = indexFixture()
  data.machine.gpus.push({...data.machine.gpus[0],index:2,free:3*GiB})
  entry(data,'q35-9').setup.blocked='gpuUnknown'
  for (const id of ['q35-2','q35-4']) {
    Object.assign(entry(data,id).setup,{backend:'cpu',gpu:null,layers:0,gpuNeeded:0,reserveGpu:0,
      ramNeeded:3*GiB,graphicsIssue:'cudaDriver',loadingRam:null,blocked:id==='q35-4'?'memoryUnknown':null})
  }
  const {page,button,dialog,capture} = await visit(t,data)
  await button('model','q35-9').press('Enter')
  assert.match(await dialog.innerText(),/Graphics\s+5\.7\sGiB\s+Unknown/)
  assert.doesNotMatch(await dialog.innerText(),/should fit|0\.0\sGiB short/)
  assert.equal(await button('choose').innerText(),'Check processor instead')
  await page.keyboard.press('Escape')
  await button('model','q35-4').press('Enter')
  assert.match(await dialog.innerText(),/System\s+3\.0\sGiB\s+Unknown/)
  assert.equal(await button('choose').count(),0)
  await page.keyboard.press('Escape')
  await button('model','q35-2').press('Enter')
  const table = dialog.getByRole('table')
  assert.match(await table.innerText(),/System\s+3\.0\sGiB\s+13\.0\sGiB/)
  assert.equal(await table.getByRole('rowheader').count(),1)
  assert.match(await dialog.innerText(),/should fit on your processor/)
  await capture('explore-budget-processor')
})

test('shared memory has one reserve even when the device reports no separate free memory',async t=>{
  const data = indexFixture()
  const {setup} = entry(data,'q35-2')
  data.machine.unified = true
  Object.assign(data.machine.gpus[0],{backend:'metal',free:null,total:null})
  Object.assign(setup,{backend:'metal',gpuNeeded:0,reserveGpu:0,ramNeeded:2*GiB,loadingRam:null})
  const {page,button,dialog,capture} = await visit(t,data)
  await page.setViewportSize({width:320,height:640})
  const row = button('model','q35-2')
  assert.match(await row.locator('.capacity').getAttribute('title'),/2\.0\sGiB of 13\.0\sGiB available for the model in shared/)
  await row.press('Enter')
  const table = dialog.getByRole('table')
  assert.match(await table.innerText(),/Shared\s+2\.0\sGiB\s+13\.0\sGiB/)
  assert.equal(await table.getByRole('rowheader').count(),1)
  assert.match(await dialog.innerText(),/should fit/)
  await capture('explore-budget-shared-320')
})

test('a shortfall identifies the memory pool and never offers a blocked file',async t=>{
  const index = indexFixture()
  const r = entry(index,'q4-35')
  Object.assign(r.setup,{blocked:'memory',ramNeeded:index.machine.ramAvailable+GiB,reserveRam:2*GiB})
  const {page,button,calls,capture} = await visit(t,index)
  const row = button('model','q4-35')
  assert.match(await row.innerText(),/3.0\sGiB short · RAM/)
  assert.equal(await row.locator('.capacity svg').count(),0)
  await row.click()
  assert.match(await page.getByRole('dialog').innerText(),/system memory, including room for other apps/)
  assert.match(await page.getByRole('dialog').getByRole('table').innerText(),/System\s+16\.0\sGiB\s+13\.0\sGiB\s+3\.0\sGiB short/)
  assert.equal(await button('choose').count(),0)
  await capture('explore-over-budget-fixture')
  await page.keyboard.press('Escape')
  await page.getByRole('searchbox').fill('Qwen')
  assert.equal((await calls('home')).length,1)
})

test('a machine with too little installed memory gets a smaller alternative, never a request to close apps',async t=>{
  const index = indexFixture()
  const r = entry(index,'q4-35')
  Object.assign(r.setup,{blocked:'memory',ramNeeded:index.machine.ramTotal+GiB})
  const {button,dialog} = await visit(t,index)
  await button('model','q4-35').click()
  assert.match(await dialog.innerText(),/Try a smaller model/)
  assert.match(await dialog.innerText(),/15\.0\sGiB of 31\.1\sGiB was free at the last check/)
  assert.doesNotMatch(await dialog.innerText(),/Close other apps/)
})

async function deferredUpdate(page) {
  await page.evaluate(()=>{
    const api = window.__TAURI__.core
    const next = api.invoke
    api.invoke = (name,args)=>{
      if (name==='reserve_refresh') {
        window.commands.push({name,args})
        // Wait for this reservation's browse call, even after an earlier check.
        window.finish = undefined
        return new Promise(resolve=>{window.grant=resolve})
      }
      if (name==='cancel_refresh') {
        window.commands.push({name,args})
        return window.loseStop ? Promise.reject('Disconnected') : Promise.resolve()
      }
      if (name==='browse' && args.refreshId!==null) {
        window.commands.push({name,args})
        return new Promise((resolve,reject)=>{
          window.finish=(activityCurrent=true)=>resolve({...window.index, choices:args.choices,
            cache:{...window.index.cache,checkedAt:Date.now(),activityCurrent}})
          window.rejectUpdate=reject
        })
      }
      return next(name,args)
    }
  })
}

test('a completed index check distinguishes one observation from a missing activity update',async t=>{
  const {page,button,dialog,capture,calls} = await visit(t)
  await page.clock.setFixedTime(new Date('2026-12-16T00:15:00Z'))
  await deferredUpdate(page)
  await button('about').click()
  assert.match(await dialog.innerText(),/Bundled copy/)
  await capture('explore-index-bundled-fixture')
  await button('update').click()
  await page.evaluate(()=>window.grant('6'))
  await page.waitForFunction(()=>!!window.finish)
  await page.evaluate(()=>window.finish(false))
  await dialog.getByText(/No new activity readings/).waitFor()
  assert.match(await dialog.innerText(),/No readings/)
  await capture('explore-index-partial-fixture')
  await button('update').click()
  await page.evaluate(()=>window.grant('7'))
  await page.waitForFunction(()=>!!window.finish)
  await page.evaluate(()=>{
    Object.assign(window.index.trends,{captures:1,through:'2026-12-15'})
    window.finish()
  })
  await dialog.getByText(/Index and activity checked/).waitFor()
  assert.doesNotMatch(await dialog.innerText(),/Bundled copy|No readings|Historical/)
  await capture('explore-index-updated-fixture')
  await page.keyboard.press('Escape')
  await button('view','hot').click()
  assert.match(await page.locator('.catalog-empty').innerText(),/One day of counts.*15 Dec 2026 UTC.*first possible comparison is 22 Dec 2026 UTC/s)
  assert.equal(await page.locator('.catalog-row').count(),0)
  await capture('explore-one-snapshot-fixture')
  assert.deepEqual((await calls('browse')).map(a=>a.refreshId),[null,'6','7'])
  await page.clock.setFixedTime(new Date('2027-01-18T23:59:59Z'))
  await button('view','hot').press('Enter')
  assert.match(await page.locator('.catalog-why').innerText(),/Hugging Face likes seven days apart/)
  assert.match(await page.locator('.catalog-empty').innerText(),/One day of counts.*15 Dec 2026 UTC but none from a week earlier/s)
  assert.equal(await button('counts').innerText(),'Check GitHub for newer counts')
  assert.doesNotMatch(await page.locator('.catalog-empty').innerText(),/22 Dec 2026/)
  assert.equal(await page.locator('.catalog-row').count(),0)
  await button('about').click()
  await button('update').click()
  await page.evaluate(()=>window.grant('8'))
  await page.waitForFunction(()=>!!window.finish)
  await page.evaluate(()=>window.finish(true))
  await dialog.getByText(/Only past activity/).waitFor()
  assert.match(await dialog.innerText(),/15 Dec 2026 · Historical/)
  await capture('explore-index-historical-fixture')
  for (const name of ['cancel_refresh','open_source','start']) assert.deepEqual(await calls(name),[])
})

test('exiting before an update reservation resolves cannot open the network or replace another sheet',async t=>{
  const {page,button,dialog,calls} = await visit(t)
  await deferredUpdate(page)
  await button('about').click()
  await button('update').click()
  await page.keyboard.press('Escape')
  await button('model','q35-9').click()
  await page.evaluate(()=>window.grant('1'))
  await page.waitForFunction(()=>window.commands.some(c=>c.name==='cancel_refresh'))
  assert.deepEqual(await calls('cancel_refresh'),[{id:'1'}])
  assert.equal((await calls('browse')).length,1)
  assert.match(await dialog.locator('h2').innerText(),/Qwen3.5 9B/)
  assert.equal(await button('update').count(),0)
})

test('closing an online check and rereading locally never reuses an update ID or applies its late result',async t=>{
  const {page,button,calls} = await visit(t)
  await deferredUpdate(page)
  await button('about').click()
  await button('update').click()
  await page.evaluate(()=>window.grant('2'))
  await page.waitForFunction(()=>!!window.finish)
  await page.keyboard.press('Escape')
  await page.getByLabel('Conversation length').selectOption('32768')
  await page.evaluate(()=>window.finish())
  await button('model','q35-9').click()
  assert.match(await page.getByRole('dialog').innerText(),/32,768 tokens/)
  assert.deepEqual(await calls('cancel_refresh'),[{id:'2'}])
  assert.deepEqual((await calls('browse')).map(a=>a.refreshId),[null,'2',null])
  await page.keyboard.press('Escape')
  await button('about').click()
  assert.match(await page.getByRole('dialog').innerText(),/Bundled copy/)
})

test('cancel and completion race reports the actual winner',async t=>{
  const {page,button,calls,dialog,capture} = await visit(t)
  await deferredUpdate(page)
  await button('about').click()
  await button('update').click()
  await capture('explore-updating-fixture')
  await button('cancel').click()
  await page.evaluate(()=>window.grant('3'))
  await dialog.getByText(/cancelled before contacting/).waitFor()
  assert.equal((await calls('browse')).length,1)
  await capture('explore-cancelled-fixture')
  await button('update').click()
  await page.evaluate(()=>{ window.loseStop=true; window.grant('4') })
  await page.waitForFunction(()=>!!window.finish)
  await button('cancel').click()
  await dialog.getByText(/confirm the stop/).waitFor()
  assert(await button('cancel').isDisabled())
  await capture('explore-stop-unconfirmed-fixture')
  await page.evaluate(()=>window.finish())
  await dialog.getByText(/saved before the stop/).waitFor()
  assert.deepEqual(await calls('cancel_refresh'),[{id:'3'},{id:'4'}])
  await capture('explore-saved-fixture')
})

test('a network error preserves the dated copy and leaves offline navigation usable',async t=>{
  const index = indexFixture()
  index.catalogDate = '2025-12-10T00:00:00Z'
  index.cache.checkedAt = '2025-12-12T17:00:00Z'
  const {page,button,capture,dialog,calls} = await visit(t,index)
  await deferredUpdate(page)
  assert.match(await button('about').innerText(),/Older index/)
  await button('about').click()
  await capture('explore-stale-cache-fixture')
  await button('update').click()
  await page.evaluate(()=>window.grant('5'))
  await page.waitForFunction(()=>!!window.rejectUpdate)
  await page.evaluate(()=>window.rejectUpdate('GitHub is unavailable. <script>bad()</script>'))
  await dialog.getByText(/still browse/).waitFor()
  assert.match(await dialog.innerText(),/12 Dec 2025/)
  assert.equal(await dialog.locator('script').count(),0)
  await capture('explore-stale-offline-fixture')
  await page.keyboard.press('Escape')
  await button('model','q35-9').click()
  assert.match(await dialog.locator('h2').innerText(),/Qwen3.5 9B/)
  await capture('explore-offline-file-fixture')
  assert.deepEqual(await calls('start'),[])
})

test('the catalog recovers from a failed local read and navigation wins over a slow reply',async t=>{
  const {page,action,capture,calls} = await visit(t)
  await action('home').click()
  await page.locator('.decision').waitFor()
  await page.evaluate(()=>{
    const api = window.__TAURI__.core
    const next = api.invoke
    let request = 0
    api.invoke = (name,args)=>{
      if (name!=='browse') return next(name,args)
      if (!request++) return Promise.reject('The local index is unavailable.')
      if (request===2) return new Promise(resolve=>{ window.finish=()=>resolve(next(name,args)) })
      return next(name,args)
    }
  })
  await action('explore').click()
  await page.getByRole('heading',{name:'Can’t open the model index'}).waitFor()
  assert.equal(await page.locator('.focus .reason').innerText(),'Gauge needs the saved list to check which files fit on this computer.')
  assert.equal(await page.getByText('The local index is unavailable.').count(),0)
  await capture('explore-read-error-fixture')
  await page.getByRole('button',{name:'Reopen the index'}).press('Space')
  await page.getByText(/Checking which files fit/).waitFor()
  await capture('explore-loading-fixture')
  await action('home').click()
  await page.locator('.decision').waitFor()
  await page.evaluate(()=>window.finish())
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())))
  assert.equal(await page.locator('.catalog').count(),0)
  await action('explore').click()
  await page.locator('.catalog').waitFor()
  assert.deepEqual(await calls('start'),[])
})

test('a short window keeps the index error and keyboard retry together',async t=>{
  const {page,button,capture,calls} = await visit(t)
  await page.setViewportSize({width:320,height:320})
  await page.evaluate(()=>{
    const api = window.__TAURI__.core
    const browse = api.invoke
    let attempt = 0
    api.invoke = async(name,args)=>{
      const result = await browse(name,args)
      if (name==='browse') {
        if (!attempt++) throw 'The local index is unavailable.'
        if (attempt===2) result.choices.level='tools'
      }
      return result
    }
  })
  const task=page.getByLabel('Task')
  await task.selectOption('math')
  for (const [state,reason] of [['read','Gauge needs the saved list to check which files fit on this computer.'],
    ['test','The index used a different test. Your selection is Arithmetic.']]) {
    const retry=button('retry')
    await page.getByText(reason,{exact:true}).waitFor()
    assert.equal(await retry.getAttribute('aria-describedby'),'index-error')
    assert.equal(await page.locator('#index-error').innerText(),reason)
    assert(await retry.evaluate(el=>{
      const r=el.getBoundingClientRect()
      return el===document.activeElement && r.top>=4 && r.bottom<=innerHeight-4 &&
        document.querySelector('#index-error').getBoundingClientRect().top>=0
    }))
    await capture('explore-index-retry-320-'+state)
    await page.keyboard.press(state==='read'?'Space':'Enter')
  }
  assert.equal(await task.inputValue(),'math')
  assert.equal(await page.locator('#index-error').count(),0)
  for (const name of ['reserve_refresh','discover','start']) assert.deepEqual(await calls(name),[])
})

test('controls stay reachable in small windows with no horizontal scroll',async t=>{
  const {page,capture,button} = await visit(t)
  for (const width of [1220,980,802,640,601,580,400,320]) {
    await page.setViewportSize({width,height:700})
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'scroll at '+width)
    const small = await page.evaluate(()=>[...document.querySelectorAll('button,select,.catalog-search')]
      .filter(el=>el.offsetWidth && (el.offsetHeight<24 || el.offsetWidth<24)).map(el=>el.outerHTML.slice(0,80)))
    assert.deepEqual(small,[],'small controls at '+width+' '+small)
  }
  await capture('explore-small-fixture')
  await page.getByRole('combobox',{name:'Explore section'}).selectOption('harness')
  await button('tool','opencode').press('Enter')
  await capture('explore-narrow-source-fixture')
  assert(await page.evaluate(()=>document.querySelector('dialog').scrollWidth<=innerWidth))
  await page.keyboard.press('Escape')
  assert(await button('tool','opencode').evaluate(el=>el===document.activeElement))
})

test('an approved cross-volume copy has a cost, a larger time allowance and the reviewed sources',async t=>{
  const data = indexFixture()
  const row = entry(data,'q4-35')
  const bytes = row.setup.model.files.reduce((a,f)=>a+f.bytes,0)
  // Simulate just enough free RAM for this split to reach the copy step.
  assert.equal(row.setup.blocked,'memory')
  data.machine.ramAvailable = row.setup.ramNeeded + row.setup.reserveRam
  assert(data.machine.ramAvailable <= data.machine.ramTotal)
  Object.assign(row.setup,{blocked:null,localCopyBytes:bytes,installed:true,modelBytes:0,diskNeeded:bytes+64*1024**2})
  const {page,button,dialog,action,calls,capture} = await visit(t,data,{data:{...fixture(),machine:data.machine}})
  await button('model','q4-35').click()
  assert.match(await dialog.innerText(),/34\.7\sGiB temporary local copy/)
  assert.equal((await calls('start')).length,0)
  await button('choose').click()
  assert.match(await page.locator('.test-cost').innerText(),/temporary local copy/)
  await capture('explore-copy-cost-fixture')
  await action('setup').click()
  assert.match(await dialog.innerText(),/each session/)
  await dialog.getByText('How we estimated this').click()
  assert.match(await dialog.innerText(),/copy at an assumed 0.125 GiB\/s/)
  await page.keyboard.press('Escape')
  await action('test').click()
  await page.getByRole('heading',{name:'Copying and checking files'}).waitFor()
  const [job] = await calls('start')
  assert.equal(job.offer.localCopyBytes,bytes)
  const m = row.setup.model
  assert.deepEqual(job.offer.sources,m.files.map(f=>`https://huggingface.co/${m.repo}/resolve/${m.revision}/${f.source}`))
  assert.equal(job.offer.modelBytes,0)
})
