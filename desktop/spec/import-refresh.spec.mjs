import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { fixture, holdNextReply, open } from './browser.mjs'
import { indexFixture } from './catalog-fixture.mjs'

async function visit(t) {
  const data = fixture(), index = indexFixture()
  const bench = data.history.filter(r=>r.method==='llama-bench')
  Object.assign(data,{history:[],reviewable:{},measured:0})
  data.setup.last = null
  for (const row of index.rows) row.setup.last = null
  const ui = await open(browser,{data,index})
  t.after(ui.close)
  const {page,action} = ui
  await action('explore').press('Enter')
  const summary = page.locator('.catalog-summary')
  assert.match(await summary.innerText(),/0 measured/)
  const dialog = page.getByRole('dialog')
  async function add(id='q35-9') {
    const identity = index.rows.find(r=>r.setup.model.id===id).setup.model.files.map(f=>f.sha256).join('.')
    const run = bench.find(r=>r.identity===identity)
    await action('history').press('Enter')
    const pick = await holdNextReply(page,'choose_folder')
    await action('results').press('Enter')
    await pick.wait()
    // Both native reads now see the same imported measurement.
    await page.evaluate(({run,id})=>{
      window.data.history.unshift(run)
      window.data.reviewable[run.id] = id
      window.data.measured++
      if (window.data.setup.model.id===id) window.data.setup.last = run
      window.index.rows.find(r=>r.setup.model.id===id).setup.last = run
    },{run,id})
    await pick.release({added:1,duplicates:0,skipped:0})
  }
  return {...ui,dialog,summary,add}
}

test('import refreshes the exact 9B in the current Explore search without a download or test',async t=>{
  const {page,action,add,dialog,summary,capture} = await visit(t)
  const search = page.getByRole('searchbox')
  await search.fill('9B Q4_K_M')
  await add()
  await dialog.locator('.history').getByText('52.4').waitFor()
  assert.equal(await dialog.getByRole('status').innerText(),'1 measurement added.')
  assert.match(await dialog.locator('.history').innerText(),/Q4_K_M · Speed only/)
  assert.doesNotMatch(await dialog.locator('.history').innerText(),/0 prior tokens/)
  await capture('import-9b-history')
  await page.keyboard.press('Escape')
  await summary.filter({hasText:'1 measured'}).waitFor()
  await capture('import-9b-explore')
  assert.match(await summary.innerText(),/\d+ indexed .*1 measured \(1 imported\)/)
  assert(await action('history').evaluate(el=>el===document.activeElement))
  assert.equal(await search.inputValue(),'9B Q4_K_M')
  const row = page.locator('main [data-index="model"][data-id="q35-9"]')
  assert.match(await row.innerText(),/52\.4 tokens\/s[\s\S]*Speed only · Imported/)
  await row.press('Enter')
  assert.match(await dialog.innerText(),/52\.4 tokens\/s[\s\S]*No answer verdict/)
  await page.keyboard.press('Escape')
  await page.locator('[data-index="view"][data-id="top"]').press('Enter')
  assert.equal(await row.count(),0)
  const calls = await page.evaluate(()=>window.commands)
  assert.deepEqual(calls.filter(c=>c.name==='browse').map(c=>c.args.refreshId),[null,null])
  assert(!calls.some(c=>['reserve_refresh','start','open_source'].includes(c.name)))
})

