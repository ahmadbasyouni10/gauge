import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {test} from 'node:test'
import {browser} from './suite.mjs'
import {fixture, holdNextReply, open} from './browser.mjs'
import {indexFixture} from './catalog-fixture.mjs'

function offline() {
  const data = fixture()
  const index = indexFixture()
  data.history = []
  data.measured = 0
  for (const {setup} of [data,...index.rows]) {
    setup.installed = false
    setup.last = null
    setup.modelBytes = setup.model.files.reduce((sum,file)=>sum+file.bytes,0)
  }
  return {data,index}
}

const focused = el => el.evaluate(node=>node===document.activeElement)
const visible = el => el.evaluate(node=>{
  const rect = node.getBoundingClientRect()
  return rect.top>=0 && rect.bottom<=innerHeight && document.documentElement.scrollWidth<=innerWidth
})

async function recovery(t,{keyboard=false,narrow=false,installed=[]}={}) {
  const {data,index} = offline()
  for (const i of installed) Object.assign(index.rows[i].setup,{installed:true,modelBytes:0})
  const {page,action,close} = await open(browser,{data,index})
  t.after(close)
  if (narrow) await page.setViewportSize({width:320,height:500})
  await page.locator('#task').selectOption('math')
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(()=>{
    window.stage = {stage:'failed',retryDownload:true,error:'Connection lost.'}
    localStorage.setItem('indexDaily','yes')
  })
  const files = page.getByRole('button',{name:'Check for models on disk'})
  const activate = button => keyboard ? button.press('Enter') : button.click()
  await activate(files)
  const rows = page.locator('.catalog-row')
  const status = page.locator('#disk-result')
  const folder = page.getByRole('button',{name:'Choose model folder'})
  const calls = name => page.evaluate(name=>window.commands.filter(c=>c.name===name).map(c=>c.args),name)
  await status.waitFor()
  assert.equal(await rows.count(),index.rows.length)
  assert.equal(await page.getByLabel('Task').inputValue(),'math')
  assert.equal(await page.getByRole('button',{name:'All files',pressed:true}).count(),1)
  const pick = async ()=>{
    const gate = await holdNextReply(page,'choose_folder')
    await activate(folder)
    await gate.wait()
    assert(await folder.isDisabled())
    assert.match(await status.innerText(),/GGUF/)
    return gate
  }
  const match = async gate=>{
    await page.evaluate(()=>Object.assign(window.index.rows[2].setup,{installed:true,modelBytes:0}))
    await gate.release({added:1})
  }
  const shot = async name=>{
    if (!process.env.GAUGE_SHOTS) return
    await mkdir(process.env.GAUGE_SHOTS,{recursive:true})
    await page.mouse.move(0,0)
    await page.screenshot({path:resolve(process.env.GAUGE_SHOTS,name+'-fixture.png'),animations:'disabled'})
  }
  const localOnly = async expected=>{
    assert.equal((await calls('start')).length,1)
    assert.deepEqual((await calls('browse')).map(c=>c.refreshId),Array(expected).fill(null))
    for (const name of ['discover','reserve_refresh','open_source']) assert.deepEqual(await calls(name),[])
    for (const args of await calls('choose_folder')) assert.deepEqual(args,{source:'models',replacing:null})
  }
  return {page,action,rows,folder,status,pick,match,shot,calls,localOnly}
}

test('a failed transfer reports no matches and lets the reader retry or cancel a local picker',async t=>{
  const {page,folder,status,pick,shot,calls,localOnly,action} = await recovery(t)
  const empty = await status.innerText()
  assert.match(empty,/No matches in the folders/)
  assert.deepEqual(await calls('choose_folder'),[])
  await shot('no-matches')
  const cancel = await pick()
  await page.keyboard.press('Enter')
  assert.equal((await calls('choose_folder')).length,1)
  await cancel.release(null)
  assert.equal(await status.innerText(),empty)
  assert(await focused(folder))
  const miss = await pick()
  await miss.release({added:0})
  assert.match(await status.innerText(),/No complete GGUF match/)
  await action('theme').click()
  const error = await pick()
  await error.fail('Read failed in C:\\private')
  assert.equal(await status.innerText(),'Gauge couldn’t check for GGUF files. Choose a local folder.')
  assert.doesNotMatch(await page.locator('main').innerText(),/private/)
  assert(await folder.isEnabled())
  await shot('folder-error')
  await localOnly(1)
})

test('a failed model folder check keeps the local retry and the reason visible',async t=>{
  const {page,folder,status,pick,shot,localOnly} = await recovery(t,{keyboard:true,narrow:true})
  await page.setViewportSize({width:320,height:460})
  const picker = await pick()
  await picker.fail('Choose a local folder.')
  assert.match(await status.innerText(),/GGUF files.*local folder/)
  assert(await focused(folder) && await visible(status) && await visible(folder))
  await shot('folder-error-320')
  const again = await pick()
  await page.keyboard.press('Shift+Tab')
  const reader = page.locator(':focus')
  const expected = await reader.elementHandle()
  const top = await page.evaluate(()=>scrollY)
  await again.fail('Folder unavailable.')
  assert(await expected.evaluate(el=>document.activeElement===el))
  assert.equal(await page.evaluate(()=>scrollY),top)
  await localOnly(1)
})

test('a folder can report a match that is gone by the time the list is read',async t=>{
  const {folder,status,pick,localOnly} = await recovery(t)
  const gate = await pick()
  await gate.release({added:1})
  await status.filter({hasText:'No matches'}).waitFor()
  assert(await focused(folder) && await folder.isEnabled())
  await localOnly(2)
})

