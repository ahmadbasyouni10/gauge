import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { fixture, open, checked, holdNextReply } from './browser.mjs'

test('choosing a level changes the offer without running it', async () => {
  const {page,action,capture,close} = await open(browser)
  assert.match(await action('levels').innerText(), /Quick/)
  await action('levels').click()
  const dialog = page.getByRole('dialog')
  assert.equal(await dialog.locator('.depth').count(),3)
  const choice = dialog.locator('[aria-pressed="true"]')
  assert(await choice.locator('strong .icon').isVisible())
  assert(await choice.evaluate(el => el.offsetHeight <= Math.max(...[...el.parentElement.children]
    .filter(node => node !== el).map(node => node.offsetHeight))))
  await capture('choose-test')
  await dialog.locator('[data-value="deep"]').click()
  await page.locator('[data-action="levels"]:focus').waitFor()
  assert.match(await action('levels').innerText(), /Deep/)
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
  await action('test').click()
  await action('cancel').waitFor()
  const offer = await page.evaluate(()=>window.commands.find(c=>c.name==='start').args.offer)
  assert.equal(offer.choices.level,'deep')
  await page.evaluate(()=>{window.stage={stage:'check',fraction:1/6}})
  await page.getByText('1 of 6 answers checked').waitFor()
  await page.evaluate(()=>{window.stage={stage:'check',fraction:3/6}})
  await page.getByText('3 of 6 answers checked').waitFor()
  assert.equal(await page.locator('svg.device').count(),0)
  await capture('checking-answers')
  await action('cancel').click()
  await page.getByRole('heading',{name:'Test cancelled'}).waitFor()
  await action('home').click()
  await action('test').waitFor()
  assert.doesNotMatch(await page.locator('.evidence').innerText(),/Cooking|Cooked|Simmering/)
  await close()
})

test('the result explains a miss and never treats a skipped check as a pass', async () => {
  const {page,action,capture,close} = await open(browser)
  await action('levels').click()
  await page.getByRole('dialog').locator('[data-value="deep"]').click()
  await page.locator('[data-action="levels"]:focus').waitFor()
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(run=>{window.stage={stage:'complete',run}},checked('cooked','deep'))
  await page.getByRole('heading',{name:'Cooked'}).waitFor()
  await page.getByText(/3 more checks were skipped/).waitFor()
  assert.match(await page.locator('.reason').innerText(),/1 passed, 2 failed, 3 skipped.*Follow instructions.*Extract JSON/)
  assert.equal(await page.getByRole('status').textContent(),
    'Deep chat test complete. Cooked. '+await page.locator('.reason').textContent())
  assert.deepEqual(await page.locator('.checks b').allInnerTexts(),['Passed','Failed','Failed'])
  assert.equal(await page.locator('.checks img').count(),0)
  assert.equal(await page.locator('.checks details[open]').count(),2)
  assert.equal(await page.locator('main .primary').getAttribute('data-action'),'reset')
  await capture('missed-check')
  await page.locator('main [data-action=record]').click()
  assert.match(await page.locator('#sheet .checks').innerText(),/“From this list, return only the second and fourth words[^]*Bread, Tea, Rice, Water”/)
  const title = await page.getByText('Deep answer checks').boundingBox()
  const bar = await page.locator('.sheet-head').boundingBox()
  assert(title.y >= bar.y + bar.height + 16, 'The heading is hidden under the sticky bar')
  await page.getByText('How the verdict works').click()
  await page.getByText(/at least 15 tokens/).waitFor()
  await capture('check-reason')
  await page.keyboard.press('Escape')
  await action('reset').click()
  await action('test').waitFor()
  await close()
})

test('all three opening misses count before the early stop', async t=>{
  const run=checked('cooked','deep')
  run.checks[0].passed=false
  run.verdict.passed=0
  const {page,action,close}=await open(browser)
  t.after(close)
  await action('levels').click()
  await page.getByRole('dialog').locator('[data-value="deep"]').click()
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(run=>{window.stage={stage:'complete',run}},run)
  await page.getByText('3 more checks were skipped after 3 misses.').waitFor()
  assert.match(await page.locator('.reason').innerText(),/0 passed, 3 failed, 3 skipped/)
})

test('a completion from another session cannot replace or announce a result', async t=>{
  const {page,action,close}=await open(browser,{manualClock:true})
  t.after(close)
  await action('test').press('Enter')
  await page.getByRole('heading',{name:'Checking the model file'}).waitFor()
  await page.evaluate(run=>{window.stage={stage:'complete',sessionId:'other',run}},checked())
  await page.clock.runFor(300)
  assert.match(await page.getByRole('alert').innerText(),/different session/)
  assert.equal(await page.locator('.result').count(),0)
  assert.equal(await page.getByRole('status').textContent(),'')
})