test('a browse begun before import cannot erase new measurements or reset the pending context',async t=>{
  const {page,action,add,dialog,summary} = await visit(t)
  const job = page.locator('[data-filter="job"]')
  await job.selectOption('json')
  const context = page.locator('[data-filter="context"]')
  const stale = await holdNextReply(page,'browse')
  await context.selectOption('8192')
  await stale.wait()
  await add()
  await dialog.locator('.history').waitFor()
  await stale.release()
  assert(await action('results').evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Escape')
  assert.match(await summary.innerText(),/1 measured/)
  assert.equal(await job.inputValue(),'json')
  assert.equal(await context.inputValue(),'8192')
})

test('a late history read cannot replace the second import',async t=>{
  const {page,action,add,dialog,summary} = await visit(t)
  const stale = await holdNextReply(page,'home')
  await add()
  await stale.wait()
  await page.keyboard.press('Escape')
  await add('q4-35')
  await dialog.locator('.history button').nth(1).waitFor()
  await stale.release()
  await page.keyboard.press('Escape')
  await action('history').press('Enter')
  assert.equal(await dialog.locator('.history button').count(),2)
  await page.keyboard.press('Escape')
  assert.match(await summary.innerText(),/2 measured/)
})

test('choosing a file from history wins over the unfinished Explore read',async t=>{
  const {page,action,add,dialog} = await visit(t)
  const read = await holdNextReply(page,'browse')
  await add('q4-35')
  await read.wait()
  await dialog.locator('.history button').press('Enter')
  await action('review').press('Enter')
  await page.locator('.decision').waitFor()
  await read.release()
  assert.match(await page.locator('main h1').innerText(),/Qwen4 35B/)
  assert.equal(await page.locator('.catalog').count(),0)
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

async function restore(t,manualClock = false) {
  const data = fixture()
  const run = data.history.find(r=>r.method==='llama-bench' && r.identity===data.setup.last.identity)
  Object.assign(data,{history:[],reviewable:{},measured:0})
  data.setup.last = null
  const ui = await open(browser,{data,manualClock})
  t.after(ui.close)
  const {page,action} = ui
  const dialog = page.getByRole('dialog')
  await action('history').press('Enter')
  await dialog.getByText('Nothing on the stove.').waitFor()
  const pick = await holdNextReply(page,'choose_folder')
  await action('results').press('Enter')
  await pick.wait()
  await page.evaluate(run=>{
    window.data.history = [run]
    window.data.reviewable[run.id] = window.data.setup.model.id
    window.data.setup.last = run
    window.data.measured = 1
  },run)
  return {...ui,dialog,pick,run}
}

test('an import shows the saved page even if the recommendation is slow and then fails',async t=>{
  const {page,dialog,pick,action,capture,run} = await restore(t)
  const home = await holdNextReply(page,'home')
  await pick.release({added:1,duplicates:0,skipped:2})
  await home.wait()
  const row = dialog.locator('.history button')
  await row.waitFor()
  assert.equal(await row.getAttribute('data-id'),run.id)
  assert.equal(await dialog.getByRole('status').innerText(),'1 measurement added · 2 incomplete or unknown reports.')
  await home.fail('Cannot open saved tests.')
  await dialog.getByText(/couldn’t refresh/i).waitFor()
  assert.doesNotMatch(await dialog.innerText(),/Nothing on the stove|Cannot open saved tests/)
  assert.match(await dialog.getByRole('status').innerText(),/^1 measurement added · 2 incomplete or unknown reports\./)
  await capture('history-import-home-error-fixture')
  await row.press('Enter')
  await action('review').press('Enter')
  await page.locator('.decision .kicker').filter({hasText:'Your pick for chat'}).waitFor()
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

test('a failed page read keeps the import count and retries the page without importing again',async t=>{
  const {page,dialog,pick,capture} = await restore(t)
  await page.setViewportSize({width:320,height:520})
  const history = await holdNextReply(page,'history_page')
  await pick.release({added:1,duplicates:1,skipped:0})
  await history.wait()
  assert.doesNotMatch(await dialog.innerText(),/Nothing on the stove/)
  await history.fail('Private database path')
  await dialog.getByRole('alert').waitFor()
  const summary = '1 measurement added · 1 already saved.'
  assert.equal(await dialog.getByRole('status').innerText(),summary)
  assert.doesNotMatch(await dialog.innerText(),/Nothing on the stove|Private database path/)
  await capture('history-import-page-error-320-fixture')
  await dialog.getByRole('button',{name:'Reopen test history'}).press('Enter')
  await dialog.locator('.history button').waitFor()
  assert.equal(await dialog.getByRole('status').innerText(),summary)
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='choose_folder').length),1)
  await capture('history-import-page-recovered-320-fixture')
})

test('a duplicate refreshes a stale empty list without asking for another recommendation',async t=>{
  const {page,dialog,pick,run} = await restore(t)
  await pick.release({added:0,duplicates:1,skipped:1})
  const row = dialog.locator('.history button')
  await row.waitFor()
  assert.equal(await row.getAttribute('data-id'),run.id)
  assert.equal(await dialog.getByRole('status').innerText(),'1 already saved · 1 incomplete or unknown report.')
  assert.doesNotMatch(await dialog.innerText(),/Nothing on the stove/)
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='home').length),1)
})

