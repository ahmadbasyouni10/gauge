import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { checked, fixture, holdNextReply, open } from './browser.mjs'

// The browser computes the accessible description, including text referenced
// by ID. A matching string elsewhere in the document is insufficient.
async function accessible(page, role, name) {
  const session = await page.context().newCDPSession(page)
  try {
    const {nodes} = await session.send('Accessibility.getFullAXTree')
    const node = nodes.find(n => !n.ignored && n.role.value === role && n.name?.value === name)
    assert.ok(node, `Missing ${role} “${name}”`)
    return {
      description: node.description?.value,
      ...Object.fromEntries(node.properties.map(p => [p.name,p.value.value])),
    }
  } finally { await session.detach() }
}

async function tabTo(page, selector, key = 'Tab') {
  for (let i = 0; i < 20; ++i) {
    if (await page.evaluate(s => document.activeElement.matches(s),selector)) return
    await page.keyboard.press(key)
  }
  assert.fail(`Could not reach ${selector} by ${key}`)
}

test('Tab to download identifies the exact file, cost and job. Escape returns from setup',async t=>{
  const data = fixture()
  data.history = []
  Object.assign(data.setup,{last:null,installed:false,modelBytes:data.setup.model.files[0].bytes})
  const {page,close} = await open(browser,{data})
  t.after(close)
  await page.setViewportSize({width:320,height:410})
  await tabTo(page,'[data-action=test]')
  const download = await accessible(page,'button','Download & test')
  assert.equal(download.focused,true)
  assert.match(download.description,/Qwen3.5 9B Q4_K_M Quick chat test, 3 checks.*5.3\sGiB download.*Allow 1 min after download/)
  assert.equal((await accessible(page,'heading','Qwen3.5 9B')).description,'Q4_K_M')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  assert.equal((await accessible(page,'dialog','Setup details')).modal,true)
  assert.equal((await accessible(page,'heading','Setup details')).focused,true)
  await page.keyboard.press('Escape')
  assert.equal((await accessible(page,'button','Setup details')).focused,true)
  assert.ok(await page.evaluate(()=>!window.commands.some(c=>c.name==='start')))
})

test('a later choice announces its own file and retest. Chat retains the earlier failed questions',async t=>{
  const data = fixture()
  const pass = {...checked(),id:'arithmetic',checkLevel:'math'}
  const failed = checked('cooked','deep')
  data.chatFailureId = failed.id
  data.history = [pass,failed]
  Object.assign(data.setup,{last:pass,checkRunId:pass.id,localCopyBytes:1024**3})
  const {page,action,close} = await open(browser,{data})
  t.after(close)
  await tabTo(page,'#task')
  const pending = await holdNextReply(page,'home')
  await page.keyboard.press('ArrowDown')
  await pending.wait()
  assert.ok(await action('test').isDisabled())
  assert.match(await page.locator('#announce').textContent(),/Checking JSON extraction/)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.locator('.test-cost.retest').waitFor()
  await pending.release()
  const announcement = await page.locator('#announce').textContent()
  assert.match(announcement,/Qwen3.5 9B, Q4_K_M.*Try arithmetic in chat.*Retest.*Arithmetic test.*temporary local copy.*Allow/)
  assert.doesNotMatch(announcement,/JSON extraction test/)
  const chat = await accessible(page,'button','Try arithmetic in chat')
  assert.match(chat.description,/Qwen3.5 9B Q4_K_M Arithmetic test.*passed.*Deep chat test failed.*Follow instructions.*temporary local copy/)
  assert.doesNotMatch(chat.description,/Retest|Allow|\d+ min/)
  const repeat = await accessible(page,'button','Retest · 3 checks')
  assert.match(repeat.description,/Qwen3.5 9B Q4_K_M Arithmetic test.*temporary local copy.*Allow/)
  assert.ok(await page.evaluate(()=>document.activeElement.id==='task' && !window.commands.some(c=>c.name==='start')))
})