for (const [grade,title] of [['cooking','Cooking'],['simmering','Simmering']]) {
  test(title+' keeps one action and readable test details at 320 px', async () => {
    const {page,action,capture,close} = await open(browser)
    await action('test').press('Enter')
    await page.evaluate(()=>{window.stage={stage:'saving',fraction:null}})
    await page.getByRole('heading',{name:'Saving the result'}).waitFor()
    assert.equal(await page.getByRole('status').textContent(),'Saving the result')
    await page.evaluate(run=>{window.stage={stage:'complete',run,output:'Private reply'}},checked(grade))
    await page.getByRole('heading',{name:title}).waitFor()
    assert.equal(await page.getByRole('status').textContent(),
      'Quick chat test complete. '+title+'. '+await page.locator('.result .reason').textContent())
    assert.equal(await page.locator('main .primary').getAttribute('data-action'),'chat')
    assert.equal(await page.locator('.checks summary').count(),3)
    await capture(grade+'-fixture')
    await action('theme').click()
    await page.setViewportSize({width:320,height:640})
    await page.locator('.checks summary').first().click()
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await capture(grade+'-small-fixture')
    await action('chat').click()
    await page.getByRole('textbox',{name:'Message'}).waitFor()
    await close()
  })
}

test('Home preserves the decisive deeper failure alongside a newer short pass', async () => {
  const data = fixture()
  const quick = checked()
  const deep = checked('cooked','deep')
  deep.at = quick.at - 5000
  data.setup.last = quick
  data.setup.checkRunId = deep.id
  data.setup.failedChecks = true
  data.history = [quick,deep]
  const {page,action,close} = await open(browser,{data})
  assert.doesNotMatch(await page.locator('main').innerText(),/Cooking/)
  assert.match(await page.locator('.reason').innerText(),/Follow instructions/)
  assert.match(await page.locator('.evidence').innerText(),/Earlier Deep chat test[\s\S]*Cooked/)
  assert.doesNotMatch(await page.locator('.evidence').innerText(),/Follow instructions/)
  assert.equal(await page.locator('main [data-action=record]').getAttribute('data-id'),deep.id)
  await page.locator('main [data-action=record]').click()
  await page.getByText('Deep answer checks').waitFor()
  await page.keyboard.press('Escape')
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(([run,previousFailure])=>{window.stage={stage:'complete',run,previousFailure}},[quick,deep])
  await page.getByRole('heading',{name:'Deep needs a retest'}).waitFor()
  assert.match(await page.getByRole('status').textContent(),/^Quick chat test complete\. Deep needs a retest\. .*earlier Deep test failed/)
  await page.getByText('See the earlier failure').click()
  await page.getByText('Deep answer checks').waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('button',{name:'Set up the Deep test again'}).click()
  await action('levels').waitFor()
  assert.match(await action('levels').innerText(),/Deep/)
  const commands = await page.evaluate(()=>window.commands)
  const {choices} = commands.filter(c=>c.name==='home').at(-1).args
  assert.equal(choices.selected,data.setup.model.id)
  assert.equal(choices.layers,data.setup.layers)
  assert.equal(choices.level,'deep')
  assert.equal(commands.filter(c=>c.name==='start').length,1)
  await close()
})

test('a speed run cannot hide a chat pass or make Quick count as Deep', async () => {
  const data = fixture()
  const proof = checked()
  proof.at -= 60000
  data.history.unshift(proof)
  data.setup.checkRunId = proof.id
  const {page,action,capture,close} = await open(browser,{data})
  assert.equal(await page.locator('main .primary').getAttribute('data-action'),'chat')
  assert.match(await page.locator('.evidence').innerText(),/All 3 Quick checks passed/)
  assert.equal(await page.locator('main [data-action=record]').getAttribute('data-id'),proof.id)
  await capture('pass-before-speed')
  await action('levels').click()
  await page.locator('.depth[data-value="deep"]').click()
  await page.locator('[data-action="levels"]:focus').waitFor()
  assert.equal(await page.locator('main .primary').getAttribute('data-action'),'test')
  await close()
})

test('Home uses a newer full retest even if a past failure has the same open apps', async () => {
  const data = fixture()
  const proof = checked('cooking','deep')
  proof.apps = ['another app']
  data.machine.appsKnown = true
  proof.environment = {status:'stable'}
  const older = checked('cooked','standard')
  older.at -= 2000
  data.setup.last = older
  data.setup.checkRunId = proof.id
  data.history = [proof,older]
  const {page,action,capture,close} = await open(browser,{data})
  const evidence = await page.locator('.evidence').innerText()
  assert.match(evidence,/Different apps open/)
  assert.match(evidence,/Deep chat test/)
  assert.match(evidence,/All 6 Deep checks passed/)
  assert.doesNotMatch(evidence,/Cooked/)
  assert.equal(await page.locator('main .primary').getAttribute('data-action'),'chat')
  await capture('corrected-deep')
  await page.locator('main [data-action=record]').click()
  await page.getByText('Deep answer checks').waitFor()
  await close()
})

