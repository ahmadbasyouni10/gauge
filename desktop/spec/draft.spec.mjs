import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { open } from './browser.mjs'

async function chat(t) {
  const app = await open(browser)
  t.after(app.close)
  await app.action('chat').click()
  const field = app.page.getByRole('textbox',{name:'Message'})
  await field.waitFor()
  assert(await field.evaluate(el=>el===document.activeElement))
  const send = app.page.getByRole('button',{name:'Send message'})
  const sent = ()=>app.page.evaluate(()=>window.commands.filter(c=>c.name==='send').map(c=>c.args.text))
  return {...app,field,send,sent,warning:app.page.locator('#draft-warning')}
}

const question = 'Which shifts still need a second person?'
const roster = Array.from({length:100},(_,i)=>'Shift '+(i+1)+'   '+(i%2 ? 'Morning' : 'Evening')+'   River Street   '+(i%3 ? 'Ana, Ben' : 'Just Sam')).join('\n')
const long = question+'\n'+roster+'\nPlease list only the shift numbers. Keep the weekend shifts separate.'

test('pasting over the limit preserves the end and explains how much to remove',async t=>{
  const {page,action,capture,field,send,sent,warning}=await chat(t)
  assert.ok(await send.isDisabled())
  await page.keyboard.insertText(question)
  assert(await send.isEnabled())
  await capture('draft-normal-fixture')
  await page.evaluate(()=>{
    window.announcements=[]
    const live=document.querySelector('#announce')
    new MutationObserver(()=>window.announcements.push(live.textContent)).observe(live,{childList:true})
  })
  await page.keyboard.insertText(long.slice(question.length))
  assert.equal((await field.inputValue()).length,long.length)
  assert.equal(await field.inputValue(),long)
  assert(await send.isDisabled())
  assert(await action('cancel').isEnabled())
  assert.equal(await field.getAttribute('aria-invalid'),'true')
  assert.equal(await field.getAttribute('aria-describedby'),'draft-warning chat-retention')
  assert(await field.evaluate(el=>el===document.activeElement && getComputedStyle(el.form).outlineWidth==='2px'))
  assert(await warning.evaluate(el=>getComputedStyle(el).fontSize==='13px' && !el.closest('[role=status],[role=alert],[aria-live]')))
  assert.match(await warning.innerText(),new RegExp('Remove '+(long.length-4000)+' characters.*4,000'))
  await capture('draft-long-fixture')
  await page.setViewportSize({width:320,height:640})
  await field.press('Control+Home')
  assert.equal(await field.evaluate(el=>el.selectionStart),0)
  await field.press('Control+End')
  assert.equal(await field.evaluate(el=>el.selectionStart),long.length)
  // Edge leaves a two-pixel inset when it scrolls the last caret into view.
  assert(await field.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight<=2))
  assert(await page.locator('#messages').evaluate(log=>log.scrollHeight<=log.clientHeight))
  assert(await field.evaluate(el=>{
    const box=el.getBoundingClientRect()
    const send=el.form.querySelector('button').getBoundingClientRect()
    const note=document.querySelector('#draft-warning').getBoundingClientRect()
    return document.documentElement.scrollWidth<=innerWidth && box.width>0 && box.right<=send.left &&
      send.width===36 && send.height===36 && note.bottom<=box.top && send.bottom<=innerHeight
  }))
  await capture('draft-narrow-fixture')
  await field.press('Enter')
  await field.evaluate(el=>el.form.requestSubmit())
  assert.deepEqual(await sent(),[])
  assert.equal(await field.inputValue(),long)
  await field.press('Control+a')
  assert.deepEqual(await field.evaluate(el=>[el.selectionStart,el.selectionEnd]),[0,long.length])
  await page.keyboard.insertText('a'.repeat(4000)+'xyz')
  await field.press('Backspace')
  await field.press('Backspace')
  assert.match(await warning.innerText(),/Remove 1 character to/)
  assert.deepEqual(await page.evaluate(()=>window.announcements),['Message too long. The limit is 4,000 characters.'])
  await field.press('Backspace')
  assert(await warning.isHidden())
  assert.equal(await field.getAttribute('aria-invalid'),null)
  assert.equal(await field.getAttribute('aria-describedby'),'chat-retention')
  assert(await send.isEnabled())
  await field.press('Enter')
  assert.deepEqual(await sent(),['a'.repeat(4000)])
})

