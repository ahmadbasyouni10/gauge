import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {open} from './browser.mjs'
import {indexFixture} from './catalog-fixture.mjs'
import {browser} from './suite.mjs'

const q4 = 'q35-9', q5 = 'q35-9-q5_k_m', q8 = 'q35-9-q8_0'
const {projects,other,files} = JSON.parse(readFileSync(new URL('publisher-files.json',import.meta.url)))

async function visit(t,{added=[],lowDisk=false}={}) {
  const index = indexFixture()
  if (lowDisk) {
    index.machine.diskAvailable = 1024**3
    for (const {setup} of index.rows) if (!setup.blocked && setup.diskNeeded>index.machine.diskAvailable) setup.blocked='disk'
  }
  const next = structuredClone(index)
  if (added.length) {
    index.rows = index.rows.filter(r=>!added.includes(r.setup.model.id))
    index.catalogDate = '2026-12-15T12:00:00Z'
    next.cache = {revision:'b'.repeat(40),checkedAt:Date.now(),activityCurrent:false}
    next.rigs.revision = next.cache.revision
  }
  const ui = await open(browser,{index})
  t.after(ui.close)
  const {page,action} = ui
  await page.evaluate(({next,projects,other,files})=>{
    const bridge = window.__TAURI__.core
    const run = bridge.invoke
    bridge.invoke = async(name,args)=>{
      if (name==='reserve_refresh') {
        window.commands.push({name,args})
        return '1'
      }
      if (name==='browse' && args.refreshId) window.index = next
      if (name!=='discover') return run(name,args)
      window.commands.push({name,args})
      if (args.refreshId) throw 'Could not reach Hugging Face. Check your connection or proxy.'
      const {kind,repo,revision} = args.query
      if (kind==='trending') return projects
      if (kind==='files' && repo===other.data.value.repo) return other
      if (kind==='revision' && repo===files.data.value.repo && revision===files.data.value.revision) return files
      return null
    }
  },{next,projects,other,files})
  const requests = ()=>page.evaluate(()=>window.commands.filter(c=>
    ['browse','reserve_refresh','discover','start','open_source','home'].includes(c.name)))
  await action('explore').press('Enter')
  const dialog = page.getByRole('dialog')
  const version = id=>dialog.locator(`[data-index=model][data-id="${id}"]`)
  return {...ui,dialog,version,requests}
}

async function focused(button) {
  await button.and(button.page().locator(':focus')).waitFor()
  assert(await button.evaluate(el=>{
    const rect = el.getBoundingClientRect()
    return rect.top>=0 && rect.bottom<=innerHeight && el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2))
  }), 'Focused control is visible')
}

async function reviewPublisher(t,lowDisk=false) {
  const ui = await visit(t,{lowDisk})
  const {page,dialog} = ui
  if (lowDisk) await page.setViewportSize({width:320,height:268})
  const find = page.locator('[data-index=find]').first()
  await find.press('Enter')
  const project = dialog.locator('[data-publish=project]').filter({hasText:'lmstudio-community'})
  await project.press('Enter')
  const file = dialog.locator('.publisher-item').filter({hasText:'Q4_K_M'})
  await file.locator('summary').first().press('Enter')
  const review = file.locator('[data-index=from-publisher]')
  await review.press('Enter')
  return {...ui,find,project,file,review}
}