test('rounding cannot put a reading on the wrong side of a verdict threshold', async () => {
  const data = fixture()
  const slow = checked('simmering')
  slow.decode = 14.998
  const late = {...slow,id:'late',decode:15,firstMs:2001,verdict:{...slow.verdict,reason:'late'}}
  const tooSlow = {...slow,id:'slow',decode:2.999,verdict:{...slow.verdict,grade:'cooked',reason:'verySlow'}}
  data.history = [slow,late,tooSlow]
  data.setup.last = slow
  data.setup.checkRunId = slow.id
  const {page,action,capture,close} = await open(browser,{data})
  assert.match(await page.locator('.evidence').innerText(),/Simmering · under 15 tokens\/s/)
  await action('history').click()
  await page.setViewportSize({width:320,height:640})
  await capture('thresholds')
  assert.match(await page.locator('.history').innerText(),/under 3/)
  await page.locator('.history [data-id="late"]').click()
  await page.getByText('2,001 ms',{exact:true}).waitFor()
  await close()
})

test('completion can expose a failure saved by the CLI after Home opened', async t => {
  const {page,action,capture,close} = await open(browser)
  t.after(close)
  const previousFailure = checked('cooked','deep')
  const run = checked()
  previousFailure.at = run.at - 1000
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(([run,previousFailure])=>{window.stage={stage:'complete',run,previousFailure}},[run,previousFailure])
  await page.getByRole('heading',{name:'Deep needs a retest'}).waitFor()
  assert.equal(await page.locator('main .primary').getAttribute('data-action'),'retest')
  assert.match(await page.locator('.reason').innerText(),/earlier Deep test failed/)
  assert.doesNotMatch(await page.locator('.reason').innerText(),/more questions/)
  await capture('review-deep-retest')
  await page.getByText('See the earlier failure').click()
  await page.getByText('Deep answer checks').waitFor()
  await page.keyboard.press('Escape')
  await action('retest').click()
  await action('levels').waitFor()
  assert.match(await action('levels').innerText(),/Deep/)
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),1)
})

for (const delta of [5000,1,0]) test('a pass no later than a same-depth miss cannot clear it · '+delta+' ms', async t => {
  const {page,action,capture,close} = await open(browser)
  t.after(close)
  const previousFailure = {...checked('cooked'),id:'before-clock-change'}
  const run = checked()
  run.at = previousFailure.at - delta
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(([run,previousFailure])=>{window.stage={stage:'complete',run,previousFailure}},[run,previousFailure])
  await page.getByRole('heading',{name:'Check the test dates'}).waitFor()
  assert.match(await page.locator('.reason').innerText(),/computer clock/)
  assert.match(await page.locator('.reason').innerText(), delta ? /later than this pass/ : /same time/)
  const stamps = await page.locator('.note time').evaluateAll(nodes=>nodes.map(t=>[t.dateTime,t.textContent]))
  assert.deepEqual(stamps,[run,previousFailure].map(({at})=>{
    const iso = new Date(at).toISOString()
    return [iso,iso.replace('T',' ').replace('Z',' UTC')]
  }))
  assert.equal(await page.locator('main .primary').getAttribute('data-action'),'retest')
  await page.getByText('See the failed test').waitFor()
  if (delta===5000) await capture('clock-change')
  else {
    await page.setViewportSize({width:320,height:640})
    assert(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth))
    const [pass,fail] = await page.locator('.note time').evaluateAll(times=>times.map(t=>t.getBoundingClientRect().left))
    assert.equal(pass,fail)
    await capture(delta ? 'clock-ms-320' : 'clock-tie-320')
  }
})

test('no endorsement follows an incomplete sample or mismatched placement', async t => {
  for (const reason of ['incomplete','placement','failed']) {
    const {page,action,capture,close} = await open(browser)
    t.after(close)
    const run = checked(reason==='failed' ? 'cooked' : 'cooking')
    run.method = 'llama-server · writing v1'
    if (reason==='placement') { run.output=128; run.layers=33; run.reportedLayers=12 }
    else run.output = 127
    if (reason!=='failed') run.verdict = {...run.verdict,grade:'ungraded',reason}
    await action('test').click()
    await action('cancel').waitFor()
    await page.evaluate(run=>{window.stage={stage:'complete',run}},run)
    await page.locator('.result').waitFor()
    assert.match(await page.locator('.reason').innerText(), reason==='placement' ? /12 layers/ : /127 of 128/)
    assert.equal(await page.locator('main .primary').getAttribute('data-action'),reason==='failed' ? 'reset' : 'retest')
    if (reason==='failed') assert.match(await page.locator('.reason').innerText(),/Follow instructions/)
    assert.equal(await page.getByRole('button',{name:'Open chat'}).count(),0)
    await capture('sample-'+reason)
  }
})