test('an offline draft stays selectable until contact returns or Stop clears it',async t=>{
  const {page,action,capture,field,send,sent}=await chat(t)
  await field.fill(long)
  await page.evaluate(()=>{window.disconnected=true})
  await page.getByText(/Reconnecting/).waitFor()
  await field.click()
  await field.press('Control+a')
  assert.deepEqual(await field.evaluate(el=>[el.selectionStart,el.selectionEnd]),[0,long.length])
  assert.ok(await field.evaluate(el=>el.readOnly && !el.closest('[inert]')))
  assert.ok(await action('cancel').isEnabled())
  assert.ok(await send.isDisabled())
  await page.setViewportSize({width:320,height:640})
  await capture('draft-offline-fixture')
  await page.evaluate(()=>{window.disconnected=false})
  await page.getByText(/Reconnecting/).waitFor({state:'hidden'})
  assert.ok(await field.isEditable())
  assert.equal(await field.inputValue(),long)
  assert.ok(await send.isDisabled())
  await field.fill(question)
  await page.evaluate(()=>{window.disconnected=true})
  await page.getByText(/Reconnecting/).waitFor()
  await field.press('Enter')
  await field.evaluate(el=>el.form.requestSubmit())
  assert.equal(await field.inputValue(),question)
  assert.ok(await send.isDisabled())
  assert.deepEqual(await sent(),[])
  await page.evaluate(()=>{window.disconnected=false})
  await page.getByText(/Reconnecting/).waitFor({state:'hidden'})
  assert.ok(await send.isEnabled())
  await action('cancel').click()
  assert.equal(await field.count(),0)
})

test('the limit counts Unicode scalars after trimming the same whitespace as Rust',async t=>{
  const {page,field,send,sent,warning}=await chat(t)
  await page.keyboard.insertText(' \u0085\t')
  await field.press('Enter')
  assert.deepEqual(await sent(),[])
  // A surrogate pair counts once, while an e with a combining mark counts twice.
  const exact='😀'.repeat(3998)+'e\u0301'
  await page.keyboard.insertText(exact+'\ufeff\u0085')
  assert.match(await warning.innerText(),/Remove 1 character to/)
  await field.press('Enter')
  assert.deepEqual(await sent(),[])
  await field.press('Control+a')
  await page.keyboard.insertText('\u0085 '+exact+'\u2003\u0085')
  assert(await warning.isHidden())
  await send.click()
  assert.deepEqual(await sent(),[exact])
})

test('composition and Shift+Enter keep editing, and submit checks the actual value',async t=>{
  const {field,send,sent,warning}=await chat(t)
  await field.fill('first')
  await field.dispatchEvent('keydown',{key:'Enter',isComposing:true})
  await field.dispatchEvent('keydown',{key:'Enter',keyCode:229})
  await field.dispatchEvent('compositionstart')
  await field.press('Enter')
  await field.evaluate(el=>el.form.requestSubmit())
  assert(await send.isDisabled())
  assert.deepEqual(await sent(),[])
  await field.dispatchEvent('compositionend')
  assert(await send.isEnabled())
  await field.evaluate(el=>{
    el.value='x'.repeat(4001)
    el.form.requestSubmit()
  })
  assert.match(await warning.innerText(),/Remove 1 character to/)
  await field.evaluate(el=>{
    el.value='broken\ud83d'
    el.form.requestSubmit()
  })
  assert.match(await warning.innerText(),/incomplete character/)
  assert.deepEqual(await sent(),[])
  await field.fill('first')
  await field.press('Shift+Enter')
  await field.press('x')
  await field.press('Enter')
  assert.deepEqual(await sent(),['first\nx'])
})

async function delaySend({page,field}) {
  await page.evaluate(()=>{
    const api=window.__TAURI__.core, invoke=api.invoke
    api.invoke=async(name,args)=>{
      const result=await invoke(name,args)
      if (name==='send') {
        api.invoke=invoke
        window.stage={...window.stage,stage:'reply',output:'Checking the list'}
        await new Promise(resolve=>{window.accept=resolve})
      }
      return result
    }
  })
  await field.fill('Can you read this list?')
  await field.press('Enter')
  await page.waitForFunction(()=>!!window.accept)
}

