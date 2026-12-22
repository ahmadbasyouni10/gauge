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
  return {...ui,picker:ui.page.getByRole('combobox',{name:'What should the model do?'})}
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
  await page.locator('main').getByText(/Search three generated lists/).waitFor()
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
  const {page,action,picker,capture}=await setup(t)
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
  assert.match(await page.locator('.decision .kicker').innerText(),/Checking Arithmetic test/i)
  await capture('job-quote-pending-fixture')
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
  await page.getByRole('heading',{name:'JSON extraction passed'}).waitFor()
  assert.match(await page.locator('.reason').innerText(),/All 3 checks passed\. The reply started after .*Deep chat test failed/)
  assert.equal(await action('retest').count(),0)
  assert.equal(await page.locator('main .primary').count(),1)
  await capture('job-different-result')
  await page.getByRole('button',{name:/See the chat result.*14 Dec.*Missed.*Follow instructions.*Extract JSON/}).click()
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
    if (job==='json') await capture('job-checking-small-fixture')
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
    const main=page.getByRole('button',{name:'Browse coding tools'})
    await main.waitFor()
    assert.equal(await action('chat').count(),0)
    assert(await main.evaluate(b=>b.getBoundingClientRect().bottom<=innerHeight && b.scrollWidth<=b.clientWidth))
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await capture('job-harnesses-'+start)
    await main.press('Enter')
    await page.locator('[data-index="tool"][data-id="opencode"]').waitFor()
    assert.equal(await page.locator('.catalog-tabs [aria-pressed="true"]').getAttribute('data-id'),'all')
    assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='browse').length),1)
    await capture('job-harnesses-list-from-'+start+'-fixture')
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
  await page.getByRole('button',{name:/Quick chat test.*14 Dec.*Missed.*Follow instructions.*Extract JSON/}).click()
  await page.getByText('Quick answer checks').waitFor()
})

function timed(data,run) {
  const {platform,arch,threads,gpus} = data.machine
  data.machine.appsKnown=true
  run.environment={platform,arch,threads,driver:gpus[0].driver,status:'stable'}
  return run
}

test('a writing rate from another job is never a passing chat result',async t=>{
  const data=fixture()
  const latest=timed(data,measured('json'))
  Object.assign(data.setup,{timing:'responsive',last:latest})
  data.history=[latest]
  const {page,picker,action,capture}=await setup(t,{data})
  const evidence=page.locator('.evidence')
  assert.match(await evidence.innerText(),/JSON extraction test[\s\S]*35 tokens\/s[\s\S]*Chat answers haven’t been checked/)
  assert.doesNotMatch(await evidence.innerText(),/Cooking|passed/)
  assert.equal(await page.locator('main .primary').getAttribute('data-action'),'test')
  const failure=checked('cooked','deep')
  await page.evaluate(miss=>{
    window.data.chatFailureId=miss.id
    window.data.history.push(miss)
  },failure)
  await picker.selectOption('math')
  await page.getByText(/Arithmetic answers haven’t been checked/).waitFor()
  const review=page.getByRole('button',{name:/Deep chat test.*14 Dec.*Missed.*Follow instructions.*Extract JSON/})
  await review.waitFor()
  await capture('choice-unchecked')
  await review.press('Enter')
  await page.getByText('Deep answer checks').waitFor()
  assert.equal(await action('cancel').count(),0)
})

test('a passing result cannot hide the memory needed while loading, or vice versa',async t=>{
  const data=fixture()
  const chat=checked()
  data.machine.ramAvailable=5*1024**3
  Object.assign(data.setup,{checkRunId:chat.id,last:chat,loadingRam:Math.round(5.7*1024**3)})
  data.history=[chat]
  const {page,picker,capture}=await setup(t,{data})
  const main=page.locator('.decision')
  assert.match(await main.innerText(),/passed all 3 Quick chat checks[\s\S]*Loading may use[\s\S]*Closing apps can help/)
  await capture('choice-memory-chat-fixture')
  await page.evaluate(run=>{
    const {data}=window
    data.machine.ramAvailable=6*1024**3
    data.history.unshift(run)
    Object.assign(data.setup,{checkRunId:run.id,last:run})
  },measured('math'))
  await picker.selectOption('math')
  await main.getByText(/passed all 3 checks for this task/).waitFor()
  assert.match(await main.innerText(),/Loading may use.*less than the .*kept for other apps/)
  await capture('choice-memory-task-fixture')
})