test('chat waits for the selected model to load before opening the composer', async t => {
  const data = fixture()
  const {page,action,capture,close} = await open(browser,{data})
  t.after(close)
  const launch = await holdNextReply(page,'start')
  await action('chat').press('Enter')
  await launch.wait()
  await page.evaluate(()=>{window.stage={stage:'load',job:'chat',fraction:null}})
  await launch.release()
  await page.getByRole('heading',{name:'Loading the model'}).waitFor()
  const {title,quant} = data.setup.model
  assert.equal(await page.locator('.focus .kicker').textContent(),`${title} · ${quant} · Chat`)
  assert.equal(await page.locator('progress').getAttribute('value'),null)
  assert(await action('cancel').isEnabled())
  const field = page.getByRole('textbox',{name:'Message'})
  assert.equal(await field.count(),0)
  await capture('chat-loading-fixture')
  await page.evaluate(()=>{window.stage={stage:'ready',job:'chat',output:''}})
  await field.waitFor()
  assert(await field.evaluate(el=>el===document.activeElement))
  const launches = await page.evaluate(()=>window.commands.filter(c=>c.name==='start').map(c=>c.args.offer))
  assert.equal(launches.length,1)
  assert.equal(launches[0].job,'chat')
  assert.equal(launches[0].model,data.setup.model.id)
})

test('a cut-off chat reply keeps its text and lets the user continue', async () => {
  const {page,action,capture,close} = await open(browser)
  await action('chat').click()
  const field = page.getByRole('textbox',{name:'Message'})
  await field.waitFor()
  await page.evaluate(() => {
    const invoke = window.__TAURI__.core.invoke
    window.__TAURI__.core.invoke = async (name, args) => {
      const response = await invoke(name,args)
      if (name === 'send' && args.text === 'long') window.stage = {stage:'reply',output:'Part one',replyId:args.replyId}
      return response
    }
  })
  await field.fill('long')
  await page.keyboard.press('Enter')
  await page.getByText('Part one',{exact:true}).waitFor()
  assert(await page.getByRole('button',{name:'Send message'}).isDisabled())
  assert.equal(await page.locator('#messages > :last-child').getAttribute('aria-hidden'),'true')
  await page.evaluate(() => { window.stage = {...window.stage, stage:'ready', output:'Part one ended', truncated:true} })
  await page.getByText(/reached the reply limit/).waitFor()
  await page.getByText('Part one ended',{exact:true}).waitFor()
  await capture('cut-off-chat')
  await field.fill('continue')
  await page.keyboard.press('Enter')
  await page.locator('#messages > :last-child').filter({hasText:'continue'}).waitFor()
  assert.equal(await page.getByText(/reached the reply limit/).count(),1)
  await action('cancel').click()
  await action('test').waitFor()
  await close()
})

test('opening a game releases chat without losing a draft or launching a replacement', async t => {
  const {page,action,capture,close} = await open(browser)
  t.after(close)
  await action('chat').click()
  const field = page.getByRole('textbox',{name:'Message'})
  await field.fill('How many meetings overlapped?')
  await page.keyboard.press('Enter')
  await page.getByRole('button',{name:'Send'}).waitFor()
  await page.locator('#messages > :last-child').filter({hasText:'meetings overlapped'}).waitFor()
  await field.fill('Draft stays here')
  await page.evaluate(()=>{window.stage={stage:'stopping',interruption:'game'}})
  await page.getByText(/Game detected/).waitFor()
  assert(await field.evaluate(el=>Boolean(el.closest('[inert]'))))
  assert.equal(await page.locator('#compose button').isVisible(),false)
  assert.match(await page.locator('.chat-bar').innerText(),/messages stay here/)
  await capture('game-chat-stopping')
  await page.evaluate(()=>{
    window.stage={stage:'failed',interruption:'game',error:'Gauge detected a game and stopped local chat. Try again when the game is closed.'}
  })
  const exit = page.getByRole('button',{name:'Clear & close'})
  await exit.waitFor()
  await page.keyboard.press('Enter')
  assert(await page.getByRole('textbox',{name:'Unsent draft'}).evaluate(el=>el===document.activeElement))
  assert.equal(await page.getByRole('textbox',{name:'Unsent draft'}).inputValue(),'Draft stays here')
  assert.equal(await action('chat').count(),0)
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),1)
  assert.match(await page.locator('#messages').innerText(),/meetings overlapped/)
  await capture('game-chat-stopped')
  await page.evaluate(()=>{
    const invoke=window.__TAURI__.core.invoke
    window.__TAURI__.core.invoke=async(name,args)=>{
      if(name==='home') await new Promise(resolve=>{ window.finishHome=resolve })
      return invoke(name,args)
    }
  })
  await exit.press('Enter')
  await page.waitForFunction(()=>!!window.finishHome)
  assert.equal(await page.locator('#messages,textarea').count(),0)
  await page.evaluate(()=>window.finishHome())
  await action('test').waitFor()
})