test('the folder action and result stay in reach by keyboard at 320px, with a fresh quote only on request',async t=>{
  const {page,folder,status,pick,match,shot,rows,calls,localOnly} = await recovery(t,{keyboard:true,narrow:true})
  assert(await focused(folder))
  assert(await visible(folder) && await visible(status))
  await shot('no-matches-320')
  const gate = await pick()
  const read = await holdNextReply(page,'browse')
  await match(gate)
  await read.wait()
  assert.equal(await rows.count(),0)
  await read.release()
  await status.filter({hasText:'1 match on disk'}).waitFor()
  assert(await focused(rows.first()) && await visible(rows.first()) && await visible(status))
  assert.equal(await rows.first().getAttribute('aria-describedby'),'disk-result')
  assert.equal(await folder.count(),0)
  assert.match(await rows.first().innerText(),/On disk/)
  assert.equal(await page.getByLabel('Task').inputValue(),'math')
  await shot('match-320')
  const before = (await calls('home')).length
  await page.keyboard.press('Enter')
  assert.equal((await calls('home')).length,before)
  await page.locator('[data-index="choose"]').press('Enter')
  await page.locator('.decision').waitFor()
  assert.equal((await calls('home')).at(-1).choices.selected,'q35-2')
  assert.equal((await calls('home')).at(-1).choices.level,'math')
  assert.equal(await page.locator('.decision .primary').innerText(),'Test this model')
  await localOnly(2)
})

test('a recovery scan counts existing local files without showing a folder action',async t=>{
  const {status,folder,rows,localOnly,shot} = await recovery(t,{installed:[2,3]})
  assert.match(await status.innerText(),/^2 matches on disk/)
  assert.equal(await folder.count(),0)
  assert.match(await rows.first().innerText(),/On disk/)
  await shot('matches')
  await localOnly(1)
})

test('a folder match leaves an open file sheet and its selection intact until dismissal',async t=>{
  const {page,rows,pick,match,status,localOnly} = await recovery(t)
  const gate = await pick()
  const first = rows.first()
  const id = await first.getAttribute('data-id')
  await first.press('Enter')
  const dialog = page.getByRole('dialog')
  const original = await dialog.innerText()
  await match(gate)
  assert.equal(await dialog.innerText(),original)
  await localOnly(1)
  await page.keyboard.press('Escape')
  await status.filter({hasText:'1 match on disk'}).waitFor()
  assert(await focused(page.locator(`[data-index="model"][data-id="${id}"]`)))
  await localOnly(2)
})

test('reviewing a file during a folder scan still requires the fingerprints shown in its sheet',async t=>{
  const {page,rows,pick,match,localOnly} = await recovery(t)
  const gate = await pick()
  await rows.first().click()
  const review = page.locator('[data-index="choose"]')
  await review.waitFor()
  await page.evaluate(()=>{window.index.rows[0].setup.model.files[0].sha256='f'.repeat(64)})
  await match(gate)
  await review.click()
  await page.getByRole('heading',{name:'File changed'}).waitFor()
  assert.equal(await page.locator('[data-action="test"]').count(),0)
  await localOnly(1)
})

test('a local reread cannot close history or move focus out of the dialog',async t=>{
  const {page,action,pick,match,status,localOnly} = await recovery(t)
  const gate = await pick()
  const read = await holdNextReply(page,'browse')
  await match(gate)
  await read.wait()
  await action('history').press('Enter')
  await action('results').focus()
  await read.release()
  assert(await focused(action('results')))
  await page.keyboard.press('Escape')
  await status.filter({hasText:'1 match on disk'}).waitFor()
  assert(await focused(action('history')))
  await localOnly(2)
})

test('a folder check lets the reader keep searching a different part of All files',async t=>{
  const {page,rows,status,pick,match,localOnly} = await recovery(t)
  const gate = await pick()
  const search = page.getByRole('searchbox')
  await search.fill('0.8B')
  await page.keyboard.press('Shift+ArrowLeft')
  await match(gate)
  await status.filter({hasText:'1 match on disk'}).waitFor()
  assert(await focused(search))
  assert.equal(await search.inputValue(),'0.8B')
  assert.deepEqual(await search.evaluate(el=>[el.selectionStart,el.selectionEnd]),[3,4])
  assert.match(await rows.first().innerText(),/0.8B/)
  await search.fill('')
  assert.match(await rows.first().innerText(),/On disk/)
  await localOnly(2)
})

test('returning Home wins over a delayed folder match or its local read',async t=>{
  for (const stage of ['picker','browse']) {
    const {page,action,pick,match,localOnly} = await recovery(t)
    const gate = await pick()
    const read = stage==='browse' && await holdNextReply(page,'browse')
    if (read) {
      await match(gate)
      await read.wait()
    }
    await action('home').click()
    await page.locator('.decision').waitFor()
    if (read) await read.release()
    else await match(gate)
    assert(await page.locator('.decision').isVisible())
    await localOnly(read?2:1)
  }
})

test('ordinary Explore keeps its comparison text when no model is on disk',async t=>{
  const {page,action,close} = await open(browser,offline())
  t.after(close)
  await action('explore').click()
  assert.match(await page.locator('.catalog-why').innerText(),/Compare memory estimates and downloads/)
  assert.equal(await page.locator('[data-index="folder"]').count(),0)
})
