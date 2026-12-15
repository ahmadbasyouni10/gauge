import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { indexFixture } from './catalog-fixture.mjs'
import { checked, fixture, open } from './browser.mjs'

// Independent display fixtures. Native tests decide whether a run earns a grade.
const tasks = {
  json: ['JSON extraction','Extract JSON','List open orders','Apply a correction'],
  math: ['Arithmetic','Calculate totals','Apply a discount','Split a budget'],
  recall: ['Record lookup','Find two records','Find the latest bin','Match route and day'],
  tools: ['Tool requests','Call a tool','Choose a lookup','Skip an unneeded call'],
}
function measured(level) {
  const run=checked()
  run.id='test-'+level
  run.checkLevel=level
  run.at+=1000
  run.checks.forEach((row,i)=>{row.name=tasks[level][i+1]})
  return run
}
async function setup(t, options={}) {
  const ui=await open(browser,options)
  t.after(ui.close)
  return {...ui,picker:ui.page.getByRole('combobox',{name:'What do you need?'})}
}

test('job preferences persist without changing the previous chat depth or accepting an offer',async t=>{
  const {page,action,picker,capture}=await setup(t)
  assert.equal(await picker.inputValue(),'chat')
  await capture('job-default')
  await action('levels').click()
  await page.locator('dialog [data-value="deep"]').click()
  await action('levels').filter({hasText:'Deep'}).waitFor()
  await picker.selectOption('recall')
  await page.locator('.kicker').filter({hasText:'Record lookup'}).waitFor()
  assert(await picker.evaluate(el=>el===document.activeElement))
  assert.equal(await action('levels').count(),0)
  await page.locator('.support').getByText(/Search three generated lists/).waitFor()
  assert(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight))
  await capture('job-recall')
  await page.reload()
  await picker.waitFor()
  assert.equal(await picker.inputValue(),'recall')
  await action('setup').click()
  await page.getByRole('dialog').getByText(/Search three generated lists/).waitFor()
  await page.keyboard.press('Escape')
  await picker.selectOption('chat')
  await action('levels').filter({hasText:'Deep'}).waitFor()
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

test('a late job quote cannot replace the most recent choice', async t=>{
  const {page,action,picker}=await setup(t)
  await page.evaluate(()=>{
    const invoke=window.__TAURI__.core.invoke
    window.__TAURI__.core.invoke=async(name,args)=>{
      const output=await invoke(name,args)
      if(name==='home' && args.choices.level==='math'){
        await new Promise(done=>{window.release=done})
        window.released=true
      }
      return output
    }
  })
  await picker.selectOption('math')
  await page.waitForFunction(()=>!!window.release)
  assert(await action('test').isDisabled())
  await picker.selectOption('json')
  await page.locator('.kicker').filter({hasText:'JSON extraction'}).waitFor()
  await page.evaluate(()=>window.release())
  await page.waitForFunction(()=>window.released)
  await action('test').click()
  await action('cancel').waitFor()
  const commands=await page.evaluate(()=>window.commands.filter(c=>c.name==='start'))
  assert.equal(commands.length,1)
  assert.equal(commands[0].args.offer.choices.level,'json')
})

test('a narrow pass keeps the failed chat question visible and never offers to fix it with that job',async t=>{
  const {page,action,picker,capture}=await setup(t)
  await picker.selectOption('json')
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(stage=>{window.stage=stage},{
    stage:'complete',run:measured('json'),previousFailure:checked('cooked','deep'),
  })
  await page.getByRole('heading',{name:'Task passed'}).waitFor()
  assert.match(await page.locator('.reason').innerText(),/All 3 JSON extraction checks passed.*Deep chat test failed/)
  assert.equal(await action('retest').count(),0)
  assert.equal(await page.locator('main .primary').count(),1)
  await capture('job-different-result')
  await page.getByRole('button',{name:'See the chat result'}).click()
  await page.getByText('Deep answer checks').waitFor()
  await page.keyboard.press('Escape')
  await action('chat').click()
  await page.locator('#messages').filter({hasText:'as JSON'}).waitFor()
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='send')))
})