test('Stop clears the chat before a game shutdown or a stalled acknowledgement', async t=>{
  const {page,action,close}=await open(browser)
  t.after(close)
  await action('chat').click()
  const field=page.getByRole('textbox',{name:'Message'})
  await field.fill('Note to erase')
  await page.keyboard.press('Enter')
  await page.locator('#messages > :last-child').filter({hasText:'Note to erase'}).waitFor()
  await field.fill('Private draft')
  await page.evaluate(()=>{
    const invoke=window.__TAURI__.core.invoke
    window.stage={stage:'stopping',interruption:'game'}
    window.__TAURI__.core.invoke=async(name,args)=>{
      if(name!=='stop') return invoke(name,args)
      await new Promise(resolve=>{ window.releaseStop=resolve })
      window.stage={stage:'failed',interruption:'game',error:'Gauge stopped local chat.'}
    }
  })
  await page.getByText(/Game detected/).waitFor()
  await action('cancel').click()
  await page.waitForFunction(()=>!!window.releaseStop)
  assert.equal(await page.locator('#messages,textarea').count(),0)
  await page.evaluate(()=>window.releaseStop())
  await page.getByRole('heading',{name:'Game detected'}).waitFor()
  assert.equal(await page.locator('#messages,textarea').count(),0)
  assert.doesNotMatch(await page.locator('main').innerText(),/Note to erase|Private draft/)
})

const pendingReply = 'Waiting for Qwen3.5 9B…'
for (const part of ['', 'Reading…', pendingReply, '*  **At noon** the sky looks blue.\n   * The shortest wavelengths scatter more strongly on their way through the atmosphere than the longer wavelengths.\n```text\n* **raw** <img src=x>']) {
  test('an interrupted reply preserves only text the model wrote · '+(part.slice(0,12) || 'no text'), async t=>{
    const {page,action,close,capture}=await open(browser)
    t.after(close)
    await action('chat').click()
    const field=page.getByRole('textbox',{name:'Message'})
    await field.fill('What color is the sky?')
    await page.evaluate(part=>{
      const invoke=window.__TAURI__.core.invoke
      window.__TAURI__.core.invoke=async(name,args)=>{
        if(name!=='send') return invoke(name,args)
        window.stage={stage:'reply',output:part,replyId:args.replyId}
      }
    },part.split('\n```')[0])
    await page.keyboard.press('Enter')
    const line=page.locator('#messages [aria-hidden]')
    await line.filter({hasText:part.startsWith('*')?'At noon':part || pendingReply}).waitFor()
    if (part.startsWith('*')) {
      await line.locator('.bullet.nested').waitFor()
      assert.equal(await line.locator('pre').count(),0)
      assert(await page.getByRole('button',{name:'Send message'}).isDisabled())
      await capture('chat-streaming-fixture')
      await page.evaluate(text=>{window.stage.output=text},part)
      await line.locator('pre').waitFor()
    }
    await page.evaluate(()=>{window.stage={stage:'failed',error:'The local model stopped.'}})
    await page.getByRole('button',{name:'New chat'}).waitFor()
    const log=page.locator('#messages')
    assert.equal(await log.getByRole('group').count(),part?2:1)
    assert.equal(await log.getByText('Reading…',{exact:true}).count(),Number(part==='Reading…'))
    assert.equal(await log.getByText(pendingReply,{exact:true}).count(),Number(part===pendingReply))
    assert.equal(await log.getByText('The reply was interrupted.').count(),Number(!!part))
    assert(await page.locator('.chat-status').evaluate(el=>el===document.activeElement && getComputedStyle(el).outlineWidth==='2px'))
    if (part.startsWith('*')) {
      assert.equal(await log.locator('strong').innerText(),'At noon')
      assert.equal(await log.locator('pre').innerText(),'* **raw** <img src=x>')
      assert.equal(await log.locator('img').count(),0)
      const first=await log.locator('.bullet > span').first().boundingBox()
      const nested=await log.locator('.nested > span').boundingBox()
      assert.equal(nested.x-first.x,16)
      assert(nested.height>first.height)
      await capture('chat-interrupted')
    }
  })
}