test('a duplicate followed by an empty page leaves Close focused and offers another read',async t=>{
  const {page,dialog,pick} = await restore(t)
  const history = await holdNextReply(page,'history_page')
  await pick.release({added:0,duplicates:1,skipped:0})
  await history.wait()
  const close = dialog.getByRole('button',{name:'Close'})
  await close.focus()
  await history.release({runs:[],next:null,skipped:0,reviewable:{}})
  await dialog.getByRole('alert').waitFor()
  assert(await close.evaluate(el=>el===document.activeElement))
  assert.equal(await dialog.getByRole('status').innerText(),'1 already saved.')
  assert.doesNotMatch(await dialog.innerText(),/Nothing on the stove/)
  await dialog.getByRole('button',{name:'Reopen test history'}).press('Enter')
  await dialog.locator('.history button').waitFor()
})

test('a slow failure cannot replace the outcome of a later folder containing only skipped reports',async t=>{
  const {page,dialog,pick,action} = await restore(t)
  const home = await holdNextReply(page,'home')
  await pick.release({added:1,duplicates:0,skipped:0})
  await home.wait()
  await dialog.locator('.history button').waitFor()
  const next = await holdNextReply(page,'choose_folder')
  await action('results').press('Enter')
  await next.wait()
  await next.release({added:0,duplicates:0,skipped:1})
  const status = dialog.getByRole('status')
  await status.filter({hasText:'incomplete or unknown report'}).waitFor()
  await home.fail('Cannot open saved tests.')
  assert.equal(await status.innerText(),'1 incomplete or unknown report.')
  assert.equal(await dialog.locator('.history button').count(),1)
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='history_page').length),2)
})

test('a late recommendation after import leaves a dismissed sheet and keyboard focus alone',async t=>{
  const {page,dialog,pick} = await restore(t)
  const home = await holdNextReply(page,'home')
  await pick.release({added:1,duplicates:0,skipped:0})
  await home.wait()
  await dialog.locator('.history button').waitFor()
  await page.keyboard.press('Escape')
  const task = page.locator('#task')
  await task.focus()
  await home.release()
  await page.locator('.evidence').filter({hasText:'52.4 tokens/s'}).waitFor()
  assert(!await dialog.isVisible())
  assert(await task.evaluate(el=>el===document.activeElement))
})

async function returnBeforeQuote(t) {
  const ui = await restore(t,true)
  const {page,dialog,pick} = ui
  const quote = await holdNextReply(page,'home')
  await pick.release({added:1,duplicates:0,skipped:0})
  await quote.wait()
  await dialog.locator('.history button').waitFor()
  await page.keyboard.press('Escape')
  return {...ui,quote}
}

test('an older import cannot restore a test withdrawn by a later disk reading',async t=>{
  const {page,action,quote,capture} = await returnBeforeQuote(t)
  await page.evaluate(()=>window.data.machine.diskAvailable=0)
  await page.clock.runFor(2100)
  const warning = page.locator('#offer-reason')
  assert.match(await warning.innerText(),/disk space/)
  await action('refresh').focus()
  await quote.release()
  assert.match(await warning.innerText(),/disk space/)
  assert(await action('refresh').evaluate(el=>el===document.activeElement))
  assert.equal(await action('test').count(),0)
  await capture('import-newer-disk-warning')
  await action('history').press('Enter')
  await page.locator('dialog .history button').waitFor()
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

for (const next of ['X-ray','a game']) {
  test(`an import finishing under Setup details leaves ${next} in control of the reviewed file`,async t=>{
    const {page,action,quote,capture} = await returnBeforeQuote(t)
    const original = await page.locator('#offer-file').innerText()
    await action('setup').press('Enter')
    await action('xray').focus()
    const changed = await page.evaluate(()=>window.data)
    if (next==='a game') changed.setup = indexFixture().rows.find(r=>r.setup.model.id==='q35-08').setup
    await quote.release(changed)
    assert.equal(await page.locator('#offer-file').innerText(),original)
    assert(await action('xray').evaluate(el=>el===document.activeElement))
    if (next==='a game') {
      await page.evaluate(()=>window.data.machine.busy=true)
      await page.clock.runFor(2100)
      assert.equal(await action('xray').count(),0)
      assert.match(await page.locator('#setup-reason').innerText(),/game/i)
      await capture('import-setup-game')
    }
    await page.keyboard.press('Enter')
    const jobs = await page.evaluate(()=>window.commands.filter(c=>c.name==='start').map(c=>c.args.offer.job))
    assert.deepEqual(jobs,next==='X-ray' ? ['xray'] : [])
  })
}