test('during a preference check only usable controls take focus, even after a theme change',async t=>{
  const {page,action,close,capture} = await open(browser,{manualClock:true})
  t.after(close)
  await page.setViewportSize({width:320,height:330})
  await page.emulateMedia({forcedColors:'active'})
  const pending = await holdNextReply(page,'home')
  await page.locator('[data-value="speed"]').press('Enter')
  await pending.wait()
  const history = page.locator('#top [data-action="history"]')
  for (const selector of [history,action('open-apps'),action('setup'),action('levels'),page.getByRole('button',{name:'Try a model in this memory'})]) {
    assert(await selector.isDisabled(),await selector.textContent())
  }
  assert.equal(await page.getByRole('button',{name:'Try a model in this memory'}).evaluate(el=>getComputedStyle(el).cursor),'default')
  assert.equal((await accessible(page,'button','Test history')).disabled,true)
  assert.equal((await accessible(page,'button','Compare open apps')).disabled,true)
  await page.keyboard.press('Tab')
  assert.equal((await accessible(page,'button','Quality')).focused,true)
  await action('theme').press('Enter')
  assert(await history.isDisabled())
  await page.keyboard.press('Shift+Tab')
  assert.equal((await accessible(page,'button','Models')).focused,true)
  await capture('pending-preference-keyboard')
  await pending.release()
  assert.equal((await accessible(page,'button','Models')).focused,true)
  await page.keyboard.press('Tab')
  assert.equal((await accessible(page,'button','Results')).focused,true)
  await page.keyboard.press('Tab')
  assert.equal((await accessible(page,'button','Machine')).focused,true)
  await page.keyboard.press('Tab')
  assert.equal((await accessible(page,'button','Test history')).focused,true)
  await page.keyboard.press('Enter')
  await page.locator('.history').waitFor()
  await page.keyboard.press('Escape')
  await action('open-apps').press('Enter')
  await page.locator('dialog #app-check').waitFor()
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

test('Skip to content and its destination stay put when a preference reply arrives', async t=>{
  const {page,close} = await open(browser,{manualClock:true})
  t.after(close)
  await page.setViewportSize({width:640,height:360})
  for (const [target,key,destination] of [['[data-value=speed]','Enter','.skip'],['#task','ArrowDown','#workspace']]) {
    await tabTo(page,target)
    const reply = await holdNextReply(page,'home')
    await page.keyboard.press(key)
    await reply.wait()
    await tabTo(page,'.skip','Shift+Tab')
    if (destination==='#workspace') await page.keyboard.press('Enter')
    const location = () => page.evaluate(()=>[document.activeElement.id || document.activeElement.className,scrollY])
    const place = await location()
    assert(await page.locator(destination).evaluate(el=>el===document.activeElement))
    await reply.release()
    await page.locator('main:not([aria-busy]) .decision').waitFor()
    assert.deepEqual(await location(),place)
  }
})

test('a theme control reached during a delayed launch or memory check keeps focus',async t=>{
  const data = JSON.parse(readFileSync(new URL('recorded-splits.json',import.meta.url)))
  const {page,action,close} = await open(browser,{data,hold:true})
  t.after(close)
  await page.waitForFunction(()=>window.release)
  await tabTo(page,'[data-action=theme]')
  await page.evaluate(()=>{window.release();delete window.release})
  await page.locator('.decision').waitFor()
  const theme = action('theme')
  assert(await theme.evaluate(el=>el===document.activeElement))
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  await page.waitForFunction(()=>window.release)
  await tabTo(page,'[data-action=theme]','Shift+Tab')
  await page.evaluate(()=>window.release())
  await page.locator('.inspector').waitFor()
  assert(await theme.evaluate(el=>el===document.activeElement))
})

test('reserving memory announces the actual shortage with the next action',async t=>{
  const {page,action,close} = await open(browser,{manualClock:true})
  t.after(close)
  await page.setViewportSize({width:320,height:640})
  await page.evaluate(()=>{
    window.data.setup.blocked = 'memory'
    window.data.machine.ramAvailable = 1024**2
  })
  await action('reserve').press('Space')
  await action('refresh').waitFor()
  const reason = await page.locator('#offer-reason').innerText()
  const message = await page.locator('#announce').textContent()
  assert.match(reason,/1\sMiB/)
  assert(message.includes(reason))
  assert.match(message,/Check again/)
  assert.equal(await action('test').count(),0)
  assert.ok(await action('reserve').evaluate(button=>document.activeElement===button))
})

test('a missing reading withdraws the action without losing the focused preference',async t=>{
  const {page,action,close} = await open(browser,{manualClock:true})
  t.after(close)
  await page.setViewportSize({width:320,height:410})
  await tabTo(page,'[data-value=quality]')
  await page.evaluate(()=>Object.assign(window.data.machine.gpus[0],{free:null,used:null,temperature:null}))
  await page.clock.runFor(2100)
  assert.equal(await action('test').count(),0)
  assert.equal(await action('chat').count(),0)
  assert.equal((await accessible(page,'button','Quality')).focused,true)
  assert.match(await page.locator('.instrument').ariaSnapshot(),/GPU memory[\s\S]*No reading[\s\S]*Temperature\s+- definition: No reading/)
  await page.keyboard.press('Tab')
  assert.equal((await accessible(page,'button','Quiet')).focused,true)
})

test('the full focus ring returns to Home when a live change replaced the dialog trigger',async t=>{
  const data = fixture()
  const run = checked()
  data.history = [run]
  Object.assign(data.setup,{last:run,checkRunId:run.id})
  const {page,action,close} = await open(browser,{data,manualClock:true})
  t.after(close)
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setDeviceMetricsOverride',{width:640,height:360,deviceScaleFactor:2,mobile:false})
  await page.clock.runFor(700)
  await tabTo(page,'[data-action=setup]')
  await page.keyboard.press('Enter')
  await tabTo(page,'[data-action=xray]')
  await page.evaluate(()=>{window.data.machine.gpus[0].free=1})
  await page.clock.runFor(2100)
  await page.getByRole('dialog').evaluate(el=>{
    window.closedSheet = new Promise(resolve=>el.addEventListener('close',()=>resolve(),{once:true}))
  })
  await page.keyboard.press('Escape')
  await page.evaluate(()=>window.closedSheet)
  for (const name of ['setup','refresh']) {
    await page.clock.runFor(100)
    const bounds = await action(name).evaluate(el=>{
      const {top,bottom}=el.getBoundingClientRect()
      return {active:el===document.activeElement,top,bottom,height:innerHeight}
    })
    assert(bounds.active && bounds.top>=4 && bounds.bottom+4<=bounds.height,JSON.stringify(bounds))
    await page.keyboard.press('Shift+Tab')
  }
})

test('sending by button returns to the draft before the reply and respects a later move to Stop',async t=>{
  const {page,close} = await open(browser,{manualClock:true})
  t.after(close)
  await page.setViewportSize({width:320,height:410})
  await tabTo(page,'[data-action=chat]')
  await page.keyboard.press('Enter')
  await page.locator('textarea:focus').waitFor()
  const entry = await accessible(page,'textbox','Message Qwen3.5 9B on this computer')
  assert.ok(entry.focused)
  assert.equal(entry.description,'Local chat · Q4_K_M · Stop clears messages and drafts. They also clear 10 minutes after opening or the last reply, even while typing.')
  assert.equal((await accessible(page,'button','Stop & free memory')).description,entry.description)
  assert.equal(await page.locator('textarea').getAttribute('placeholder'),'Ask Qwen3.5 9B')
  assert.equal(await page.getByRole('log').innerText(),'Ask about text you paste here. Qwen3.5 9B can’t open files or browse the web.')
  const pending = await holdNextReply(page,'send')
  await page.keyboard.type('First question')
  await page.keyboard.press('Tab')
  assert.ok((await accessible(page,'button','Send message')).focused)
  await page.keyboard.press('Enter')
  await pending.wait()
  await page.keyboard.type('Next draft')
  assert.equal(await page.locator('textarea').inputValue(),'Next draft')
  await tabTo(page,'[data-action=cancel]','Shift+Tab')
  await pending.release()
  await page.getByRole('log').getByRole('group',{name:fixture().setup.model.title}).waitFor()
  assert.ok((await accessible(page,'button','Stop & free memory')).focused)
  assert.equal(await page.locator('textarea').inputValue(),'Next draft')
  assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>c.name==='send').map(c=>c.args.text)),['First question'])
})