test('a game stopping an active writing sample never shows a result or a download retry', async t=>{
  const {page,action,capture,close} = await open(browser)
  t.after(close)
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(()=>{
    window.stage={stage:'failed',job:'test',interruption:'game',error:'Gauge stopped the test without saving a result. Try again when the game is closed.'}
  })
  await page.getByRole('heading',{name:'Game detected'}).waitFor()
  assert.equal(await action('test').count(),0)
  await capture('game-during-test')
  await action('home').click()
  await action('test').waitFor()
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),1)
})

test('a stopped chat keeps the conversation and an unsent draft until a fresh start', async () => {
  const {page,action,capture,close} = await open(browser)
  await action('chat').click()
  const field = page.getByRole('textbox',{name:'Message'})
  await field.fill('Saved in the window')
  await page.keyboard.press('Enter')
  await page.locator('#messages > :last-child').filter({hasText:'Saved in the window'}).waitFor()
  await page.evaluate(()=>{
    const invoke = window.__TAURI__.core.invoke
    window.__TAURI__.core.invoke = async (name,args) => {
      const reply = await invoke(name,args)
      if (name === 'send') window.stage = {stage:'reply', output:'Partial reply',replyId:args.replyId}
      return reply
    }
  })
  await field.fill('Last submitted question')
  await page.keyboard.press('Enter')
  await page.getByText('Partial reply',{exact:true}).waitFor()
  await field.fill('A draft that never went to the model')
  await page.evaluate(()=>{
    window.stage = {stage:'failed',error:'The conversation is full. Start a new chat.'}
  })
  const restart = page.getByRole('button',{name:'New chat'})
  await restart.waitFor()
  const draft = page.getByRole('textbox',{name:'Unsent draft'})
  await page.keyboard.press('Enter')
  assert(await draft.evaluate(el=>el===document.activeElement))
  assert.equal(await draft.inputValue(),'A draft that never went to the model')
  assert.equal(await draft.isEditable(),false)
  assert(await draft.evaluate(el=>getComputedStyle(el).outlineWidth==='2px' && getComputedStyle(el.form).outlineStyle==='none'))
  assert.match(await page.locator('#messages').innerText(),/Saved in the window[\s\S]*Last submitted question[\s\S]*Partial reply/)
  assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes('never went')),false)
  await capture('closed-chat')
  await page.setViewportSize({width:320,height:640})
  await capture('closed-chat-small')
  assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth))
  await restart.click()
  await field.waitFor()
  assert.equal(await field.inputValue(),'')
  assert.equal(await page.locator('#messages .mine').count(),0)
  await action('cancel').click()
  await action('test').waitFor()
  await close()
})

test('chat reconnects a dropped reply without repeating the send', async () => {
  const {page,action,capture,close} = await open(browser)
  await action('chat').click()
  const field = page.getByRole('textbox',{name:'Message'})
  await field.fill('Only once')
  await page.evaluate(()=>{ window.disconnected = true })
  await page.keyboard.press('Enter')
  await page.getByText(/Reconnecting/).waitFor()
  await capture('chat-reconnect')
  await page.evaluate(()=>{ window.disconnected = false })
  await page.locator('#messages > :last-child').filter({hasText:'Only once'}).waitFor()
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='send').length),1)
  assert.equal(await page.locator('.chat-status').isVisible(),false)
  await action('cancel').click()
  await action('test').waitFor()
  await close()
})

test('a rejected send and a lost read never pair an old answer with a new question', async t => {
  const {page,action,capture,close} = await open(browser)
  t.after(close)
  await action('chat').click()
  const field = page.getByRole('textbox',{name:'Message'})
  await field.fill('First message')
  await field.press('Enter')
  const log = page.getByRole('log')
  const model = fixture().setup.model.title
  await log.getByRole('group',{name:model, exact:true}).waitFor()
  assert.equal(await log.getByRole('group',{name:'You'}).innerText(),'First message')
  await page.evaluate(() => {
    const invoke = window.__TAURI__.core.invoke
    window.__TAURI__.core.invoke = async (name,args) => {
      if (name === 'send' && args.text === 'Second message') {
        window.disconnected = true
        throw new Error('Message rejected')
      }
      return invoke(name,args)
    }
  })
  await field.fill('Second message')
  await field.press('Enter')
  await page.getByText(/Reconnecting/).waitFor()
  await page.evaluate(()=>{window.disconnected=false})
  await log.getByText(/Couldn’t confirm delivery/).waitFor()
  assert.equal(await log.getByRole('group',{name:model,exact:true}).count(),1)
  assert.equal(await log.getByText('First message',{exact:true}).count(),2)
  assert.equal(await log.getByText('Second message',{exact:true}).count(),1)
  const notice = log.getByRole('group',{name:'Gauge',exact:true})
  assert.match(await notice.innerText(),/didn’t resend/)
  assert.equal(await notice.evaluate(p => getComputedStyle(p).fontSize),'14px')
  assert.equal(await notice.evaluate(p => p.previousElementSibling?.className),'mine')
  await capture('chat-unconfirmed')
  await field.fill('Third message')
  await field.press('Enter')
  await log.locator('p:last-child').filter({hasText:'Third message'}).waitFor()
})

