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
