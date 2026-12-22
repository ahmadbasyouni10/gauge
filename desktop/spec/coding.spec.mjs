import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { indexFixture } from './catalog-fixture.mjs'
import { open } from './browser.mjs'
import { data, opencode, pair, row, studyId } from './coding-fixture.mjs'

async function comparison(t, home = data()) {
  const view = await open(browser,{data:home,index:indexFixture()})
  t.after(view.close)
  await view.action('coding').press('Enter')
  await view.page.locator('.ranking').waitFor()
  return view
}

test('ranked pairs keep task marks and solved counts in their own columns', async t => {
  const {page,action,capture} = await comparison(t)
  const rows = page.locator('button.pair-line')
  assert.deepEqual(await rows.evaluateAll(list=>list.map(el=>el.dataset.value)),['3','2','0','1'])
  assert.equal(await rows.first().getAttribute('aria-current'),'true')
  const counts = selector => rows.locator(selector).evaluateAll(cells=>cells.map(c=>c.lastChild.textContent.trim()))
  assert.deepEqual(await counts('.tally'),['3/5','2/5','1/5','0/5'])
  assert.deepEqual(await counts('.solves'),['7/10','5/10','2/10','0/10'])
  assert.match(await page.locator('h1').innerText(),/Fixture 35B A3B\s+with Aider/)
  assert.match(await page.locator('.trade').innerText(),/3 of 5 bugs fixed both times.*streamed CSV.*Cooked.*7 of 10/s)
  assert.equal(await page.locator('.return time').innerText(),'13 Dec 2026 · 22:07')
  const marks = rows.first().locator('.attempt-marks > span')
  assert.deepEqual(await marks.evaluateAll(groups=>{
    const good = document.createElement('i')
    good.style.color = 'var(--good)'
    document.body.append(good)
    const color = getComputedStyle(good).color
    good.remove()
    return groups.map(g=>[...g.children].map(i=>getComputedStyle(i).backgroundColor===color ? '+' : '-').join(''))
  }),
    ['++','++','++','+-','--'])
  for (const width of [1220,1024,805,610,380,320]) {
    await page.setViewportSize({width,height:820})
    if (width === 1024 || width === 610 || width === 320) await action('theme').click()
    await capture('coding-fixture-'+width)
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overflow at '+width)
    assert.equal(await marks.first().isVisible(),width>800)
    assert(await rows.evaluateAll(list=>list.every(row=>{
      const box = row.getBoundingClientRect()
      const cell = row.querySelector('.tally')
      const tally = cell.getBoundingClientRect()
      const passes = row.querySelector('.solves').getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(cell.lastChild)
      const digits = range.getBoundingClientRect()
      const marks = [...cell.querySelectorAll('i')]
      return box.height>=44 && digits.width>0 && passes.width>0 && tally.right<=passes.left &&
        marks.length===10 && marks.every(mark=>{
          const b = mark.getBoundingClientRect()
          return innerWidth<=800 ? b.width===0 : b.width===(innerWidth<=1050 ? 10 : 14) && b.height>0 &&
            b.left>=tally.left && b.right<=digits.left && b.top>=box.top && b.bottom<=box.bottom
        })
    })),'misplaced marks or counts at '+width)
  }
})

test('mixed repairs keep the observed counts beside advice for a new case', async t => {
  const home = data()
  const rows = home.coding.report.study.rows
  rows[3] = row('large',rows[3].client,'++++-+++++',36)
  const {page,capture} = await comparison(t,home)
  assert.match(await page.locator('.trade').innerText(),
    /4 of 5 bugs fixed both times.*Try a case the coding tool hasn’t seen before you keep a fix.*Left unattended: Cooked.*9 of 10 tries passed/s)
  await capture('coding-fixture-mixed')
})

test('a weak local study points to the larger model that fixed more',async t => {
  const home = data()
  const {study} = home.coding.report
  study.rows = study.rows.map((r,i) => ({...row('small',r.client,i ? '----------' : '++--------',12),title:'Small model'}))
  home.coding.advice.pick = 0
  const {page} = await comparison(t,home)
  const link = page.locator('[data-action=burnt-pile]')
  assert.match(await link.innerText(),/Qwen4 35B.*6 of 10 tries/)
  await link.click()
  await page.locator('#study-title').waitFor()
  assert.equal(await page.locator('[data-index=section][aria-pressed=true],[data-index=section][aria-current]').innerText(),'Benchmarks')
})