test('a lost acknowledgement recovers the matching reply and leaves Stop focused', async t => {
  const {page,action,close} = await open(browser)
  t.after(close)
  await action('chat').click()
  const field = page.getByRole('textbox',{name:'Message'})
  await field.waitFor()
  await page.evaluate(()=>{
    const invoke = window.__TAURI__.core.invoke
    window.__TAURI__.core.invoke = async (name,args) => {
      const result = await invoke(name,args)
      if (name === 'send') {
        window.stage = {...window.stage, stage:'reply',output:'Working'}
        throw new Error('Acknowledgement lost')
      }
      return result
    }
  })
  await field.fill('Question')
  await field.press('Enter')
  await page.getByText('Working',{exact:true}).waitFor()
  const log = page.getByRole('log')
  assert.equal(await log.getByRole('group').count(),1)
  await field.fill('Do not send this draft')
  await page.keyboard.press('Shift+Tab')
  assert(await log.evaluate(el => el === document.activeElement))
  await page.keyboard.press('Shift+Tab')
  assert(await action('cancel').evaluate(el => el === document.activeElement))
  await page.evaluate(()=>{window.stage={...window.stage,stage:'ready',output:'Actual answer'}})
  await log.getByText('Actual answer').waitFor()
  assert.equal(await log.getByRole('group').count(),2)
  assert(await action('cancel').evaluate(el => el === document.activeElement))
  await page.keyboard.press('Enter')
  await action('test').waitFor()
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='send').length),1)
})

test('a slow stop across monitor ticks releases chat and restores live sampling', async t => {
  const {page,action,capture,close} = await open(browser)
  t.after(close)
  await action('chat').click()
  await page.getByRole('textbox',{name:'Message'}).waitFor()
  await page.evaluate(()=>{
    const invoke = window.__TAURI__.core.invoke
    window.__TAURI__.core.invoke = async (name,args) => {
      if (name === 'stop') { window.stage = {stage:'stopping',job:'chat',fraction:null}; return }
      if (name === 'sample') {
        window.data.machine.at += 2000
        window.data.machine.gpus[0].temperature = 47
      }
      return invoke(name,args)
    }
  })
  await action('cancel').click()
  await page.getByRole('heading',{name:'Releasing memory'}).waitFor()
  await capture('chat-stop')
  await page.waitForTimeout(2200)
  assert.equal(await action('cancel').count(),0)
  await page.evaluate(()=>{window.disconnected=true})
  await action('end-session').waitFor()
  await page.evaluate(()=>{
    window.disconnected=false
    window.stage = {stage:'cancelled'}
    window.commands = []
  })
  await action('test').waitFor()
  await page.waitForFunction(()=>window.commands.some(c=>c.name==='sample'),null,{timeout:6000})
  await page.locator('#degrees').filter({hasText:'47 °C'}).waitFor()
  assert.equal(await page.locator('#messages,textarea,.chat-status').count(),0)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  await capture('chat-stopped-home-fixture')
})

test('Saving has no Cancel button once the worker owns the write', async () => {
  const {page,action,capture,close} = await open(browser)
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(()=>{window.stage = {stage:'saving',fraction:null}})
  await page.getByRole('heading',{name:'Saving the result'}).waitFor()
  assert.equal(await action('cancel').count(),0)
  await capture('test-saving')
  await close()
})

test('a different unproven file is a next test and history can recover a known file without starting', async t => {
  const data = fixture()
  const known = checked('cooked','deep')
  const saved = structuredClone(data.setup)
  saved.last = known
  saved.failedChecks = true
  saved.checkRunId = known.id
  data.reviewable = {[known.id]:saved.model.id}
  data.history = [known]
  data.ruledOutChat = 2
  data.setup.last = null
  data.setup.installed = false
  data.setup.modelBytes = 536870912
  data.setup.model.id = 'other'
  data.setup.model.title = 'Another model'
  data.setup.model.files[0].sha256 = 'f'.repeat(64)
  const {page,action,capture,close} = await open(browser,{data})
  t.after(close)
  assert.match(await page.locator('.decision').innerText(),/2 other setups missed a check/)
  assert.doesNotMatch(await page.locator('.kicker').first().innerText(),/recommended/i)
  await capture('next-chat-test')
  await page.getByRole('button',{name:'Review past tests'}).click()
  await page.locator('.history button').first().click()
  assert.equal(await page.locator('.sheet-head small').textContent(),known.quant)
  await capture('review-record')
  await page.evaluate(setup => { window.data.setup = setup }, saved)
  await action('review').click()
  await page.locator('main h1').filter({hasText:known.title}).waitFor()
  const commands = await page.evaluate(()=>window.commands)
  const {choices} = commands.filter(c=>c.name==='home').at(-1).args
  assert.equal(choices.selected,saved.model.id)
  assert.equal(choices.level,'deep')
  assert.equal(choices.layers,null)
  assert.equal(commands.filter(c=>c.name==='start').length,0)
  assert.equal(await action('chat').count(),1)
  assert.match(await page.locator('.evidence').innerText(),/Cooked/)
  assert.ok((await page.locator('.decision .kicker').textContent()).includes(known.quant))
  await capture('review-return')
})