test('the next draft stays editable while Send waits for both delivery and a valid length',async t=>{
  const app=await chat(t)
  const {page,field,send,sent,warning}=app
  await delaySend(app)
  await field.fill(long)
  await field.fill(question)
  await field.press('Enter')
  assert(await send.isDisabled())
  assert.equal(await field.inputValue(),question)
  await page.evaluate(()=>{window.disconnected=true;window.accept()})
  await page.getByText(/Reconnecting/).waitFor()
  await page.evaluate(()=>{window.disconnected=false})
  await page.getByText('Checking the list').waitFor()
  assert(await page.locator('.chat-status').isHidden())
  assert.equal(await field.inputValue(),question)
  await field.press('Enter')
  assert(await send.isDisabled())
  await field.fill(long)
  await page.evaluate(()=>{window.stage={...window.stage,stage:'ready',output:'Yes.'}})
  await page.getByText('Yes.',{exact:true}).waitFor()
  assert(await warning.isVisible())
  assert(await send.isDisabled())
  await field.press('Enter')
  assert.equal(await field.inputValue(),long)
  assert.deepEqual(await sent(),['Can you read this list?'])
  await field.fill(question)
  assert(await send.isEnabled())
  await send.click()
  assert.deepEqual(await sent(),['Can you read this list?',question])
})

test('a game can still stop a hidden chat with a long draft, which stays available to copy',async t=>{
  const {page,field,action,warning,sent,capture}=await chat(t)
  await page.keyboard.insertText(long)
  await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{value:true})
    window.stage={stage:'stopping',interruption:'game'}
  })
  await page.getByText(/Game detected/).waitFor()
  assert(await action('cancel').isEnabled())
  await page.evaluate(()=>{
    window.stage={stage:'failed',interruption:'game',error:'Gauge detected a game and stopped local chat. Try again when the game is closed.'}
  })
  const draft=page.getByRole('textbox',{name:'Unsent draft'})
  await draft.waitFor()
  assert.equal(await field.count(),0)
  assert(await warning.isHidden())
  assert.equal(await action('chat').count(),0)
  assert(await page.locator('#messages .waiting').isHidden())
  assert(await draft.evaluate(el=>el.readOnly && el===document.activeElement && !el.hasAttribute('aria-invalid')))
  assert.equal(await draft.inputValue(),long)
  await capture('draft-preserved-fixture')
  await draft.press('Control+a')
  assert.equal(await draft.evaluate(el=>el.selectionEnd-el.selectionStart),long.length)
  await draft.press('Enter')
  assert.equal(await draft.inputValue(),long)
  assert.deepEqual(await sent(),[])
})

for (const [width,height,game] of [[610,410,true],[320,380,false]]) {
  test('an interrupted draft stays in view at '+width+' px',async t=>{
    const {page,action,close}=await open(browser,{manualClock:true})
    t.after(close)
    await page.setViewportSize({width,height})
    await action('chat').press('Enter')
    await page.locator('textarea:focus').waitFor()
    await page.keyboard.insertText('What can I cook in 20 minutes?')
    await page.keyboard.press('Enter')
    await page.getByRole('button',{name:'Select the reply'}).waitFor()
    const text='What can I make ahead tonight?'
    await page.keyboard.insertText(text)
    const error=game ? 'Gauge detected a game and stopped local chat. Try again when the game is closed.' : 'The local model stopped.'
    await page.evaluate(state=>{window.stage=state},{stage:'failed',error,interruption:game?'game':null})
    await page.clock.runFor(2100)
    const draft=page.getByRole('textbox',{name:'Unsent draft'})
    await draft.waitFor()
    assert.ok(await draft.evaluate(el=>{
      const box=el.form.getBoundingClientRect()
      return el===document.activeElement && el.readOnly && box.top>=4 && box.bottom+4<=innerHeight
    }), 'The focused draft and its focus ring must fit in the window')
    assert.equal(await draft.getAttribute('aria-describedby'),'chat-status chat-retention')
    await page.keyboard.press('Control+a')
    assert.equal(await draft.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),text)
    await page.keyboard.press('Enter')
    assert.equal(await draft.inputValue(),text)
    assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),1)
  })
}