test('a perfect study still asks the reader to check the proposed change', async t => {
  const home = data()
  const rows = home.coding.report.study.rows
  rows[3] = row('large',rows[3].client,'++++++++++',36)
  home.coding.advice.grades[3] = 'cooking'
  const {page,capture} = await comparison(t,home)
  const finding = await page.locator('.trade').innerText()
  assert.match(finding,/5 of 5 bugs fixed both times.*These were small JavaScript repairs\. Run your project’s tests before keeping a change.*Left unattended: Cooking.*10 of 10 tries passed/s)
  assert.doesNotMatch(finding,/Every repair passed every time/)
  await capture('coding-fixture-perfect')
})

test('two files with the same model name stay distinct through a narrow repair workflow', async t => {
  const home = data()
  const pairs = home.coding.report.study.rows
  for (const pair of pairs.slice(2)) {
    pair.title = 'Fixture 9B'
    pair.quant = 'Q5_K_M'
  }
  const {page,action,capture} = await comparison(t,home)
  await page.setViewportSize({width:320,height:680})
  const labels = page.locator('button.pair-line small')
  assert.deepEqual(await labels.allInnerTexts(), ['Q5_K_M','Q5_K_M','Q4_K_M','Q4_K_M'])
  for (const file of await labels.all()) assert(await file.isVisible())
  assert.equal(await page.locator('#repair-scope').textContent(), 'Small JavaScript repairs · Q5_K_M')
  assert.equal(await page.locator('h1').getAttribute('aria-describedby'), 'repair-scope')
  assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth))
  await capture('coding-files-small-fixture')
  await page.locator('button.pair-line').first().press('Enter')
  assert.equal(await page.getByRole('dialog').locator('h2').innerText(),'Aider · Fixture 9B Q5_K_M')
  await page.keyboard.press('Escape')
  await action('edit').click()
  assert.equal(await page.locator('.editor .kicker').textContent(),'Fixture 9B Q5_K_M · Aider')
  assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth))
})

test('an interrupted call never presents unknown output as zero tokens', async t => {
  const home = data()
  const attempts = home.coding.report.study.rows[3].outcomes
  Object.assign(attempts[8],{interruptedMs:179000,calls:0,output:0})
  Object.assign(attempts[9],{status:'timeout',wallMs:180000,interruptedMs:91000})
  const {page,capture} = await comparison(t,home)
  await page.locator('button.pair-line').first().click()
  const misses = page.locator('.repairs .missed')
  for (const summary of await misses.locator('summary').all()) await summary.click()
  const first = await misses.first().innerText()
  assert.doesNotMatch(first,/\b0 calls|\b0 output tokens/)
  assert.match(first,/180 s total/)
  assert.match(first,/One call interrupted after .*Its token count is unknown/)
  assert.match(await misses.last().innerText(),/1 completed call · 300 output tokens before interruption.*One call interrupted/)
  await capture('coding-interrupted-request')
})

