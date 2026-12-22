import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { fixture, holdNextReply, open } from './browser.mjs'
import { indexFixture } from './catalog-fixture.mjs'

async function chooseFolder(page, button, status) {
  const picker = await holdNextReply(page,'choose_folder')
  await button.press('Enter')
  await picker.wait()
  assert(await button.isDisabled())
  assert(await status.isVisible())
  const source = await button.getAttribute('data-action')
  if (source === 'replace-copy') {
    const {title,quant} = await page.evaluate(()=>window.data.setup.model)
    assert.equal(await status.innerText(),`Choose a folder with another copy of ${title} · ${quant}…`)
  } else {
    assert.equal(await status.innerText(),source === 'models' ? 'Choose a folder with GGUF model files…' : 'Choose a folder with earlier Gauge results…')
  }
  return picker
}

async function folderInView(button, status) {
  assert(await button.evaluate(el=>document.activeElement===el && !el.disabled))
  for (const target of [button,status]) {
    const box = await target.evaluate(el=>{
      const {top,bottom} = el.getBoundingClientRect()
      const head = el.closest('dialog')?.querySelector('.sheet-head')?.getBoundingClientRect().bottom ?? 0
      return {top,bottom,head,height:innerHeight}
    })
    assert(box.top>=box.head+4 && box.bottom<=box.height-4,JSON.stringify(box))
  }
}

for (const [width,height] of [[240,270],[320,460],[1220,820]]) {
  test(`folder replies stay beside their keyboard action at ${width}px`,async t=>{
    const {page,action,close,capture} = await open(browser)
    t.after(close)
    await page.setViewportSize({width,height})
    for (const setup of [true,false]) {
      if (setup) await action('setup').press('Enter')
      else {
        await action('test').press('Enter')
        await action('cancel').waitFor()
        await page.evaluate(()=>{window.stage={stage:'failed',interruption:'modelCopy'}})
        await action('replace-copy').waitFor()
      }
      const button = action(setup?'models':'replace-copy')
      const status = page.locator(setup?'dialog .folder-status':'main .folder-status')
      const help = page.getByText(/Gauge will check it before use\./)
      // Tabbing puts the picker against the bottom of some windows.
      for(let i=0;i<8 && !await button.evaluate(el=>el===document.activeElement);i++) await page.keyboard.press('Tab')
      assert(await button.evaluate(el=>el===document.activeElement))
      const initial = await button.boundingBox()
      if (!setup) assert(await help.isVisible())
      const picker = await chooseFolder(page,button,status)
      if (!setup) assert(await help.isHidden())
      await picker.release({added:0})
      await status.filter({hasText:setup?'No matching model':'No complete copy'}).waitFor()
      await folderInView(button,status)
      if (!setup) {
        assert(await help.isHidden())
        assert.deepEqual(await button.boundingBox(),initial)
        const result = await status.boundingBox()
        const gap = initial.y-result.y-result.height
        assert(gap>=12 && gap<=24, 'The result belongs immediately above the retry')
      }
      await capture('folder-'+(setup?'setup':'replacement')+'-miss-'+width)
      const again = await chooseFolder(page,button,status)
      await again.fail('The folder check was interrupted.')
      await status.filter({hasText:'interrupted'}).waitFor()
      await folderInView(button,status)
      if (setup) await page.keyboard.press('Escape')
      else {
        assert(await help.isHidden())
        assert.deepEqual(await button.boundingBox(),initial)
        const cancelled = await chooseFolder(page,button,status)
        await cancelled.release(null)
        await help.waitFor()
        assert(await status.isHidden())
        await folderInView(button,help)
        assert.deepEqual(await button.boundingBox(),initial)
      }
    }
    assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),1)
  })
}