for(const [job,[title]] of Object.entries(tasks)){
  test(job+' has a scoped offer, progress and result at 320 px',async t=>{
    const data=fixture()
    data.setup.last=null
    data.history=[]
    const {page,action,picker,capture}=await setup(t,{data})
    await page.setViewportSize({width:320,height:640})
    await picker.selectOption(job)
    await page.locator('.kicker').filter({hasText:title}).waitFor()
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    assert((await action('test').boundingBox()).y+48<=640)
    await capture('job-'+job+'-small')
    await action('test').click()
    await action('cancel').waitFor()
    const offer=await page.evaluate(()=>window.commands.find(c=>c.name==='start').args.offer)
    assert.equal(offer.choices.level,job)
    await page.evaluate(()=>{window.stage={stage:'check',fraction:2/3}})
    await page.getByText('2 of 3 answers checked').waitFor()
    await page.evaluate(run=>{window.stage={stage:'complete',run}},measured(job))
    await page.getByRole('heading',{name:'Cooking'}).waitFor()
    const label=await page.locator('.kicker').textContent()
    assert(label.includes(title+' test'))
    assert(!label.includes('chat'))
    assert.equal(await page.locator('main .primary').count(),1)
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await capture('result-'+job+'-small')
    await page.getByRole('button',{name:/Test details/}).click()
    await page.getByText(title+' answer checks').waitFor()
    await page.getByText('How the verdict works').click()
    await page.getByText(/three examples only/).waitFor()
  })
}

for (const start of ['home','result']) {
  test('tool requests on '+start+' lead to the harness directory at 320 px',async t=>{
    const data=fixture()
    const run=measured('tools')
    if (start==='home') {
      Object.assign(data.setup,{checkRunId:run.id,last:run})
      data.history=[run]
    }
    const {page,picker,capture,action}=await setup(t,{data,index:indexFixture()})
    await page.setViewportSize({width:320,height:640})
    await picker.selectOption('tools')
    if(start==='result') {
      await page.getByText(/No tool runs/).waitFor()
      await action('test').click()
      await action('cancel').waitFor()
      await page.evaluate(run=>{window.stage={stage:'complete',run}},run)
    }
    const main=page.getByRole('button',{name:'Browse harnesses'})
    await main.waitFor()
    assert.equal(await action('chat').count(),0)
    assert(await main.evaluate(b=>b.getBoundingClientRect().bottom<=innerHeight && b.scrollWidth<=b.clientWidth))
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await capture('job-harnesses-'+start)
    await main.press('Enter')
    await page.locator('[data-index="tool"][data-id="opencode"]').waitFor()
    assert.equal(await page.locator('.catalog-tabs [aria-pressed="true"]').getAttribute('data-id'),'all')
    assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='browse').length),1)
    await capture('job-harnesses-list')
    await action('home').first().press('Enter')
    await picker.waitFor()
    assert.equal(await picker.inputValue(),'tools')
  })
}

test('a slow task pass keeps the speed verdict beside the unresolved chat result',async t=>{
  const {page,action,picker}=await setup(t)
  await picker.selectOption('math')
  await action('test').click()
  await action('cancel').waitFor()
  const run=measured('math')
  run.decode=2
  Object.assign(run.verdict,{grade:'cooked',reason:'verySlow'})
  await page.evaluate(stage=>{window.stage=stage},{stage:'complete',run,previousFailure:checked('cooked','deep')})
  await page.getByRole('heading',{name:'Cooked'}).waitFor()
  assert.match(await page.locator('.reason').innerText(),/500-token.*Deep chat test failed/)
  await page.getByRole('button',{name:'See the chat result'}).waitFor()
  await page.getByRole('button',{name:'Check alternatives'}).waitFor()
})

test('a focused pass and a failed chat test remain separate on Home',async t=>{
  const data=fixture()
  const miss=checked('cooked')
  const pass=measured('math')
  Object.assign(data.setup,{checkRunId:pass.id,last:pass})
  data.history=[pass,miss]
  data.chatFailureId=miss.id
  const {page,picker,capture}=await setup(t,{data})
  await picker.selectOption('math')
  await page.getByText(/passed all 3 checks/).waitFor()
  assert.doesNotMatch(await page.locator('.decision,.evidence').allInnerTexts().then(a=>a.join(' ')),/Cooking/)
  await page.getByRole('button',{name:'Try arithmetic in chat'}).waitFor()
  await page.getByText('Retest · 3 checks').waitFor()
  assert(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight))
  await capture('job-conflict')
  for (const width of [960,1080,1280]) {
    await page.setViewportSize({width,height:820})
    assert(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight),String(width))
  }
  await page.getByRole('button',{name:'Missed a Quick chat check'}).click()
  await page.getByText('Quick answer checks').waitFor()
})