test('the selected pair retains graded misses, ungraded timeouts and local test dates', async t => {
  const {page,action,capture} = await comparison(t)
  const sheet = page.getByRole('dialog')
  const rows = page.locator('button.pair-line')
  await rows.last().press('Enter')
  assert.equal(await sheet.locator('h2').innerText(),'Aider · Fixture 9B Q4_K_M')
  assert.match(await sheet.innerText(),/0 of 10 attempts solved/)
  await page.keyboard.press('Escape')
  await rows.first().press('Enter')
  assert.equal(await sheet.locator('h2').innerText(),'Aider · Fixture 35B A3B IQ3_XXS')
  assert.deepEqual(await sheet.locator('.repairs b').allInnerTexts(),['2/2','2/2','2/2','1/2','0/2'])
  const misses = sheet.locator('.repairs .missed')
  for (const summary of await misses.locator('summary').all()) await summary.press('Enter')
  const mixed = await misses.first().innerText()
  assert.match(mixed,/Try 1 · Solved.*13 Dec 2026 · 20:23.*Try 2 · Time limit.*13 Dec 2026 · 21:15/s)
  assert.equal(mixed.match(/visible checks/g).length,1)
  assert.equal((await misses.last().innerText()).match(/3\/3 visible checks · 5\/6 hidden/g).length,2)
  assert.match(await sheet.innerText(),/grader runs hidden checks after submission.*unchanged file or one missed check fails the attempt/s)
  assert.match(await sheet.innerText(),/13 Dec 2026 · 22:07/)
  await capture('coding-repairs-fixture')
  await page.setViewportSize({width:320,height:960})
  await sheet.getByText('Model file SHA-256').click()
  await sheet.locator('.hash').scrollIntoViewIfNeeded()
  assert.equal(await sheet.locator('.hash').innerText(),'a'.repeat(64)+'\n'+'b'.repeat(64))
  assert(await sheet.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('coding-repairs-small-fixture')
  await page.keyboard.press('Escape')
  await action('method').press('Enter')
  assert.match(await sheet.innerText(),/5 JavaScript repairs, 2 rounds/)
  assert.match(await sheet.innerText(),/b13171-win-cuda.*16,384 tokens.*8 calls · 180 s.*2,048 tokens/s)
  await capture('coding-method-small-fixture')
  await sheet.getByText('Report and protocol SHA-256').press('Enter')
  assert.deepEqual(await sheet.locator('.hash').allInnerTexts(),['d'.repeat(64),'e'.repeat(64)])
  assert.match(await sheet.innerText(),/Temperature 0 · Seed 42.*Try one repair.*temporary copy. Test the suggested change yourself./s)
  await sheet.getByText(/temporary copy/).scrollIntoViewIfNeeded()
  assert(await sheet.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('coding-method-limits-small-fixture')
  await page.keyboard.press('Escape')
  assert(await action('method').evaluate(el=>el===document.activeElement))
})

test('a failed study refresh keeps the previous choice out of the editor',async t=>{
  const {page,action,capture,close} = await open(browser,{data:data()})
  t.after(close)
  await page.evaluate(()=>{
    const bridge = window.__TAURI__.core
    const invoke = bridge.invoke
    bridge.invoke = (name,args)=>{
      if (name!=='home') return invoke(name,args)
      bridge.invoke = invoke
      return new Promise((_,reject)=>{window.rejectStudy=reject})
    }
  })
  await action('coding').click()
  await page.getByRole('status').filter({hasText:'Checking the measured setup'}).waitFor()
  assert.equal(await action('edit').count(),0)
  await capture('coding-study-loading-fixture')
  await page.evaluate(()=>window.rejectStudy('Cannot open saved tests.'))
  await page.getByRole('heading',{name:'Couldn’t check the coding study'}).waitFor()
  assert.equal(await action('edit').count(),0)
  await capture('coding-study-error-fixture')
  await page.getByRole('button',{name:'Back to Home'}).click()
  await action('coding').click()
  await page.locator('.ranking').waitFor()
  assert.deepEqual(await calls(page,'reserve_edit'),[])
  assert.deepEqual(await calls(page,'start'),[])
})

test('review remains available without local clients, admission or a current winner', async t => {
  const home = data()
  const {page,action,capture,close} = await open(browser,{data:home})
  t.after(close)
  const c = home.coding
  const check = async (name,primary,reason,title) => {
    // Home had a runnable pick. Opening Coding must read the latest assessment.
    await page.evaluate(coding=>{window.data.coding=coding},c)
    await action('coding').press('Enter')
    assert.equal(await page.locator('.coding .primary').getAttribute('data-action'),primary)
    if (title) assert.equal(await page.locator('.coding h1').innerText(),title)
    assert.equal(await action('edit').count(),0)
    assert.match(await page.locator('.trade').innerText(),reason)
    assert.equal(await page.locator('button.pair-line[aria-current]').count(),c.advice.pick===null ? 0 : 1)
    await capture('coding-fixture-'+name)
    if (title) {
      await page.setViewportSize({width:320,height:680})
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      await capture('coding-fixture-'+name+'-320')
      await page.setViewportSize({width:1220,height:820})
    }
  }
  c.clients = false
  await check('review-only','attempts',/7 of 10/)
  await page.locator('.coding .primary').click()
  assert.equal(await page.getByRole('dialog').locator('h2').innerText(),'Aider · Fixture 35B A3B IQ3_XXS')
  await page.keyboard.press('Escape')
  await action('method').click()
  assert.match(await page.getByRole('dialog').innerText(),/isolated clients/)
  await page.keyboard.press('Escape')
  await action('home').click()
  c.clients = true
  c.blocked = 'Keep at least 128 MiB free on the drive where Gauge saves tests.'
  await check('blocked','attempts',/128 MiB/)
  assert.equal(await action('pick-code').count(),0)
  await action('home').click()
  c.blocked = 'Test this model on Home first. That installs what Coding needs.'
  c.missing = true
  await check('missing-model','attempts',/Test this model on Home first/)
  await action('pick-code').click()
  const {modelId} = c.report.study.rows[c.advice.pick]
  await page.waitForFunction(id => window.commands.findLast(x => x.name === 'home').args.choices.selected === id,modelId)
  await page.locator('main [data-action=home], main [data-action=retry], main .primary').first().waitFor()
  await action('home').click()
  c.blocked = null
  c.missing = false
  c.advice.pick = null
  c.advice.sameDriver = false
  await check('driver','method',/Repeat the comparison with the current graphics driver/,'Driver changed or unknown')
  await action('home').click()
  c.advice.sameDriver = true
  await check('unranked','method',/review the recorded setup/,'Can’t rank these pairs')
  await action('home').click()
  c.advice.sameApps = false
  c.report.local.machine.apps = ['rendering']
  c.report.study.rows[2] = row('large',opencode,'++++-+++T-',45)
  await check('tie','method',/3 of 5 repairs every round.*7 of 10 attempts.*same app groups.*Open apps changed/s,'Two pairs tied')
  assert.equal(await action('method').innerText(),'How it was tested')
  await action('home').click()
  delete c.report.local.machine.appsKnown
  await check('unrecorded-apps','method',/No reliable app reading for this study/)
  await action('home').click()
  c.report.local.machine = {...home.machine}
  await page.evaluate(()=>{window.data.machine.appsKnown=false})
  await check('unknown-apps','method',/Couldn’t check which apps are open now/)
  await action('home').click()
  await page.evaluate(()=>{window.data.machine.appsKnown=true})
  c.advice.sameApps = true
  c.report.study.rows[2] = row('large',opencode,'++++-+++T-',36)
  await check('same-time','method',/Total times matched too/,'Two pairs tied')
  await action('home').click()
  c.report.study.rows[0] = row('small',opencode,'++++-+++T-',36)
  await check('three-way','method',/Total times matched too/,'3 pairs tied')
  await action('home').click()
  c.advice.order = [0,1,2,3]
  c.report.study.rows = c.report.study.rows.map(r=>row(r.modelId,r.client,'----------',12))
  await check('no-passes','method',/change the file and pass every visible and hidden check/,'No repair passed')
  await page.locator('button.pair-line').first().press('Enter')
  assert.match(await page.getByRole('dialog').innerText(),/0 of 10 attempts solved/)
  await page.keyboard.press('Escape')
  await action('home').click()
  await page.evaluate(()=>{window.data.coding=null})
  await action('coding').click()
  await page.getByRole('heading',{name:'No matching study'}).waitFor()
  assert.equal(await action('edit').count(),0)
  await capture('coding-study-missing-fixture')
  assert.deepEqual(await calls(page,'reserve_edit'),[])
  assert.deepEqual(await calls(page,'start'),[])
})

// Hold each IPC response separately. A stop and a suggestion can be in flight
// together, and the app has to cope with either one arriving first.
async function editBridge(page) {
  await page.evaluate(() => {
    const bridge = window.__TAURI__.core
    const invoke = bridge.invoke
    window.waiting = {}
    bridge.invoke = (name,args) => {
      if (!['reserve_edit','suggest','stop_edit'].includes(name)) return invoke(name,args)
      window.commands.push({name,args})
      return new Promise((resolve,reject)=>{window.waiting[name]={resolve,reject}})
    }
  })
  return async (name,value,fail=false) => {
    await page.waitForFunction(key=>!!window.waiting[key],name)
    await page.evaluate(({name,value,fail})=>{
      const job = window.waiting[name]
      delete window.waiting[name]
      if (fail) job.reject(value)
      else job.resolve(value)
    },{name,value,fail})
  }
}

const calls = (page, command) => page.evaluate(name=>
  window.commands.filter(c=>c.name===name).map(c=>c.args), command)

test('reload retries a lost edit status before offering Home and follows the active edit ID', async t => {
  const {page,capture,close} = await open(browser)
  t.after(close)
  await page.addInitScript(()=>{
    // Lose the first status reply. The ordinary worker is idle throughout.
    window.losePoll = state=>{
      window.pendingEdit = {then(_,reject) {
        window.pendingEdit = state
        reject(new Error('Lost the edit status'))
      }}
    }
    window.losePoll({editId:'edit-a',stopping:true})
  })
  await page.reload()
  const cancel = page.getByRole('button',{name:'Cancel edit'})
  const stopping = page.getByRole('heading',{name:'Stopping the edit'})
  await stopping.waitFor({timeout:8000})
  assert.equal(await cancel.count(),0)
  assert(await page.locator('main button').isDisabled())
  assert.deepEqual(await calls(page,'home'),[])
  await capture('coding-reconnected-stopping')
  const reply = await editBridge(page)
  await page.evaluate(()=>{window.pendingEdit={editId:'edit-b',stopping:false}})
  await cancel.click()
  await reply('stop_edit','Connection lost',true)
  await page.getByRole('heading',{name:'The coding tool may still be running'}).waitFor()
  await page.getByText(/Couldn’t confirm the stop/).waitFor()
  assert(await cancel.isEnabled())
  await capture('coding-stop-unconfirmed-fixture')
  await page.setViewportSize({width:320,height:680})
  await capture('coding-stop-unconfirmed-320')
  assert(await cancel.evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Enter')
  assert(await cancel.isDisabled())
  await reply('stop_edit','Lost acknowledgement',true)
  await page.getByText(/Couldn’t confirm the stop/).waitFor()
  await page.evaluate(()=>{window.pendingEdit.stopping=true})
  await page.getByText(/Stopping the local tool/).waitFor()
  assert.equal(await cancel.count(),0)
  assert(await page.locator('main button').isDisabled())
  await page.evaluate(()=>window.losePoll(window.pendingEdit))
  await page.waitForFunction(()=>window.pendingEdit.stopping)
  assert(await stopping.isVisible())
  assert.equal(await cancel.count(),0)
  assert(await page.locator('main button').isDisabled())
  assert.deepEqual(await calls(page,'stop_edit'),[{editId:'edit-b'},{editId:'edit-b'}])
  assert.deepEqual(await calls(page,'suggest'),[])
  await page.evaluate(()=>{window.pendingEdit=null})
  await page.locator('.decision').waitFor()
})

async function editor(t, mapped=false, platform='windows') {
  const home = data()
  home.machine.platform = home.coding.report.local.machine.platform = platform
  home.coding.mapped = mapped
  const view = await comparison(t,home)
  const {page,action} = view
  const reply = await editBridge(page)
  await action('edit').press('Enter')
  return {...view,reply,source:page.locator('#source'),request:page.locator('#instruction'),
    submit:page.getByRole('button',{name:'Suggest a change'}),
    cancel:page.getByRole('button',{name:'Cancel edit'})}
}

const proposal = (text, status='complete') => ({pair,suggestion:{text,status,calls:1,wallMs:12000}})

test('edit progress follows the real reservation and a stop overrides late phases', async t => {
  const {page,action,submit,cancel,capture,reply} = await editor(t)
  const pairing = await page.locator('.editor .kicker').textContent()
  assert.match(await page.locator('.editor').innerText(),/one temporary file.*won’t run it or save your code.*Up to 3 min after loading · No download/s)
  await submit.press('Enter')
  const desktop = [], narrow = []
  for (const [phase,name] of [
    ['checking','Checking the tested pair'],['verifying','Verifying the files'],
    ['loading','Loading the model'],['editing','Editing a temporary copy']
  ]) {
    if (phase !== 'checking') {
      await page.evaluate(phase=>{window.pendingEdit={editId:'edit-stage',phase,stopping:false}},phase)
      if (phase === 'verifying') await reply('reserve_edit','edit-stage')
    }
    await page.getByRole('heading',{name}).waitFor()
    assert.equal(await page.locator('.focus .kicker').textContent(),pairing)
    assert(await action('history').isDisabled())
    for (const place of ['home','explore','board','coding','machine']) assert(await page.locator(`#side [data-place=${place}]`).isDisabled())
    assert.equal(await page.locator('main').locator('[data-action=coding],[data-action=home]').count(),0)
    desktop.push((await cancel.boundingBox()).y)
    await capture(phase === 'checking' ? 'coding-checking-fixture' : 'coding-'+phase)
    await page.setViewportSize({width:320,height:640})
    narrow.push((await cancel.boundingBox()).y)
    assert.equal(await cancel.evaluate(b=>b===document.activeElement),true)
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await capture('coding-'+phase+'-320')
    await page.setViewportSize({width:1220,height:820})
  }
  assert.match(await page.locator('.edit-step').innerText(),/up to three minutes to change one file/)
  assert.equal(new Set(desktop).size,1)
  assert.equal(new Set(narrow).size,1)
  await cancel.press('Enter')
  assert(await cancel.isDisabled())
  await reply('stop_edit')
  await page.getByText('Stopping the edit').waitFor()
  await page.evaluate(()=>{window.pendingEdit.phase='loading'})
  await page.waitForFunction(()=>window.commands.filter(c=>c.name==='edit_status').length>=6)
  assert.equal(await cancel.count(),0)
  await capture('coding-stopping-fixture')
  await reply('suggest',proposal('unusable'))
  await page.getByText('Edit cancelled. The reply was discarded.').waitFor()
  assert.equal(await page.locator('.change').count(),0)
})

test('clearing the example requires both code and an instruction before reserving an edit', async t => {
  const {page,capture,source,request,submit} = await editor(t)
  const example = await source.inputValue()
  await source.fill('')
  await request.fill('')
  assert.equal(await page.locator('#source-count.invalid').innerText(),'0 / 4,096 bytes')
  assert.equal(await page.locator('#request-count.invalid').innerText(),'0 / 600 bytes')
  await capture('coding-editor-empty-fixture')
  await submit.click()
  assert(await source.evaluate(el=>el.validity.valueMissing && el===document.activeElement))
  await source.fill(example)
  await submit.click()
  assert(await request.evaluate(el=>el.validity.valueMissing && el===document.activeElement))
  assert.deepEqual(await calls(page,'reserve_edit'),[])
  assert.deepEqual(await calls(page,'suggest'),[])
})

test('mapped memory needs fresh consent and both limits count UTF-8 bytes', async t => {
  const {page,capture,source,request,submit,reply} = await editor(t,true)
  const allow = page.getByRole('checkbox')
  await capture('coding-editor-mapped-fixture')
  await submit.click()
  assert(await allow.evaluate(el=>el.validity.valueMissing))
  await allow.press('Space')
  const snippet = {source:'π'.repeat(2048),instruction:'界'.repeat(200)}
  await source.fill(snippet.source+'x')
  await submit.click()
  assert.equal(await page.locator('#source-count.invalid').innerText(),'4,097 / 4,096 bytes')
  await source.fill(snippet.source)
  await request.fill(snippet.instruction+'x')
  await submit.click()
  assert.equal(await page.locator('#request-count.invalid').innerText(),'601 / 600 bytes')
  for (const text of ['  ','a\0b']) {
    await request.fill(text)
    assert(await request.evaluate(el=>!el.validity.valid))
  }
  assert.deepEqual(await calls(page,'reserve_edit'),[])
  await request.fill(snippet.instruction)
  await submit.press('Enter')
  await reply('reserve_edit','edit-a')
  await reply('suggest',proposal(null,'budget'))
  assert.deepEqual(await calls(page,'suggest'),[
    {editId:'edit-a',target:{study:studyId,pair,allowMapped:true},snippet}])
  await page.getByText(/hit its limit/).waitFor()
  assert.equal(await source.inputValue(),snippet.source)
  assert.equal(await request.inputValue(),snippet.instruction)
  assert.equal(await allow.isChecked(),false)
})

test('review treats both versions as text and copies only the complete suggestion', async t => {
  const {page,action,source,submit,reply,capture} = await editor(t)
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{
      if (window.refuse) throw new Error('Copy denied')
      window.copied = text
    }}})
  })
  assert.equal(await page.getByRole('checkbox').count(),0)
  const before = 'export function title() {\n  return "<b>Title</b>"\n}\n'
  const after = before.replace('<b>Title</b>','<h2>Title</h2>')
  await source.fill(before)
  await page.locator('#instruction').fill('Use a second-level heading.')
  await page.setViewportSize({width:380,height:780})
  await capture('coding-editor-small-fixture')
  await submit.click()
  await reply('reserve_edit','edit-b')
  await reply('suggest',proposal(after))
  assert.equal((await calls(page,'suggest'))[0].target.allowMapped,false)
  const change = page.locator('.change')
  assert.equal(await change.getAttribute('tabindex'),'0')
  assert.equal(await page.getByRole('region',{name:'Proposed edit'}).count(),1)
  assert.equal(await change.locator('del').textContent(),'−   return "<b>Title</b>"\n')
  assert.equal(await change.locator('ins').textContent(),'+   return "<h2>Title</h2>"\n')
  assert.equal(await change.locator('b,h2').count(),0)
  assert.match(await page.locator('.editor').innerText(),/Ungraded · 12 s · 1 call/)
  await capture('coding-review-small-fixture')
  const copy = page.getByRole('button',{name:'Copy suggestion'})
  assert.equal(await page.evaluate(()=>window.copied),undefined)
  await copy.press('Enter')
  assert.equal(await page.evaluate(()=>window.copied),after)
  assert(await copy.evaluate(el=>el===document.activeElement && !el.disabled))
  await page.getByText(/Copied the suggestion. Test it before using it/).waitFor()
  await capture('coding-copied-fixture')
  await page.evaluate(()=>{window.refuse=true})
  await action('theme').click()
  await copy.click()
  const fallback = page.getByRole('textbox',{name:'Suggested code'})
  assert.equal(await fallback.getAttribute('aria-describedby'),'copy-note')
  assert.equal(await page.locator('#copy-note').innerText(),'Press Ctrl+C to copy the selected change.')
  assert.equal(await fallback.inputValue(),after)
  assert(await fallback.evaluate(el=>el.readOnly && el===document.activeElement &&
    el.selectionStart===0 && el.selectionEnd===el.value.length))
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await capture('coding-copy-fallback-fixture')
  await page.getByRole('button',{name:'Discard'}).click()
  await action('edit').click()
  assert.notEqual(await source.inputValue(),before)
  assert.deepEqual(await calls(page,'start'),[])
})