test('a replacement result respects a reader who tabs or scrolls away',async t=>{
  const {page,action,close} = await open(browser)
  t.after(close)
  await page.setViewportSize({width:320,height:360})
  await action('test').press('Enter')
  await action('cancel').waitFor()
  await page.evaluate(()=>{window.stage={stage:'failed',interruption:'modelCopy'}})
  const button = action('replace-copy')
  const status = page.locator('main .folder-status')
  for (const tab of [true,false]) {
    const picker = await chooseFolder(page,button,status)
    if (tab) await page.keyboard.press('Tab')
    else await page.evaluate(()=>scrollTo(0,0))
    const y = await page.evaluate(()=>scrollY)
    await picker.release({added:0})
    await status.filter({hasText:'No complete copy'}).waitFor()
    assert.equal(await page.evaluate(()=>scrollY),y)
    if (tab) assert(await page.locator('main [data-action=home]').evaluate(el=>el===document.activeElement))
  }
})

test('scrolling away from the picker keeps the reading position across the scan and the new price',async t=>{
  const {page,action,close,capture} = await open(browser)
  t.after(close)
  await page.setViewportSize({width:320,height:460})
  const dialog = page.getByRole('dialog')
  const status = dialog.getByRole('status')
  const button = action('models')
  await action('setup').press('Enter')
  for (const step of ['miss','match','price']) {
    const picker = await chooseFolder(page,button,status)
    const quote = step==='price' && await holdNextReply(page,'home')
    if (quote) {
      await picker.release({added:1})
      await quote.wait()
    }
    const scroll = await dialog.evaluate(el=>{
      el.scrollTop = 120
      return el.scrollTop
    })
    if (quote) await quote.release()
    else await picker.release({added:step==='match'?1:0})
    await status.filter({hasText:step==='miss'?'No matching model':'Gauge rechecked'}).waitFor()
    assert.equal(await dialog.evaluate(el=>el.scrollTop),scroll)
    assert(!await button.evaluate(el=>el===document.activeElement))
    if (quote) await capture('folder-price-stayed-320')
  }
  await page.keyboard.press('Escape')
  assert(await action('setup').evaluate(el=>el===document.activeElement))
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

async function publisherChoice(t, blocked = null) {
  const index = indexFixture()
  const ui = await open(browser,{index})
  t.after(ui.close)
  const {page,action} = ui
  const setup = structuredClone(index.rows.find(row=>row.setup.model.id==='q35-08').setup)
  const identity = 'a'.repeat(64)
  const id = 'hub-' + identity.slice(0,24)
  const name = 'Qwen3.5-0.8B-Q4_K_S.gguf'
  setup.blocked = blocked
  setup.modelBytes = 508104960
  Object.assign(setup.model,{id,quant:'Q4_K_S',files:[{name,source:name,bytes:setup.modelBytes,sha256:identity}]})
  // A cached extra precision is offered only in the publisher sheet, outside the index.
  await page.evaluate(setup=>{
    const bridge = window.__TAURI__.core
    const invoke = bridge.invoke
    const {repo,revision,updated,source,license,architecture,files,quant,id} = setup.model
    bridge.invoke = async (name,args)=>{
      if (name==='discover' && args.query.repo===repo && args.refreshId===null) {
        return {checkedAt:Date.now(),choices:[{kind:'additional',id}],
          data:{kind:'files',value:{repo,revision,updated,source,license,architecture,files:[{files,quant}]}}}
      }
      if (name==='home' && args.choices.selected===id) window.data.setup = setup
      return invoke(name,args)
    }
  },setup)
  await action('explore').press('Enter')
  await page.locator('[data-index="model"][data-id="q35-08"]').press('Enter')
  await page.locator('[data-index="sizes"]').press('Enter')
  await page.locator('.publisher-item > summary').press('Enter')
  await page.locator('[data-publish="choose"]').press('Enter')
  await page.locator('.decision').waitFor()
  return {...ui,selected:{id,identity}}
}

for (const first of ['quote','folder']) test(`a new preference waits for the folder price when the ${first} returns first`,async t=>{
  const {page,action,selected,capture} = await publisherChoice(t)
  await action('setup').press('Enter')
  const picker = await chooseFolder(page,action('models'),page.getByRole('dialog').getByRole('status'))
  await page.keyboard.press('Escape')
  await page.locator('dialog[open]').waitFor({state:'detached'})
  const earlier = await holdNextReply(page,'home')
  await action('reserve').press('Space')
  await earlier.wait()
  if (first==='quote') await earlier.release()
  assert(await action('test').isDisabled())
  await action('test').dispatchEvent('click')
  await page.evaluate(()=>Object.assign(window.data.setup,{installed:true,modelBytes:0,diskNeeded:64*2**20}))
  const latest = await holdNextReply(page,'home')
  await picker.release({added:1})
  await latest.wait()
  assert(await action('test').isDisabled())
  await latest.release()
  const settled = page.locator('main:not([aria-busy]) .test-cost')
  await settled.filter({hasText:'Already downloaded'}).waitFor()
  if (first==='folder') await earlier.release()
  assert.match(await settled.innerText(),/Already downloaded/)
  assert.equal(await action('test').innerText(),'Test this model')
  assert(await action('test').isEnabled())
  assert(await action('reserve').isChecked())
  assert(await action('reserve').evaluate(el=>el===document.activeElement))
  const calls = await page.evaluate(()=>window.commands)
  const choices = calls.filter(c=>c.name==='home').at(-1).args.choices
  assert.equal(choices.selected,selected.id)
  assert.equal(choices.reserve,true)
  assert(!calls.some(c=>c.name==='start'))
  if (first==='quote') await capture('folder-preference-fixture')
})

test('a cancelled folder and an unreadable folder both release only the latest preference',async t=>{
  const {page,action} = await publisherChoice(t)
  for (const cancel of [true,false]) {
    await action('setup').press('Enter')
    const picker = await chooseFolder(page,action('models'),page.getByRole('dialog').getByRole('status'))
    await page.keyboard.press('Escape')
    await page.locator('dialog[open]').waitFor({state:'detached'})
    const earlier = await holdNextReply(page,'home')
    await action('reserve').press('Space')
    await earlier.wait()
    await action('reserve').press('Space')
    assert(await action('test').isDisabled())
    if (cancel) await picker.release(null)
    else await picker.fail('Unreadable')
    await page.locator('main:not([aria-busy]) [data-action="test"]:enabled').waitFor()
    await earlier.release()
    assert.equal(await action('test').innerText(),'Download & test')
    assert(!(await action('reserve').isChecked()))
    assert(!(await page.getByRole('dialog').isVisible()))
    assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args.choices.reserve),false)
    assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
  }
})