test('history never substitutes different bytes for the same model name', async t => {
  const data = fixture()
  const known = data.history[0]
  data.reviewable = {[known.id]:data.setup.model.id}
  const {page,action,capture,close} = await open(browser,{data})
  t.after(close)
  await action('history').click()
  await page.locator('.history button').nth(1).click()
  assert.equal(await action('review').count(),0)
  await page.getByRole('dialog').getByText('Measured setup').waitFor()
  await capture('history-unavailable-file-fixture')
  await page.getByRole('button',{name:'All tests'}).click()
  await page.locator('.history button').first().click()
  await page.evaluate(()=>{ window.data.setup.model.files[0].sha256 = '9'.repeat(64) })
  await action('review').click()
  await page.getByRole('heading',{name:'File changed'}).waitFor()
  assert.equal(await action('test').count(),0)
  assert.equal(await action('refresh').count(),0)
  assert.equal(await page.locator('main [data-action=home]').innerText(),'Back to Home')
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
  await capture('history-file-changed-fixture')
})

test('a fitting list with only failed options leads to evidence and cannot suggest chat', async () => {
  const data = fixture()
  const failed = checked('cooked','deep')
  data.setup.last = failed
  data.setup.checkRunId = failed.id
  data.setup.failedChecks = data.noGoodChat = true
  data.history = [failed,{...failed, id:'other-quant',quant:'Q5_K_M'}]
  const {page,action,capture,close} = await open(browser,{data})
  assert.equal(await page.locator('main h1').innerText(),'Don’t bother')
  assert.match(await page.locator('.decision .note').innerText(),/Qwen3\.5 9B · Q4_K_M/)
  assert.match(await page.locator('.evidence').innerText(),/Qwen3\.5 9B · Q4_K_M/)
  assert.match(await page.locator('.reason').innerText(),/non-private questions/)
  assert.equal(await action('chat').count(),0)
  assert.equal(await page.locator('.test-cost').count(),0)
  assert.equal(await action('levels').count(),0)
  await capture('no-good-chat')
  await page.getByRole('button',{name:'See tests'}).click()
  await page.getByRole('dialog').waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('button',{name:'Set up the Deep test again'}).click()
  await action('levels').waitFor()
  assert.match(await action('levels').innerText(),/Deep/)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  await close()
})

test('a change of open apps withdraws the old speed decision until a fresh quote',async t=>{
  const data = fixture()
  data.machine.appsKnown = true
  data.machine.apps = ['Browser','Voice']
  data.setup.last = {...checked(),decode:2.9,apps:data.machine.apps,
    verdict:{grade:'cooked',reason:'verySlow',expected:3,passed:3}}
  data.noGoodChat = true
  const {page,action,capture,close} = await open(browser,{data})
  t.after(close)
  assert.equal(await page.locator('.decision h1').innerText(),'Don’t bother')
  await page.evaluate(()=>{ window.data.machine.apps.reverse() })
  await page.waitForFunction(()=>window.commands.some(c=>c.name==='sample'))
  assert.equal(await page.locator('.decision h1').innerText(),'Don’t bother')
  await page.evaluate(()=>{ window.data.machine.apps = ['Voice']; window.data.noGoodChat = false })
  const reason = page.locator('.decision .reason').filter({hasText:/Open apps changed/})
  await reason.waitFor()
  assert.equal(await page.locator('#announce').textContent(),await reason.textContent())
  assert.equal(await action('test').count(),0)
  assert.equal(await action('chat').count(),0)
  await capture('foreground-change')
  const first = await page.evaluate(()=>window.commands.filter(c=>c.name==='home').length)
  assert.equal(first,1)
  await action('refresh').click()
  await action('test').waitFor()
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

test('a different file label, a rejected placement or a malformed grade earns no badge',async () => {
  for (const attr of [{quant:'wrong'},{layers:99},{}]) {
    const data = fixture()
    const old = {...checked(),...attr}
    data.setup.last = old
    data.history = [old]
    const {page,action,close} = await open(browser,{data})
    assert.doesNotMatch(await page.locator('.evidence').innerText(),/Cooking/)
    if (Object.keys(attr).length) assert.equal(await action('chat').count(),0)
    await close()
  }
})
