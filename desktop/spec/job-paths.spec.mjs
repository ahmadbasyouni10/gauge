import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { checked, fixture, open } from './browser.mjs'
import { indexFixture } from './catalog-fixture.mjs'
import { progress } from '../dist/views.js'

test('split transfer includes the parts already present, separate from verification',()=>{
  const data=fixture()
  data.setup.model.files=[{bytes:2**30},{bytes:2**31}]
  data.setup.modelBytes=2**30
  assert.match(progress(data,{stage:'file',fraction:2/3}),/^66% of the 3\.0\sGiB model$/)
  assert.match(progress(data,{stage:'verify',fraction:0.5}),/^50% checked against the published fingerprint$/)
  data.setup.localCopyBytes=2**31
  assert.match(progress(data,{stage:'verify',fraction:0.5}),/^50% through the temporary copy and file check$/)
})

async function visit(t, options) {
  const ui = await open(browser, options)
  t.after(ui.close)
  const {page} = ui
  const dialog = page.getByRole('dialog')
  const picker = page.getByRole('combobox',{name:'What should the model do?'})
  const calls = name => page.evaluate(name=>window.commands.filter(c=>c.name===name).map(c=>c.args),name)
  return {...ui,dialog,picker,calls}
}

test('keyboard route from a focused job through Explore and Rigs keeps the chosen chat depth', async t=>{
  const index = indexFixture()
  const data = fixture()
  const target = index.rigs.reports.findIndex(({report})=>report.model===data.setup.model.id)
  assert.notEqual(target,-1)
  const {page,action,picker,dialog,calls} = await visit(t,{data,index})
  await action('levels').press('Enter')
  await dialog.locator('[data-value="deep"]').press('Enter')
  await picker.press('ArrowDown')
  assert.equal(await picker.inputValue(),'json')
  await action('explore').press('Enter')
  const job = page.getByRole('combobox',{name:'Task'})
  assert.equal(await job.inputValue(),'json')
  await job.press('Home')
  assert.equal(await job.inputValue(),'chat')
  await page.getByRole('button',{name:'Rigs like yours'}).press('Enter')
  const report = page.locator(`[data-index="report"][data-id="${target}"]`)
  await report.press('Enter')
  await page.keyboard.press('Escape')
  assert(await report.evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Enter')
  await dialog.getByRole('button',{name:'Check fit here'}).press('Enter')
  await dialog.getByRole('button',{name:'Check fit on Home'}).press('Enter')
  await picker.waitFor()
  const {choices} = (await calls('home')).at(-1)
  assert.equal(choices.selected,data.setup.model.id)
  assert.deepEqual((await calls('browse')).map(c=>c.choices.level),['json','deep'])
  assert.equal(choices.level,'deep')
  assert.deepEqual(await calls('start'),[])
  await page.reload()
  await action('levels').filter({hasText:'Deep'}).waitFor()
  assert.deepEqual(await calls('start'),[])
})

// Synthetic checks distinguish two three-question suites for the same file.
function arithmetic() {
  const run = checked()
  run.id = 'local-math'
  run.checkLevel = 'math'
  const questions = ['Calculate totals','Apply a discount','Split a budget']
  run.checks.forEach((q,i)=>{q.name=questions[i]})
  return run
}

for (const route of ['retry','change the memory reserve']) {
  test('the saved task pins the original file when you '+route, async t=>{
    const data = fixture()
    const run = arithmetic()
    data.history = [run]
    data.setup.last = run
    data.reviewable = {[run.id]:data.setup.model.id}
    const {page,action,dialog,calls} = await visit(t,{data})
    await action('history').press('Enter')
    await dialog.locator('[data-action="record"]').press('Enter')
    await dialog.getByText('Arithmetic answer checks').waitFor()
    await page.evaluate(route=>{
      const api = window.__TAURI__.core
      const invoke = api.invoke
      const setup = window.data.setup
      setup.model.files[0].sha256 = '9'.repeat(64)
      setup.installed = false
      setup.modelBytes = setup.model.files[0].bytes
      setup.last = null
      let first = true
      api.invoke = async (name,args)=>{
        const response = await invoke(name,args)
        if (name==='home' && first) {
          first = false
          if (route==='retry') throw new Error('Could not read the file index.')
          await new Promise(resolve=>{window.release=resolve})
          window.done = true
        }
        return response
      }
    },route)
    await dialog.getByRole('button',{name:'Choose this file on Home'}).press('Enter')
    if (route==='retry') {
      await page.getByRole('button',{name:'Try again'}).press('Enter')
    } else {
      await page.waitForFunction(()=>!!window.release)
      await action('reserve').press('Space')
      await page.evaluate(()=>window.release())
      await page.waitForFunction(()=>window.done)
    }
    const requests = (await calls('home')).slice(1)
    assert.equal(requests.length,2)
    for (const {choices} of requests) {
      assert.equal(choices.level,'math')
      assert.equal(choices.selected,data.setup.model.id)
    }
    assert.equal(requests[1].choices.reserve,route!=='retry')
    assert.equal(await page.locator('main h1').innerText(),'File changed')
    assert.equal(await action('test').count(),0)
    assert.deepEqual(await calls('start'),[])
  })
}

test('a delayed task quote respects Tab to the next preference', async t=>{
  const {page,picker,action,calls} = await visit(t)
  await page.evaluate(()=>{
    const api = window.__TAURI__.core
    const invoke = api.invoke
    api.invoke = async (name,args)=>{
      const response = await invoke(name,args)
      if (name==='home') await new Promise(resolve=>{window.release=resolve})
      return response
    }
  })
  await picker.press('ArrowDown')
  await page.waitForFunction(()=>!!window.release)
  assert(await action('test').isDisabled())
  await page.keyboard.press('Tab')
  const balanced = page.getByRole('button',{name:'Balanced'})
  assert(await balanced.evaluate(el=>el===document.activeElement))
  await page.evaluate(()=>window.release())
  await page.locator('.kicker').filter({hasText:'JSON extraction'}).waitFor()
  assert(await balanced.evaluate(el=>el===document.activeElement))
  assert.deepEqual(await calls('start'),[])
})

test('a saved Arithmetic repeat uses its own checks and new cost despite a more recent Quick test', async t=>{
  const data = fixture()
  const selected = arithmetic()
  const newer = {...checked(),id:'local-quick'}
  const {machine,setup} = data
  const {platform,arch,threads} = machine
  machine.appsKnown = true
  const driver = machine.gpus.find(g=>g.name===setup.gpu).driver
  for (const run of [selected,newer]) {
    run.at = Date.now() - (run===selected ? 120000 : 60000)
    run.environment = {status:'stable',platform,arch,threads,driver}
  }
  data.history = [newer,selected]
  data.reviewable = {[newer.id]:setup.model.id,[selected.id]:setup.model.id}
  Object.assign(setup,{last:newer,checkRunId:newer.id})
  const {page,action,dialog,calls,picker,capture} = await visit(t,{data})
  await page.evaluate(()=>{
    const api = window.__TAURI__.core
    const invoke = api.invoke
    api.invoke = async (name,args)=>{
      if (name!=='compare_apps') return invoke(name,args)
      window.commands.push({name,args})
      const {id,at,apps,firstMs,decode} = window.data.history.find(r=>r.id===args.id)
      return {kind:'single',selected:{id,at,apps,firstMs,decode,passed:3,attempted:3,expected:3,
        ramFree:window.data.machine.ramAvailable,graphicsFree:null}}
    }
  })
  await action('history').press('Enter')
  await dialog.getByRole('button',{name:/Arithmetic/}).press('Enter')
  await dialog.getByRole('button',{name:'How open apps affect speed'}).press('Enter')
  await dialog.locator('.app-caption').filter({hasText:'Arithmetic'}).waitFor()
  assert.deepEqual(await calls('compare_apps'),[{id:selected.id}])
  await page.evaluate(id=>{
    window.data.machine.apps = ['browser','music']
    const setup = window.data.setup
    setup.checkRunId = id
    setup.installed = false
    setup.modelBytes = setup.model.files[0].bytes
  },selected.id)
  await dialog.getByRole('button',{name:'Review repeat test'}).press('Enter')
  await page.locator('.reason').filter({hasText:/Repeat the Arithmetic test/}).waitFor()
  assert.equal(await picker.inputValue(),'math')
  assert.equal((await calls('home')).at(-1).repeatOf,selected.id)
  assert.deepEqual(await calls('start'),[])
  await page.getByRole('button',{name:'Download & test'}).press('Enter')
  await action('cancel').waitFor()
  const launches = await calls('start')
  assert.equal(launches.length,1)
  const {offer} = launches[0]
  assert.equal(offer.repeatOf,selected.id)
  assert.equal(offer.choices.level,'math')
  assert.equal(offer.identity,selected.identity)
  assert.equal(offer.modelBytes,setup.model.files[0].bytes)
  await page.evaluate(()=>{window.stage={stage:'file',job:'test',fraction:0.42}})
  await page.getByRole('heading',{name:'Downloading the model',exact:true}).waitFor()
  assert.equal(await page.getByRole('progressbar').getAttribute('value'),'0.42')
  assert.match(await page.locator('main .reason').innerText(),/^42% of the 5\.3\sGiB model$/)
  assert(await action('cancel').isEnabled())
  await capture('test-downloading-fixture')
  await page.evaluate(()=>{window.stage={stage:'load',job:'test',fraction:null}})
  await page.getByRole('heading',{name:'Loading the model',exact:true}).waitFor()
  assert.equal(await page.locator('progress').getAttribute('value'),null)
  assert.doesNotMatch((await page.locator('.working > :not(.live)').allInnerTexts()).join('\n'),/%|GiB model/)
  assert(await action('cancel').isEnabled())
  await capture('test-loading-model-fixture')
  await page.evaluate(()=>{window.stage={stage:'check',fraction:1/3}})
  await page.getByText('1 of 3 answers checked').waitFor()
  assert.match(await page.locator('main').innerText(),/arithmetic/i)
})

for (const variant of ['matching file','changed bytes','changed precision']) {
  test('a newly saved task can return to its file from history only for a match · '+variant, async t=>{
    const data = fixture()
    const run = arithmetic()
    // Simulate a stale response with the same display name, never a real job.
    if (variant==='changed bytes') run.identity = 'a'.repeat(64)
    if (variant==='changed precision') run.quant = 'Q5_K_M'
    data.history = []
    data.reviewable = {}
    data.setup.last = null
    const {page,picker,action,dialog,calls} = await visit(t,{data})
    await picker.selectOption('math')
    await action('test').press('Enter')
    await action('cancel').waitFor()
    await page.evaluate(run=>{window.stage={stage:'complete',run}},run)
    await page.getByRole('button',{name:'Test details'}).press('Enter')
    await dialog.getByText('Arithmetic answer checks').waitFor()
    const review = dialog.getByRole('button',{name:'Choose this file on Home'})
    if (variant!=='matching file') {
      assert.equal(await review.count(),0)
      return
    }
    assert(await review.isVisible())
    // The history sheet now reads committed rows independently of Home.
    await page.evaluate(run=>{
      window.data.history.unshift(run)
      window.data.reviewable[run.id] = window.data.setup.model.id
    },run)
    await dialog.getByRole('button',{name:'All tests'}).press('Enter')
    await dialog.getByRole('button',{name:/Arithmetic/}).press('Enter')
    await review.press('Enter')
    await picker.waitFor()
    const {choices} = (await calls('home')).at(-1)
    assert.equal(choices.selected,data.setup.model.id)
    assert.equal(choices.level,'math')
    assert.equal(choices.layers,null)
    assert.equal((await calls('start')).length,1)
  })
}

test('a writing sample under different settings still names the task that passed', async t=>{
  const data = fixture()
  const prior = {...arithmetic(),context:8192}
  data.history = [prior]
  data.setup.last = prior
  const {page,picker,dialog,action,calls} = await visit(t,{data})
  await page.setViewportSize({width:320,height:640})
  await picker.selectOption('json')
  await page.locator('.kicker').filter({hasText:'JSON extraction'}).waitFor()
  const evidence = page.locator('.evidence')
  assert.match(await evidence.innerText(),/different settings/i)
  assert.match(await evidence.innerText(),/arithmetic/i)
  assert.doesNotMatch(await evidence.innerText(),/JSON extraction|Cooking/)
  await evidence.press('Enter')
  await dialog.getByText('Arithmetic answer checks').waitFor()
  await page.keyboard.press('Escape')
  assert(await action('test').isEnabled())
  assert.deepEqual(await calls('start'),[])
})

// Adversarial transport fixture. A delayed call can reach the worker after
// another call, or only its acknowledgement can be delayed.
for (const delayed of ['dispatch','acknowledgement']) {
  test('Cancel accounts for a delayed start '+delayed, async t=>{
    const {page,picker,action,calls,capture} = await visit(t)
    await picker.selectOption('tools')
    await page.evaluate(delayed=>{
      const api = window.__TAURI__.core
      const invoke = api.invoke
      const hold = ()=>new Promise(resolve=>{window.deliver=resolve})
      api.invoke = async (name,args)=>{
        if (name==='start' && delayed==='dispatch') await hold()
        // Native Stop before any worker exists is a no-op.
        if (name==='stop' && window.stage.stage==='idle') return
        const result = await invoke(name,args)
        if (name==='start' && delayed==='acknowledgement') await hold()
        return result
      }
    },delayed)
    await action('test').press('Enter')
    await page.waitForFunction(()=>!!window.deliver)
    await action('cancel').press('Enter')
    const cancelled = page.getByRole('heading',{name:'Test cancelled'})
    const premature = delayed==='dispatch' && await cancelled.isVisible()
    await page.getByRole('heading',{name:'Releasing memory'}).waitFor()
    assert.equal(await action('cancel').count(),0)
    assert.equal((await calls('start')).length,delayed==='dispatch'?0:1)
    if (delayed==='dispatch') await capture('test-stop-pending-fixture')
    await page.evaluate(()=>window.deliver())
    await page.waitForFunction(()=>window.commands.some(c=>c.name==='start'))
    await cancelled.waitFor()
    assert.equal(await page.evaluate(()=>window.stage.stage),'cancelled')
    assert.equal(premature,false)
    assert.equal((await calls('start')).length,1)
    assert.equal(await action('chat').count(),0)
  })
}