test('the local model name is plain text throughout chat entry',async t=>{
  const data = fixture()
  const title = 'Local "<button>" & 4B'
  data.setup.model.title = title
  const {page,action,close} = await open(browser,{manualClock:true,data})
  t.after(close)
  await page.setViewportSize({width:320,height:380})
  await action('theme').press('Enter')
  await action('chat').press('Enter')
  const draft = page.getByRole('textbox',{name:`Message ${title} on this computer`,exact:true})
  await draft.waitFor()
  assert.equal(await draft.getAttribute('placeholder'),`Ask ${title}`)
  assert.equal(await page.getByRole('log').innerText(),`Ask about text you paste here. ${title} can’t open files or browse the web.`)
  assert.equal(await page.locator('.chat button').count(),2)
  assert(await draft.evaluate(el=>el===document.activeElement && el.form.getBoundingClientRect().bottom+4<=innerHeight &&
    document.documentElement.scrollWidth<=innerWidth))
})

test('the focused draft stays visible and selectable when contact is lost at high zoom',async t=>{
  const {page,close} = await open(browser,{manualClock:true})
  t.after(close)
  await page.setViewportSize({width:610,height:410})
  await tabTo(page,'[data-action=chat]')
  await page.keyboard.press('Enter')
  await page.locator('textarea:focus').waitFor()
  const draft = 'x'.repeat(4001)+' τέλος'
  await page.keyboard.insertText(draft)
  await page.evaluate(()=>{window.disconnected=true})
  await page.clock.runFor(2100)
  const message = await accessible(page,'textbox','Message Qwen3.5 9B on this computer')
  assert.ok(message.focused && message.readonly)
  assert.match(message.description,/Reconnecting.*Remove 7 characters.*Stop clears messages and drafts.*10 minutes after opening or the last reply/)
  assert.ok((await accessible(page,'button','Send message')).disabled)
  assert.ok(await page.evaluate(()=>['.chat-status','#draft-warning','textarea','#compose button'].every(selector=>{
    const box = document.querySelector(selector).getBoundingClientRect()
    return box.top>=0 && box.bottom<=innerHeight && box.left>=0 && box.right<=innerWidth
  })))
  // Intercept the trusted copy gesture before it can change the user's clipboard.
  await page.evaluate(()=>document.addEventListener('copy',event=>{
    const field = event.target
    if (event.isTrusted && !event.defaultPrevented) window.selectedText = field.value.slice(field.selectionStart,field.selectionEnd)
    event.preventDefault()
  },{once:true}))
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Control+c')
  assert.equal(await page.evaluate(()=>window.selectedText),draft)
  await page.keyboard.press('Enter')
  await tabTo(page,'[data-action=cancel]','Shift+Tab')
  await page.keyboard.press('Enter')
  assert.equal(await page.locator('#compose,#messages').count(),0)
  assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>['send','stop'].includes(c.name)).map(c=>c.name)),['stop'])
  await page.evaluate(()=>{window.disconnected=false})
  await page.clock.runFor(2100)
  assert.equal(await page.locator('.decision').count(),1)
})
