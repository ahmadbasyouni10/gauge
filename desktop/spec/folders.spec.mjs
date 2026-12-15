import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { fixture, holdNextReply, open } from './browser.mjs'

async function chooseFolder(page, button, status) {
  const picker = await holdNextReply(page,'choose_folder')
  await button.press('Enter')
  await picker.wait()
  assert(await button.isDisabled())
  assert(await status.isVisible())
  assert.equal(await status.innerText(),'Choose a folder…')
  return picker
}

test('import keeps existing history visible and lists only the accepted reports', async t => {
  const data = fixture()
  const {page,action,capture,close} = await open(browser,{
    data:{...data,history:data.history.slice(0,1),measured:1}
  })
  t.after(close)
  await action('history').click()
  const dialog = page.getByRole('dialog')
  const button = action('results')
  const status = dialog.getByRole('status')
  const rows = dialog.locator('.history [data-action="record"]')
  const ids = () => rows.evaluateAll(list=>list.map(el=>el.dataset.id))
  const picker = await chooseFolder(page,button,status)
  assert.deepEqual(await ids(),[data.history[0].id])
  assert.deepEqual(await page.evaluate(()=>window.commands.find(c=>c.name==='choose_folder').args),
    {source:'results',replacing:null})
  await capture('history-import-wait-fixture')
  // Restore the two earlier llama-bench records to the next Home response.
  const {history,measured} = data
  await page.evaluate(update=>{Object.assign(window.data,update)},{history,measured})
  await picker.release({added:2,duplicates:1,skipped:3})
  await rows.nth(2).waitFor()
  assert.deepEqual(await ids(),history.map(run=>run.id))
  assert.equal(await status.innerText(),'2 measurements added · 1 already saved · 3 incomplete or unknown reports.')
  assert(await button.evaluate(el=>el===document.activeElement && !el.disabled))
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  await capture('history-import-partial-fixture')
  const again = await chooseFolder(page,button,status)
  await again.release({added:0,duplicates:2,skipped:0})
  await status.filter({hasText:/^2 already saved\.$/}).waitFor()
  const empty = await chooseFolder(page,button,status)
  await empty.release({added:0,duplicates:0,skipped:0})
  await status.filter({hasText:/^No Gauge reports found in this folder\.$/}).waitFor()
  assert.deepEqual(await ids(),history.map(run=>run.id))
})

test('an interrupted model folder check offers a retry for the same file', async t => {
  const data = fixture()
  data.setup.blocked = 'modelCopy'
  const {page,action,capture,close} = await open(browser,{data})
  t.after(close)
  const button = action('replace-copy')
  const status = page.locator('main .folder-status')
  const picker = await chooseFolder(page,button,status)
  assert.equal(await action('test').count(),0)
  assert.equal(await action('chat').count(),0)
  await capture('model-replacement-wait-fixture')
  const reason = 'The folder check was interrupted.'
  await picker.fail(reason)
  await status.filter({hasText:reason}).waitFor()
  assert.equal(await status.innerText(),reason)
  assert(await button.evaluate(el=>el===document.activeElement && !el.disabled))
  const {y,height} = await button.boundingBox()
  assert.ok((await status.boundingBox()).y - (y+height) >= 12)
  await capture('model-replacement-error-fixture')
  await button.press('Enter')
  await status.filter({hasText:'No complete copy'}).waitFor()
  const calls = await page.evaluate(()=>window.commands)
  const args = {source:'models',replacing:data.setup.model.files.map(f=>f.sha256).join('.')}
  assert.deepEqual(calls.filter(c=>c.name==='choose_folder').map(c=>c.args),[args,args])
  assert.equal(calls.some(c=>c.name==='start'),false)
})