test('an interrupted chat leaves a reader at their place in the conversation',async t=>{
  const {page,action,close}=await open(browser,{manualClock:true})
  t.after(close)
  await page.setViewportSize({width:610,height:410})
  await action('chat').press('Enter')
  await page.locator('textarea:focus').waitFor()
  await page.keyboard.insertText(roster.slice(0,1500))
  await page.keyboard.press('Enter')
  await page.getByRole('button',{name:'Select the reply'}).waitFor()
  await page.keyboard.insertText(question)
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  const log=page.getByRole('log')
  await log.evaluate(el=>{el.scrollTop=120})
  assert.ok(await log.evaluate(el=>el===document.activeElement && el.scrollTop===120))
  const top=await page.evaluate(()=>scrollY)
  await page.evaluate(()=>{window.stage={stage:'failed',error:'The local model stopped.'}})
  await page.clock.runFor(2100)
  await page.getByRole('textbox',{name:'Unsent draft'}).waitFor()
  assert.ok(await log.evaluate(el=>el===document.activeElement && el.scrollTop===120))
  assert.equal(await page.evaluate(()=>scrollY),top)
})

test('only the worker can warn of expiry and a new reply removes the warning',async t=>{
  const {page,capture,field,send,sent}=await chat(t)
  const status = page.locator('.chat-status')
  assert.match(await page.locator('.chat-bar').innerText(),/10 minutes without typing or a reply/)
  assert.ok(await status.isHidden())
  await field.fill(long)
  await page.setViewportSize({width:320,height:640})
  await page.evaluate(()=>{window.stage.idleWarning=true})
  await status.filter({hasText:/within a minute/}).waitFor()
  assert.equal(await field.getAttribute('aria-describedby'),'chat-status draft-warning chat-retention')
  assert.doesNotMatch(await status.innerText(),/send a message/i)
  assert.ok(await send.isDisabled())
  assert.equal(await field.inputValue(),long)
  assert.ok(await field.isEditable())
  assert.ok(await field.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().bottom<=innerHeight))
  await capture('draft-expiry-fixture')
  await field.fill(question)
  assert.ok(await send.isEnabled())
  await field.press('Enter')
  await status.waitFor({state:'hidden'})
  assert.equal(await field.getAttribute('aria-describedby'),'chat-retention')
  assert.deepEqual(await sent(),[question])
})

test('an idle deadline clears even a draft that cannot be sent',async t=>{
  const {page,field,sent}=await chat(t)
  await field.fill(long)
  await page.evaluate(()=>{window.stage={stage:'idle'}})
  await page.locator('.decision').waitFor()
  assert.equal(await page.locator('#messages,#compose').count(),0)
  assert.deepEqual(await sent(),[])
})

for (const exit of ['failure','stop']) {
  test('a late send acknowledgement cannot reopen chat after '+exit,async t=>{
    const app=await chat(t)
    const {page,field,action,sent}=app
    await delaySend(app)
    await field.fill(long)
    if (exit==='failure') {
      await page.evaluate(()=>{window.stage={stage:'failed',error:'The local model stopped.'}})
      await page.getByRole('button',{name:'New chat'}).waitFor()
    } else {
      await action('cancel').click()
      await page.locator('.decision').waitFor()
    }
    await page.evaluate(()=>{window.stage={stage:'ready',output:'Late answer'};window.accept()})
    assert.deepEqual(await sent(),['Can you read this list?'])
    assert.equal(await page.locator('#compose button[type=submit],#messages .delivery').count(),0)
    if (exit==='failure') {
      assert.equal(await page.getByRole('textbox',{name:'Unsent draft'}).inputValue(),long)
    } else assert.equal(await page.locator('#messages,#compose').count(),0)
  })
}

test('writing tells the worker to keep the chat, without a message for every key',async t=>{
  const {page,action,close}=await open(browser,{manualClock:true})
  t.after(close)
  await action('chat').click()
  const field = page.getByRole('textbox',{name:'Message'})
  await field.waitFor()
  const told = ()=>page.evaluate(()=>window.commands.filter(c=>c.name==='typing').length)
  await field.pressSequentially('hold on')
  assert.equal(await told(),1)
  await page.clock.runFor(21_000)
  await field.pressSequentially('!')
  assert.equal(await told(),2)
})