test('Back after changing precision restores the exact publisher file and project without another lookup',async t=>{
  const {page,dialog,version,requests,capture,find,project,file,review} = await reviewPublisher(t)
  await page.setViewportSize({width:390,height:640})
  const before = await requests()
  await version(q5).press('Enter')
  await version(q8).press('Enter')
  assert.equal(await version(q8).getAttribute('aria-pressed'),'true')
  await capture('explore-back-variant')
  const back = dialog.getByRole('button',{name:'Back to files'})
  assert.equal(await back.count(),1)
  assert.deepEqual(await requests(),before)

  const sizes = dialog.locator('[data-index=sizes]')
  await sizes.press('Enter')
  await dialog.locator('.publisher-item').first().waitFor()
  const listBack = dialog.locator('[data-publish=back]')
  await listBack.press('Enter')
  await focused(sizes)
  assert.equal(await sizes.getAttribute('data-id'),q8)
  await back.press('Enter')
  await focused(review)
  assert(await file.evaluate(el=>el.open))
  await capture('explore-back-publisher')
  await listBack.press('Enter')
  await focused(project)
  const extra = (await requests()).slice(before.length)
  assert.deepEqual(extra.map(c=>[c.name,c.args.query.kind,c.args.refreshId]),[['discover','revision',null]])

  await project.press('Enter')
  await file.locator('summary').first().press('Enter')
  await review.press('Enter')
  const reopened = await requests()
  await page.emulateMedia({forcedColors:'active'})
  await page.setViewportSize({width:320,height:268})
  await version(q5).press('Enter')
  // Native focus returns before the dialog dispatches close.
  await dialog.evaluate(sheet=>sheet.addEventListener('close',()=>window.sheetClosed=true,{once:true}))
  await page.keyboard.press('Escape')
  await page.waitForFunction(()=>window.sheetClosed)
  await focused(find)
  assert.deepEqual(await requests(),reopened)
})

for (const moved of [false,true]) {
  test(`a tall publisher row keeps the ${moved?'next':'restored'} control visible after its delayed toggle`,async t=>{
    const {page,dialog,version,capture,review} = await reviewPublisher(t,true)
    await version(q5).press('Enter')
    await dialog.evaluate((sheet,moved)=>{
      // Move focus in the gap between reopening the row and handling its queued toggle.
      window.addEventListener('toggle',function opened(event) {
        if (!event.target.matches('.publisher-item[open]')) return
        window.removeEventListener('toggle',opened,true)
        if (moved) sheet.querySelector('[data-publish=back]').focus()
        window.publisherReopened = true
      },true)
    },moved)
    await dialog.getByRole('button',{name:'Back to files'}).press('Enter')
    await page.waitForFunction(()=>window.publisherReopened)
    await capture(moved?'explore-back-moved':'explore-back-short')
    await focused(moved ? dialog.locator('[data-publish=back]') : review)
  })
}

test('changing precision keeps a new file’s index group and restores Sources & updates on Escape',async t=>{
  const {page,dialog,version,requests,capture} = await visit(t,{added:[q8,'q25-05','q3-06-q8_0','q3-17-q8_0']})
  const about = page.locator('[data-index=about]')
  await about.press('Enter')
  await dialog.locator('[data-index=update]').press('Enter')
  await dialog.locator('summary#added-label').press('Enter')
  const addition = dialog.locator(`[data-index=addition][data-id="${q8}"]`)
  await addition.press('Enter')
  const before = await requests()
  await version(q5).press('Enter')
  await capture('explore-back-index-variant')
  const back = dialog.getByRole('button',{name:'Back to index'})
  assert.equal(await back.count(),1)
  await back.press('Enter')
  await focused(addition)
  await capture('explore-back-index')
  await addition.press('Enter')
  await version(q4).press('Enter')
  await page.keyboard.press('Escape')
  await focused(about)
  assert.deepEqual(await requests(),before)
})

test('regular model and report entries keep their original focus without a return link',async t=>{
  const {page,dialog,version,requests} = await visit(t)
  const before = await requests()
  const model = page.locator(`.catalog-results [data-index=model][data-id="${q4}"]`)
  await model.press('Enter')
  await version(q5).press('Enter')
  assert.equal(await dialog.locator('[data-index=listing]').count(),0)
  await page.keyboard.press('Escape')
  await focused(model)
  await page.locator('[data-index=section][data-id=rigs]').press('Enter')
  const report = page.locator('[data-index=report][data-id="1"]')
  await report.press('Enter')
  await dialog.getByRole('button',{name:'Check fit here'}).press('Enter')
  await version(q5).press('Enter')
  assert.equal(await dialog.locator('[data-index=listing]').count(),0)
  await page.keyboard.press('Escape')
  await focused(report)
  assert.deepEqual(await requests(),before)
})