test('an earlier full pass and a separate timed reply keep distinct links and estimates',async t=>{
  const data=fixture()
  const slow=timed(data,checked())
  slow.decode=2
  slow.elapsedMs=84_000
  Object.assign(slow.verdict,{grade:'cooked',reason:'verySlow'})
  const latest=timed(data,measured('math'))
  latest.elapsedMs=36000
  Object.assign(data.setup,{timing:'responsive',last:latest,checkRunId:slow.id})
  data.history=[latest,slow]
  const {page,action,capture}=await setup(t,{data})
  const evidence=page.locator('.evidence')
  assert.equal(await page.locator('main .primary').getAttribute('data-action'),'chat')
  assert.equal(await evidence.count(),2)
  assert.match(await evidence.first().innerText(),/All 3 Quick checks passed/)
  assert.match(await evidence.last().innerText(),/Writing sample from Arithmetic[\s\S]*35 tokens\/s/)
  assert.doesNotMatch(await page.locator('main').innerText(),/Cooking|Cooked|Simmering/)
  assert.match(await page.locator('.test-cost').innerText(),/About 84 s/)
  assert.match(await page.locator('.decision .kicker').innerText(),/Q4_K_M/)
  assert.match(await page.locator('.reason').innerText(),/passed all 3 Quick chat checks.*separate writing test measured 35 tokens\/s/)
  assert.match(await page.locator('.test-cost').innerText(),/Retest[\s\S]*Quick · 3 checks/)
  assert.equal(await action('test').evaluate(el=>!!el.closest('.test-cost')),true)
  assert.equal(await action('chat').evaluate(el=>!!el.closest('.test-cost')),false)
  await capture('choice-later-writing')
  await evidence.first().press('Enter')
  await page.getByText('Quick answer checks').waitFor()
  await page.keyboard.press('Escape')
  await evidence.last().press('Enter')
  await page.getByText('Arithmetic answer checks').waitFor()
  await page.keyboard.press('Escape')
  await action('setup').click()
  await page.getByText('How we estimated this').click()
  await page.getByText(/this test took 84 seconds here/).waitFor()
})

function slowSample() {
  const data=fixture()
  const good=timed(data,measured('json'))
  const latest=timed(data,checked())
  latest.at=data.machine.at-60_000
  good.at=latest.at-60_000
  latest.decode=2.99
  Object.assign(latest.verdict,{grade:'cooked',reason:'verySlow'})
  Object.assign(data.setup,{timing:'tooSlow',last:latest,checkRunId:good.id})
  data.history=[latest,good]
  return data
}

for (const width of [1220,320]) test('a later slow sample calls for a retest and keeps earlier JSON answers at '+width+' px',async t=>{
  const data=slowSample()
  const {page,picker,action,capture}=await setup(t,{data,manualClock:true})
  await page.setViewportSize({width,height:width===320 ? 640 : 820})
  await picker.selectOption('json')
  const primary=page.locator('.decision .primary[data-action="test"]')
  await primary.filter({hasText:'Test again'}).waitFor()
  const reason='It wrote under 3 tokens/s. A 500-token reply would take about 2.8 minutes after startup.'
  const cost='JSON extraction test, 3 checks. Already downloaded. About 3 min.'
  assert.equal(await page.locator('#offer-reason').innerText(),reason)
  assert.match(await page.locator('.test-cost').innerText(),/Already downloaded\s+3 checks\s+About 3 min/)
  assert.equal(await page.locator('#announce').textContent(),'Recommendation updated. Qwen3.5 9B, Q4_K_M. Test again. '+cost+' '+reason)
  const session=await page.context().newCDPSession(page)
  const {nodes}=await session.send('Accessibility.getFullAXTree')
  await session.detach()
  const button=nodes.find(n=>!n.ignored && n.role.value==='button' && n.name?.value==='Test again')
  assert.equal(button?.description?.value,'Qwen3.5 9B Q4_K_M '+cost+' '+reason)
  assert.equal(await action('chat').count(),0)
  const evidence=page.locator('.evidence')
  assert.deepEqual(await evidence.evaluateAll(rows=>rows.map(el=>el.dataset.id)),['test-json','test-quick'])
  assert.match(await evidence.first().innerText(),/JSON extraction test.*14 Dec.*23:55\s+All 3 checks passed/s)
  assert.match(await evidence.last().innerText(),/Writing sample from Quick.*14 Dec.*23:56\s+under 3 tokens\/s.*2\.8 minutes for 500 tokens/s)
  assert.doesNotMatch(await page.locator('main').innerText(),/Cooking|Simmering|Cooked|Recommended for|smaller file/)
  assert(await picker.evaluate(el=>el===document.activeElement && document.documentElement.scrollWidth<=innerWidth &&
    !window.commands.some(c=>c.name==='start')))
  assert(await primary.evaluate(el=>el.offsetHeight>=24 && el.scrollWidth<=el.clientWidth))
  await capture(width===320?'choice-slow-320':'choice-slow')
  await primary.press('Enter')
  await action('cancel').waitFor()
  const offer=await page.evaluate(()=>window.commands.find(c=>c.name==='start').args.offer)
  assert.equal(offer.identity,data.setup.last.identity)
  assert.equal(offer.choices.level,'json')
  assert.equal(offer.modelBytes+offer.runtimeBytes,0)
})