test('leaving a pending folder price in Explore cannot pull the reader back to Home',async t=>{
  const {page,action} = await publisherChoice(t)
  await action('setup').press('Enter')
  const picker = await chooseFolder(page,action('models'),page.getByRole('dialog').getByRole('status'))
  await page.keyboard.press('Escape')
  const quote = await holdNextReply(page,'home')
  await action('reserve').press('Space')
  await quote.wait()
  await action('explore').press('Enter')
  const search = page.getByRole('searchbox')
  await search.fill('Qwen')
  const count = () => page.evaluate(()=>window.commands.filter(c=>c.name==='home').length)
  const previous = await count()
  await picker.release({added:1})
  await quote.release()
  assert.equal(await count(),previous)
  assert.equal(await search.inputValue(),'Qwen')
  assert(await search.evaluate(el=>el===document.activeElement))
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

test('a publisher precision can use an existing file without changing result imports', async t=>{
  const {page,action,selected} = await publisherChoice(t)
  assert.match(await action('test').innerText(),/Download/)
  await action('setup').press('Enter')
  const status = page.getByRole('dialog').getByRole('status')
  const picker = await chooseFolder(page,action('models'),status)
  await page.evaluate(()=>Object.assign(window.data.setup,{installed:true,modelBytes:0,diskNeeded:0}))
  await picker.release({added:1})
  await status.filter({hasText:'Found 1 matching file set'}).waitFor()
  await page.keyboard.press('Escape')
  assert.match(await page.locator('.test-cost').innerText(),/Already downloaded/)
  await action('history').press('Enter')
  const reports = await chooseFolder(page,action('results'),status)
  await reports.release(null)
  const calls = await page.evaluate(()=>window.commands)
  assert.deepEqual(calls.filter(c=>c.name==='choose_folder').map(c=>c.args),[
    {source:'models',replacing:null,selected}, {source:'results',replacing:null},
  ])
  assert.equal(calls.filter(c=>c.name==='home').at(-1).args.choices.selected,selected.id)
  assert.equal(calls.some(c=>c.name==='start'),false)
})

test('finding a different model leaves the actual download visible in Setup details',async t=>{
  const {page,action} = await publisherChoice(t)
  await page.setViewportSize({width:320,height:500})
  await action('setup').press('Enter')
  const status = page.getByRole('dialog').getByRole('status')
  const picker = await chooseFolder(page,action('models'),status)
  await picker.release({added:1})
  await status.filter({hasText:'Found 1'}).waitFor()
  assert.match(await status.innerText(),/Qwen3\.5 0\.8B · Q4_K_S still needs a download/)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  await page.keyboard.press('Escape')
  assert.match(await action('test').innerText(),/Download/)
})

test('repair keeps the publisher identity and withdraws a changed quote with the same short ID', async t=>{
  const {page,action,selected} = await publisherChoice(t,'modelCopy')
  const picker = await chooseFolder(page,action('replace-copy'),page.locator('main .folder-status'))
  await page.evaluate(()=>{
    const setup = window.data.setup
    setup.blocked = null
    setup.model.files[0].sha256 = 'a'.repeat(63)+'b'
  })
  await picker.release({added:1})
  await page.getByRole('heading',{name:'File changed'}).waitFor()
  const calls = await page.evaluate(()=>window.commands)
  assert.deepEqual(calls.find(c=>c.name==='choose_folder').args,
    {source:'models',replacing:selected.identity,selected})
  assert.equal(calls.filter(c=>c.name==='home').at(-1).args.choices.selected,selected.id)
  assert.equal(await action('test').count(),0)
  assert.equal(calls.some(c=>c.name==='start'),false)
})

test('choosing a reviewed file in Explore keeps the regular folder scan', async t=>{
  const {page,action,close} = await open(browser,{index:indexFixture()})
  t.after(close)
  await action('explore').press('Enter')
  await page.locator('[data-index="model"][data-id="q35-08"]').press('Enter')
  await page.locator('[data-index="choose"]').press('Enter')
  await action('setup').press('Enter')
  const picker = await chooseFolder(page,action('models'),page.getByRole('dialog').getByRole('status'))
  assert.deepEqual(await page.evaluate(()=>window.commands.find(c=>c.name==='choose_folder').args),
    {source:'models',replacing:null})
  await picker.release(null)
})

async function pendingFolderQuote(t) {
  const data = fixture()
  data.history = []
  data.measured = 0
  const modelBytes = data.setup.model.files[0].bytes
  Object.assign(data.setup,{installed:false,last:null,modelBytes,diskNeeded:data.setup.diskNeeded + modelBytes})
  const ui = await open(browser,{data,index:indexFixture()})
  t.after(ui.close)
  const {page,action} = ui
  assert.equal(await action('test').innerText(),'Download & test')
  await action('setup').press('Enter')
  const dialog = page.getByRole('dialog')
  const status = dialog.getByRole('status')
  const picker = await chooseFolder(page,action('models'),status)
  await page.evaluate(()=>{
    const s = window.data.setup
    s.diskNeeded -= s.modelBytes
    Object.assign(s,{installed:true,modelBytes:0})
  })
  const quote = await holdNextReply(page,'home')
  await picker.release({added:1})
  await quote.wait()
  assert.equal(await status.innerText(),'Checking the setup with this folder…')
  return {...ui,dialog,status,quote}
}

test('a folder match waits for the new price before confirming the update or allowing a launch',async t=>{
  const {page,action,status,quote} = await pendingFolderQuote(t)
  await quote.release()
  await status.filter({hasText:'Gauge rechecked the fit on Home.'}).waitFor()
  assert(await action('models').evaluate(el=>el===document.activeElement && !el.disabled))
  await page.keyboard.press('Escape')
  assert(await action('setup').evaluate(el=>el===document.activeElement))
  assert.equal(await action('test').innerText(),'Test this model')
  assert.match(await page.locator('.test-cost').innerText(),/Already downloaded/)
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

async function readIdentifiers(page,dialog) {
  await page.keyboard.press('Tab')
  const summary = dialog.locator('summary').filter({hasText:'File identifiers'})
  assert(await summary.evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Enter')
  await dialog.locator('details[open] .hash').first().waitFor()
  return summary
}

for (const width of [1220,320]) {
  test(`a folder quote keeps the focused file identifiers in view at ${width}px`,async t=>{
    const {page,action,dialog,quote,status,capture} = await pendingFolderQuote(t)
    await page.setViewportSize({width,height:width===320?360:820})
    const summary = await readIdentifiers(page,dialog)
    await summary.evaluate(el=>el.scrollIntoView({block:'center'}))
    const top = (await summary.boundingBox()).y
    const hash = await dialog.locator('details[open] .hash').innerText()
    await capture('folder-identifiers-before-'+width)
    await quote.release()
    await status.filter({hasText:'Gauge rechecked the fit on Home.'}).waitFor()
    await capture('folder-identifiers-after-'+width)
    assert(await summary.evaluate(el=>el===document.activeElement && el.parentElement.open))
    assert.equal(await dialog.locator('details[open] .hash').innerText(),hash)
    assert(Math.abs((await summary.boundingBox()).y-top)<=1)
    assert.equal(await dialog.getByText('Maximum download').locator('..').locator('dd').innerText(),'None')
    await page.keyboard.press('Escape')
    assert(await action('setup').evaluate(el=>el===document.activeElement))
    assert.equal(await action('test').innerText(),'Test this model')
    assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
  })
}

test('a late folder scan leaves focus with the reader on no match, cancellation and failure',async t=>{
  const {page,action,close} = await open(browser)
  t.after(close)
  await page.setViewportSize({width:480,height:540})
  await action('setup').press('Enter')
  const dialog = page.getByRole('dialog')
  for (const reply of [{added:0},null,'Folder unavailable.']) {
    const picker = await chooseFolder(page,action('models'),dialog.getByRole('status'))
    const summary = await readIdentifiers(page,dialog)
    const top = (await summary.boundingBox()).y
    if (typeof reply==='string') await picker.fail(reply)
    else await picker.release(reply)
    await dialog.locator('[data-action="models"]:enabled').waitFor()
    assert(await summary.evaluate(el=>el===document.activeElement && el.parentElement.open))
    assert(Math.abs((await summary.boundingBox()).y-top)<=1)
    await page.keyboard.press('Enter')
  }
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

test('moving to Close before the folder scan finishes keeps the open estimate and scroll position',async t=>{
  const {page,action,close} = await open(browser)
  t.after(close)
  await page.setViewportSize({width:320,height:360})
  await action('setup').press('Enter')
  const dialog = page.getByRole('dialog')
  const status = dialog.getByRole('status')
  const picker = await chooseFolder(page,action('models'),status)
  await page.keyboard.press('Shift+Tab')
  const estimate = dialog.locator('summary').filter({hasText:'How we estimated this'})
  assert(await estimate.evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Enter')
  await page.keyboard.press('Shift+Tab')
  const dismiss = dialog.getByRole('button',{name:'Close'})
  assert(await dismiss.evaluate(el=>el===document.activeElement))
  const scroll = await dialog.evaluate(el=>el.scrollTop)
  assert(scroll>0)
  await picker.release({added:1})
  await status.filter({hasText:'Gauge rechecked the fit on Home.'}).waitFor()
  assert(await dismiss.evaluate(el=>el===document.activeElement))
  assert(await estimate.evaluate(el=>el.parentElement.open))
  assert.equal(await dialog.evaluate(el=>el.scrollTop),scroll)
  await page.keyboard.press('Enter')
  assert(!await dialog.isVisible())
  assert(await action('setup').evaluate(el=>el===document.activeElement))
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

test('a new Auto file after a folder quote never inherits another copy’s identifiers',async t=>{
  const {page,dialog,status,quote} = await pendingFolderQuote(t)
  const summary = await readIdentifiers(page,dialog)
  const next = await page.evaluate(()=>{
    const setup = window.index.rows.find(row=>row.setup.model.id==='q35-08').setup
    const choices = window.commands.filter(c=>c.name==='home').at(-1).args.choices
    return {...window.data,choices,setup:{...setup,installed:true,modelBytes:0,diskNeeded:64*1024**2}}
  })
  await quote.release(next)
  await status.filter({hasText:'Gauge rechecked the fit on Home.'}).waitFor()
  assert(await summary.evaluate(el=>el===document.activeElement && !el.parentElement.open))
  await page.keyboard.press('Enter')
  const hash = await dialog.locator('details[open] .hash').innerText()
  assert(hash.includes(next.setup.model.files[0].sha256))
  assert(!hash.includes(fixture().setup.model.files[0].sha256))
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

test('closing Setup details cannot launch the old download or hide a failed folder recheck',async t=>{
  const {page,action,dialog,quote} = await pendingFolderQuote(t)
  await page.keyboard.press('Escape')
  assert(await action('test').isDisabled())
  assert.equal(await page.locator('main').getAttribute('aria-busy'),'true')
  await action('test').dispatchEvent('click')
  await quote.fail('Could not check the new folder.')
  await page.getByRole('alert').filter({hasText:'Could not check the new folder.'}).waitFor()
  assert(!await dialog.isVisible())
  assert.equal(await action('test').count(),0)
  await action('refresh').press('Enter')
  await action('test').filter({hasText:'Test this model'}).waitFor()
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

test('a late folder quote cannot reopen a dismissed sheet or steal keyboard focus',async t=>{
  const {page,dialog,quote} = await pendingFolderQuote(t)
  await page.keyboard.press('Escape')
  const task = page.locator('#task')
  await task.focus()
  await quote.release()
  await page.locator('main:not([aria-busy]) .test-cost').filter({hasText:'Already downloaded'}).waitFor()
  assert(await task.evaluate(el=>el===document.activeElement))
  assert(!await dialog.isVisible())
})

test('navigation away from the new folder wins over a late failure',async t=>{
  const {page,action,quote} = await pendingFolderQuote(t)
  await page.keyboard.press('Escape')
  await action('explore').press('Enter')
  await page.locator('.catalog-row').first().waitFor()
  await quote.fail('Late failure')
  assert(await page.locator('.catalog-row').first().isVisible())
  assert.equal(await page.locator('dialog[open],.decision,[role="alert"]').count(),0)
})

test('a cancelled folder scan restores the existing test, chat and X-ray without a new offer',async t=>{
  const {page,action,close} = await open(browser)
  t.after(close)
  await action('setup').press('Enter')
  const picker = await chooseFolder(page,action('models'),page.getByRole('dialog').getByRole('status'))
  for (const name of ['test','chat','xray']) {
    assert(await action(name).isDisabled())
    await action(name).dispatchEvent('click')
  }
  await picker.release(null)
  await page.locator('dialog [data-action="models"]:enabled:focus').waitFor()
  for (const name of ['test','chat','xray']) assert(await action(name).isEnabled())
  await page.keyboard.press('Escape')
  assert(await action('setup').evaluate(el=>el===document.activeElement))
  const calls = await page.evaluate(()=>window.commands)
  assert.equal(calls.filter(c=>c.name==='home').length,1)
  assert(!calls.some(c=>c.name==='start'))
})

test('an import with no new data leaves the keyboard on the same retry',async t=>{
  const data = {...fixture(),history:[],reviewable:{},measured:0}
  const {page,action,close,capture} = await open(browser,{data})
  t.after(close)
  await page.setViewportSize({width:320,height:370})
  await action('history').press('Enter')
  const dialog = page.getByRole('dialog')
  const status = dialog.getByRole('status')
  const button = action('results')
  await button.focus()
  for (const [reply,text] of [
    [null,''],
    [{added:0,duplicates:0,skipped:1},'1 incomplete or unknown report.'],
    [{added:0,duplicates:0,skipped:0},'No Gauge reports found in this folder.'],
    [false,'The folder could not be read.']
  ]) {
    const gate = await holdNextReply(page,'choose_folder')
    await page.keyboard.press('Enter')
    await gate.wait()
    if (reply===false) await gate.fail(text)
    else await gate.release(reply)
    assert(await button.evaluate(el=>document.activeElement===el && !el.disabled))
    assert.equal(await dialog.locator('.folder-status').textContent(),text)
    if (text) await folderInView(button,status)
    else assert(!await status.isVisible())
  }
  await capture('import-retry-keyboard')
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='choose_folder').length),4)
})

for (const where of ['close','record','scroll']) {
  test(`an import cannot move a reader away from ${where} when a full page arrives`,async t=>{
    const {page,action,close,capture} = await open(browser)
    t.after(close)
    await page.setViewportSize({width:640,height:360})
    await action('history').press('Enter')
    const dialog = page.getByRole('dialog')
    const picker = await chooseFolder(page,action('results'),dialog.getByRole('status'))
    const rows = dialog.locator('.history button')
    if (where==='close') await dialog.getByRole('button',{name:'Close'}).focus()
    if (where==='record') await rows.last().focus()
    if (where==='scroll') await dialog.evaluate(el=>{el.scrollTop=el.scrollHeight})
    const active = () => page.evaluate(()=>document.activeElement.dataset.id ?? document.activeElement.dataset.action)
    const id = await active()
    const reading = rows.last()
    const top = (await reading.boundingBox()).y
    await page.evaluate(()=>{
      const [newest] = window.data.history
      const additions = Array.from({length:40},(_,i)=>({...newest,id:'added-'+i,at:newest.at+40000-i*1000}))
      window.data.history.unshift(...additions)
    })
    await picker.release({added:40,duplicates:0,skipped:0})
    await dialog.getByRole('status').filter({hasText:'40 measurements added.'}).waitFor()
    if (where==='close') {
      assert.equal(await active(),'close')
      await page.keyboard.press('Enter')
      assert(!await dialog.isVisible())
    } else {
      assert(Math.abs((await reading.boundingBox()).y-top)<=1)
      if (where==='record') {
        assert.equal(await active(),id)
        await capture('history-stays-on-record')
        await page.keyboard.press('Enter')
        assert.equal(await dialog.locator('.history').count(),0)
        assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='choose_folder').length),1)
      } else {
        await dialog.getByRole('button',{name:'Show updated tests'}).press('Enter')
        await rows.nth(39).waitFor()
        assert.equal(await rows.first().getAttribute('data-id'),'added-0')
      }
    }
    assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
  })
}

for (const where of ['Older tests','on the list','in the record','back on the list']) {
  test(`history keeps the new result reachable when an import finishes ${where}`,async t=>{
    const {page,action,close,capture} = await open(browser)
    t.after(close)
    await page.setViewportSize({width:640,height:360})
    await page.evaluate(()=>{
      const [run] = window.data.history
      window.archive = Array.from({length:48},(_,i)=>({...run,id:'old-'+i,at:run.at-60000*i}))
    })
    await action('history').press('Enter')
    const dialog = page.getByRole('dialog')
    const picker = await chooseFolder(page,action('results'),dialog.getByRole('status'))
    const row = dialog.locator('[data-id="old-20"]').first()
    const older = action('older')
    const back = dialog.locator('[data-action="history"][data-id]')
    if (where==='Older tests') await older.focus()
    else {
      await row.focus()
      if (where!=='on the list') await page.keyboard.press('Enter')
      if (where==='back on the list') await back.press('Enter')
    }
    const top = (await (where==='Older tests'?older:where==='in the record'?back:row).boundingBox()).y
    await page.evaluate(()=>{
      const [run] = window.archive
      window.archive.unshift({...run,id:'arrived',at:run.at+60000})
    })
    await picker.release({added:1,duplicates:0,skipped:0})
    await page.waitForFunction(()=>window.commands.filter(c=>c.name==='home').length===2)
    if (where==='Older tests') {
      assert(await older.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().top>=
        document.querySelector('.sheet-head').getBoundingClientRect().bottom+4))
      assert.equal((await older.boundingBox()).y,top)
      await capture('import-before-older')
      await page.keyboard.press('Enter')
      await action('newer').waitFor()
      return
    }
    if (where==='on the list') await page.keyboard.press('Enter')
    if (where!=='back on the list') await back.press('Enter')
    assert(await row.evaluate(el=>el===document.activeElement))
    const link = dialog.getByRole('button',{name:'Show updated tests'})
    assert(await link.isVisible())
    assert.equal(await dialog.getByRole('status').innerText(),'1 measurement added.')
    await link.press('Enter')
    assert.equal(await dialog.locator('.history button').first().getAttribute('data-id'),'arrived')
    assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='choose_folder').length),1)
  })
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

test('replacing a rejected copy keeps the chosen processor or layer count for that file', async t=>{
  for (const layers of [0,12]) {
    const data = JSON.parse(readFileSync(new URL('recorded-splits.json',import.meta.url)))
    const {page,action,capture,close} = await open(browser,{data})
    t.after(close)
    await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
    const slider = page.locator('#layers')
    await slider.press('Home')
    for (let i=0;i<layers;i++) await slider.press('ArrowRight')
    // Return the recorded placement only when Home asks for it. Auto uses 33 layers.
    await page.evaluate(layers=>{
      const bridge = window.__TAURI__.core
      const invoke = bridge.invoke
      bridge.invoke = async (name,args)=>{
        const reply = await invoke(name,args)
        if (name==='home' && args.choices.layers===layers) {
          const point = reply.projection.points[layers]
          const last = reply.history.find(run=>run.id===point.measurement)
          Object.assign(reply.setup,point,{layers,last,backend:last.backend,
            gpu:layers ? last.gpu : null,runtimeId:last.build})
        }
        return reply
      }
    },layers)
    await page.locator('#apply').press('Enter')
    await action('test').press('Enter')
    await action('cancel').waitFor()
    await page.evaluate(()=>{window.stage={stage:'failed',interruption:'modelCopy'}})
    const picker = await chooseFolder(page,action('replace-copy'),page.locator('main .folder-status'))
    await picker.release({added:1})
    await action('test').waitFor()
    const calls = await page.evaluate(()=>window.commands)
    const starts = calls.filter(c=>c.name==='start')
    assert.equal(starts.length,1)
    const {offer} = starts[0].args
    assert.equal(offer.layers,layers)
    assert.equal(calls.find(c=>c.name==='choose_folder').args.replacing,offer.identity)
    assert.deepEqual(calls.filter(c=>c.name==='home').at(-1).args.choices,offer.choices)
    assert.match(await page.locator('.decision .reason').innerText(),layers ? /part of the model/ : /your processor/)
    await capture('replacement-layers-'+layers+'-fixture')
  }
})

test('a replacement waits for the open history sheet and yields to a different saved test',async t=>{
  for (const review of [false,true]) {
    const data = fixture()
    const other = data.history[1]
    data.reviewable = {[other.id]:'q4-35'}
    const {page,action,capture,close} = await open(browser,{data,index:indexFixture()})
    t.after(close)
    await action('test').press('Enter')
    await action('cancel').waitFor()
    await page.evaluate(()=>{window.stage={stage:'failed',interruption:'modelCopy'}})
    const picker = await chooseFolder(page,action('replace-copy'),page.locator('main .folder-status'))
    await action('history').press('Enter')
    const row = page.getByRole('dialog').locator('[data-id="'+other.id+'"]')
    await row.focus()
    await picker.release({added:1})
    assert(await row.evaluate(el=>el===document.activeElement))
    assert.equal(await page.locator('main .folder-status').innerText(),'Folder saved.')
    assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='home').length),1)
    if (review) {
      await row.press('Enter')
      await action('review').press('Enter')
    } else {
      await capture('replacement-reading-history-fixture')
      await page.keyboard.press('Escape')
    }
    await page.locator('.decision').waitFor()
    const calls = await page.evaluate(()=>window.commands)
    assert.deepEqual(calls.filter(c=>c.name==='home').map(c=>c.args.choices.selected),
      [null,review ? 'q4-35' : data.setup.model.id])
    assert.equal(calls.filter(c=>c.name==='start').length,1)
    if (!review) assert(await action('history').evaluate(el=>el===document.activeElement))
  }
})