for (const [platform,help] of [
  ['macos','Press ⌘C to copy the selected change.'],
  ['linux','Press Ctrl+C to copy the selected change.'],
  ['','Copy the selected change.'],
]) test('copy failure respects keyboard focus and the shortcut on '+(platform||'an unknown platform'), async t => {
  const {page,submit,reply,capture} = await editor(t,false,platform)
  await page.setViewportSize({width:320,height:640})
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{
    writeText:()=>new Promise((_,reject)=>{window.denyCopy=reject})
  }}))
  const text = 'export const present = xs => xs.filter(x => x != null)\n'
  await submit.press('Enter')
  await reply('reserve_edit','edit-copy')
  await reply('suggest',proposal(text))
  const copy = page.getByRole('button',{name:'Copy suggestion'})
  const discard = page.getByRole('button',{name:'Discard'})
  const fallback = page.getByRole('textbox',{name:'Suggested code'})
  const note = page.locator('#copy-note')
  await page.setViewportSize({width:320,height:480})
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  assert(await page.locator('.change').evaluate(el=>{
    const b=el.getBoundingClientRect()
    return el===document.activeElement && b.top>=4 && b.bottom<=innerHeight-4
  }))
  await page.setViewportSize({width:320,height:640})
  await page.keyboard.press('Tab')
  assert(await copy.evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Enter')
  assert(await copy.isDisabled())
  await page.keyboard.press('Tab')
  assert(await discard.evaluate(el=>el===document.activeElement))
  await page.evaluate(()=>window.denyCopy('Denied'))
  await fallback.waitFor()
  assert(await discard.evaluate(el=>el===document.activeElement))
  assert.equal(await note.textContent(),'Select the suggested code below and copy it.')
  await page.keyboard.press('Shift+Tab')
  assert(await copy.evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Enter')
  await page.evaluate(()=>window.denyCopy('Denied'))
  assert.equal(await note.textContent(),help)
  assert.equal(await fallback.inputValue(),text)
  assert(await fallback.evaluate(el=>el===document.activeElement && el.readOnly &&
    el.selectionStart===0 && el.selectionEnd===el.value.length))
  for (const target of [note,fallback]) assert(await target.evaluate(el=>{
    const b=el.getBoundingClientRect()
    return b.top>=4 && b.bottom<=innerHeight-4 && b.left>=4 && b.right<=innerWidth-4
  }))
  await capture('coding-copy-'+(platform||'unknown')+'-320')
  await page.keyboard.press('Shift+Tab')
  assert(await discard.evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Enter')
  assert(await copy.isDisabled())
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await page.locator('.ranking').waitFor()
  await page.evaluate(()=>window.denyCopy('Denied after discard'))
  assert.equal(await fallback.count(),0)
  assert(await page.locator('main').evaluate(el=>el===document.activeElement))
})

test('cancelling before reservation sends no code, cancelling after dispatch drops late replies', async t => {
  const {page,source,submit,cancel,reply,capture} = await editor(t)
  const draft = 'export const keep = xs => xs.filter(Boolean)'
  await source.fill(draft)
  await submit.click()
  await cancel.press('Enter')
  assert(await cancel.isDisabled())
  await reply('reserve_edit','edit-1')
  await reply('stop_edit')
  await page.getByText(/Cancelled before sending/).waitFor()
  assert.deepEqual(await calls(page,'suggest'),[])
  assert.equal(await source.inputValue(),draft)
  await capture('coding-edit-cancelled-before-send-fixture')
  await submit.click()
  await reply('reserve_edit','edit-2')
  await page.waitForFunction(()=>!!window.waiting.suggest)
  await capture('coding-edit-pending-fixture')
  await cancel.click()
  await reply('suggest',proposal('let late = 2'))
  await page.getByText(/reply was discarded/).waitFor()
  assert(await page.locator('.editor-note.cancelled').isVisible())
  assert.equal(await source.inputValue(),draft)
  assert.equal(await page.locator('.change').count(),0)
  await capture('coding-edit-cancelled-fixture')
  await submit.click()
  await reply('reserve_edit','edit-3')
  await reply('stop_edit','Late error',true)
  assert.doesNotMatch(await page.locator('main').innerText(),/Couldn’t confirm/)
  await cancel.click()
  await reply('stop_edit')
  await reply('suggest','Edit cancelled.',true)
  await page.getByText(/Edit cancelled/).waitFor()
  assert.deepEqual(await calls(page,'stop_edit'),['edit-1','edit-2','edit-3'].map(editId=>({editId})))
  assert.deepEqual(await calls(page,'stop'),[])
})

test('a stale pairing or failed client never becomes a proposed edit', async t => {
  const {page,source,submit,reply,capture} = await editor(t)
  const draft = 'export const present = xs => xs.filter(Boolean)'
  await source.fill(draft)
  await submit.click()
  await reply('reserve_edit','Stop the current local session first.',true)
  await page.getByText(/Stop the current local session/).waitFor()
  assert.deepEqual(await calls(page,'suggest'),[])
  await capture('coding-edit-busy-fixture')
  const foreign = proposal('not for this edit')
  for (const [id,result,notice,shot] of [
    ['a',{...foreign,pair:{...pair,client:'opencode'}},/pairing changed/,'coding-edit-stale-fixture'],
    ['b',{...foreign,pair:{...pair,model:'small'}},/pairing changed/],
    ['c',proposal(null,'unchanged'),/unchanged/,'coding-edit-unchanged-fixture'],
    ['d',proposal(null,'timeout'),/out of time/,'coding-edit-timeout-fixture'],
    ['e',proposal(null,'out of scope'),/single usable file/,'coding-edit-scope-fixture'],
    ['f','The local editor stopped unexpectedly.',/stopped unexpectedly/],
    ['g',proposal(''),/No code change came back. Your draft is still here./],
  ]) {
    await submit.click()
    await reply('reserve_edit','edit-'+id)
    await reply('suggest',result,typeof result==='string')
    await page.getByText(notice).waitFor()
    assert.equal(await page.locator('.change').count(),0)
    assert.equal(await source.inputValue(),draft)
    if (shot) await capture(shot)
  }
  await capture('coding-edit-error-fixture')
})

test('a lost reply restores this edit’s draft only after release and needs fresh consent', async t => {
  const {page,source,request,submit,reply,capture} = await editor(t,true)
  const allow = page.getByRole('checkbox')
  const storage = () => page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]))
  const before = await storage()
  const snippet = {source:'export const keep = xs => xs.filter(Boolean)\n',instruction:'Keep zero and false.'}
  await source.fill(snippet.source)
  await request.fill(snippet.instruction)
  await allow.check()
  await submit.click()
  await reply('reserve_edit','edit-10')
  await page.evaluate(()=>{window.pendingEdit={editId:'edit-10',stopping:true}})
  await reply('suggest','Lost reply',true)
  await page.getByText(/Stopping the local tool/).waitFor()
  assert.equal(await page.locator('textarea').count(),0)
  assert.equal(await page.locator('.change').count(),0)
  assert.equal(await page.locator('.decision').count(),0)
  await page.evaluate(()=>{window.pendingEdit=null})
  await page.getByText('No code change came back. Your draft is still here.').waitFor()
  assert.equal(await source.inputValue(),snippet.source)
  assert.equal(await request.inputValue(),snippet.instruction)
  assert.equal(await allow.isChecked(),false)
  assert.equal(await page.locator('.change').count(),0)
  assert.equal(await storage(),before)
  await capture('coding-edit-restored-fixture')
  await submit.click()
  assert(await allow.evaluate(el=>el.validity.valueMissing))
  assert.equal((await calls(page,'reserve_edit')).length,1)
  assert.deepEqual(await calls(page,'suggest'),[
    {editId:'edit-10',target:{study:studyId,pair,allowMapped:true},snippet}])
})

test('a different edit taking over recovery returns Home without restoring the earlier draft', async t => {
  const {page,source,submit,reply,cancel} = await editor(t)
  await source.fill('export const oldDraft = true')
  await submit.click()
  await reply('reserve_edit','edit-first')
  await page.evaluate(()=>{
    window.pendingEdit = {then(_,reject) {
      window.pendingEdit = {editId:'edit-first',stopping:true}
      reject(new Error('Lost the edit status'))
    }}
  })
  await reply('suggest','Lost reply',true)
  await page.getByText(/Stopping the local tool/).waitFor()
  await page.evaluate(()=>{window.pendingEdit={editId:'edit-next',stopping:false}})
  await cancel.waitFor()
  await page.evaluate(()=>{window.pendingEdit=null})
  await page.locator('.decision').waitFor()
  assert.equal(await page.locator('textarea,.change').count(),0)
  assert.equal((await calls(page,'suggest')).length,1)
})