test('slow writing alone never turns a first task or a download into a local retest',async t=>{
  const data=slowSample()
  const id=data.setup.checkRunId
  data.setup.checkRunId=null
  data.setup.last.decode=2
  const {page,picker,action}=await setup(t,{data,manualClock:true})
  await picker.selectOption('math')
  await page.locator('.kicker').filter({hasText:'Arithmetic'}).waitFor()
  assert.equal(await action('test').innerText(),'Test this model')
  assert.match(await page.locator('#announce').textContent(),/Test this model\. Arithmetic test, 3 checks.*2 tokens\/s.*4\.2 minutes/)
  await page.evaluate(id=>{
    const s=window.data.setup
    Object.assign(s,{installed:false,checkRunId:id,modelBytes:s.model.files[0].bytes})
  },id)
  await picker.selectOption('json')
  await action('test').filter({hasText:'Download & test'}).waitFor()
  assert.match(await page.locator('#announce').textContent(),/Download & test\. JSON extraction test, 3 checks\. 5\.3\sGiB download.*after download.*2 tokens\/s.*4\.2 minutes/)
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

test('a driver change leaves the grade in the past and offers a retest',async t=>{
  const data=fixture()
  const old=timed(data,checked())
  old.environment.driver='other'
  old.decode=2
  Object.assign(old.verdict,{grade:'cooked',reason:'verySlow'})
  Object.assign(data.setup,{last:old,checkRunId:old.id})
  data.history=[old]
  const {page,action,capture}=await setup(t,{data})
  assert.match(await page.locator('.evidence').innerText(),/Driver changed/)
  assert.match(await page.locator('.reason').innerText(),/Test again/)
  assert.equal(await action('chat').count(),0)
  assert.equal(await action('test').innerText(),'Test again')
  await capture('choice-driver')
})

test('both files in a writing comparison open the original tests even at 320 px',async t=>{
  const data=fixture()
  const winner=timed(data,checked())
  const other={...timed(data,checked()),id:'checks',title:'Second file',identity:'a'.repeat(64)}
  const sample={...other,id:'pace',decode:18,at:other.at+60000,checkLevel:'json',checks:measured('json').checks}
  Object.assign(data.setup,{timing:'responsive',last:winner,checkRunId:winner.id})
  data.alternative={checks:other.id,writing:sample.id}
  data.history=[sample,winner,other]
  const {page,action,capture}=await setup(t,{data})
  await page.getByText(/It wrote faster than Second\sfile/).waitFor()
  await action('setup').click()
  const rows=page.locator('.pace-pair button')
  assert.equal(await rows.count(),3)
  for(const width of [1220,801,610,480,320]){
    await page.setViewportSize({width,height:720})
    assert(await page.evaluate(()=>[...document.querySelectorAll('.pace-pair button')].every(b=>{
      const arrow=b.querySelector('.icon').getBoundingClientRect()
      const rect=b.getBoundingClientRect()
      return b.scrollWidth<=b.clientWidth && rect.height>=24 && rect.right-arrow.right<10
    })))
  }
  await capture('choice-compared-small')
  assert.match(await rows.last().innerText(),/Second file · Quick answers/)
  await rows.last().press('Enter')
  await page.getByText('Quick answer checks').waitFor()
  await page.keyboard.press('Escape')
  await action('setup').click()
  await rows.nth(1).press('Enter')
  await page.getByText('JSON extraction answer checks').waitFor()
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
})
