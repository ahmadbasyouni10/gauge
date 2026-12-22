import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { holdNextReply, open } from './browser.mjs'

async function chat(t) {
  const {page,action,capture,close} = await open(browser,{manualClock:true})
  t.after(close)
  await action('chat').press('Enter')
  const draft = page.getByRole('textbox',{name:'Message'})
  await draft.waitFor()
  const log = page.getByRole('log')
  const select = page.getByRole('button',{name:'Select latest reply',exact:true})
  const selected = () => page.evaluate(()=>getSelection().toString())
  await page.evaluate(()=>{
    // Observe and cancel the real gesture before it reaches the clipboard.
    window.copies = []
    document.addEventListener('copy',event=>{
      if (event.isTrusted && !event.defaultPrevented) window.copies.push(getSelection().toString())
      event.preventDefault()
    })
    Object.defineProperty(navigator,'clipboard',{get(){throw new Error('Unexpected clipboard access')}})
  })
  async function send(question,output,extra={}) {
    const ack = await holdNextReply(page,'send')
    await draft.fill(question)
    await draft.press('Enter')
    await ack.wait()
    await page.evaluate(state=>Object.assign(window.stage,state),{output,...extra})
    await ack.release()
  }
  return {page,action,capture,log,draft,select,selected,send}
}

test('one keyboard action selects only the latest rendered reply and leaves copying to the reader',async t=>{
  const {page,action,capture,log,draft,select,selected,send} = await chat(t)
  assert.equal(await select.count(),0)
  await send('Pack for the ride.','**List**\n\n* Water\n* Bike bell')
  await page.keyboard.press('Shift+Tab')
  assert(await select.evaluate(b=>b===document.activeElement && b.offsetHeight>=24 &&
    getComputedStyle(b).fontSize==='13px' && getComputedStyle(b).outlineWidth==='2px'))
  await page.keyboard.press('Space')
  assert.equal(await selected(),'List\n\n• Water\n• Bike bell')
  await capture('reply-selection-list')
  await page.keyboard.press('Tab')
  assert(await draft.evaluate(el=>el===document.activeElement))
  await page.setViewportSize({width:320,height:380})
  const lines = Array.from({length:80},(_,i)=>'Line '+i).join('\n')
  const code = 'function print() {\n  return "<img src=x>"\n}'
  const expected = lines+'\n\n'+code
  await send('Show the full example.',lines+'\n\n```js\n'+code+'\n```',{truncated:true})
  assert.equal(await log.getByText(/reached the reply limit/).count(),1)
  assert.equal(await log.locator('button,img,a').count(),0)
  assert.equal(await select.count(),1)
  assert(await draft.evaluate(el=>el===document.activeElement && el.form.getBoundingClientRect().bottom+4<=innerHeight))
  // Read partway back up, then select without scrolling to the first or last line.
  const before = await log.evaluate(el=>{
    el.scrollTop = 500
    return [el.scrollTop,scrollY]
  })
  assert.equal(before[0],500)
  await page.keyboard.press('Shift+Tab')
  assert(await select.evaluate(b=>b===document.activeElement && b.getBoundingClientRect().bottom<=innerHeight))
  await page.keyboard.press('Enter')
  assert.equal(await selected(),expected)
  assert.deepEqual(await log.evaluate(el=>[el.scrollTop,scrollY]),before)
  assert.deepEqual(await page.evaluate(()=>window.copies),[])
  await page.keyboard.press('Control+c')
  assert.deepEqual(await page.evaluate(()=>window.copies),[expected])
  await capture('reply-selection-narrow')
  await page.keyboard.press('Shift+Tab')
  assert(await log.evaluate(el=>el===document.activeElement))
  await page.evaluate(()=>getSelection().removeAllRanges())
  await page.keyboard.press('Control+a')
  assert.equal(await selected(),expected)
  await page.keyboard.press('Shift+Tab')
  assert(await action('cancel').evaluate(el=>el===document.activeElement))
  const stop = await holdNextReply(page,'stop')
  await page.keyboard.press('Enter')
  await stop.wait()
  assert.equal(await log.count(),0)
  assert.equal(await select.count(),0)
  assert.equal(await selected(),'')
  await stop.release()
})

test('pending, empty and unconfirmed replies cannot select an earlier answer',async t=>{
  const {page,log,select,selected,send} = await chat(t)
  await send('First','Earlier answer')
  await select.press('Enter')
  assert.equal(await selected(),'Earlier answer')
  await send('Second','')
  assert.equal(await log.getByText('The model returned no text.',{exact:true}).count(),1)
  assert.equal(await select.count(),0)
  await send('Third','Old answer',{replyId:-1})
  assert.equal(await log.locator('.delivery').count(),1)
  assert.equal(await select.count(),0)
  await send('Fourth','```py\nif ok:\n  print(1)',{stage:'reply'})
  assert.equal(await log.locator('[aria-hidden] pre').count(),1)
  assert.equal(await select.count(),0)
  await log.press('Control+a')
  assert.equal(await selected(),'')
  await page.evaluate(()=>{window.stage={stage:'failed',error:'The model stopped.'}})
  await page.clock.runFor(100)
  assert.equal(await log.getByText('The reply was interrupted.',{exact:true}).count(),1)
  assert(await page.locator('#chat-status').evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Shift+Tab')
  assert(await select.evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Enter')
  assert.equal(await selected(),'if ok:\n  print(1)')
  await page.getByRole('button',{name:'Clear & close'}).press('Enter')
  assert.equal(await log.count(),0)
  assert.equal(await select.count(),0)
  assert.equal(await selected(),'')
})

test('an interruption leaves a reader above the partial answer in place without a draft',async t=>{
  const {page,log,select,send} = await chat(t)
  await send('First','Earlier answer.\n'.repeat(120))
  await send('Second','Part of another answer',{stage:'reply'})
  await log.focus()
  await log.evaluate(el=>el.scrollTop=150)
  await page.evaluate(()=>{window.stage={stage:'failed',error:'The model stopped.'}})
  await page.clock.runFor(100)
  await page.getByText('The reply was interrupted.',{exact:true}).waitFor()
  assert(await log.evaluate(el=>el===document.activeElement && el.scrollTop===150))
  await page.keyboard.press('Tab')
  assert(await select.evaluate(el=>el===document.activeElement))
})

test('a streamed answer enters the live log once and expiry removes the selection',async t=>{
  const {page,log,select,selected,send} = await chat(t)
  for (let i=0;i<12;i++) await send('Question '+i,'Answer '+i)
  assert.equal(await select.count(),1)
  assert.equal(await log.locator('button,[tabindex]').count(),0)
  await log.evaluate(log=>{
    window.additions=[]
    new MutationObserver(records=>{
      for (const {addedNodes} of records) for (const node of addedNodes) {
        if (!node.matches('.mine,[aria-hidden]')) window.additions.push(node.textContent)
      }
    }).observe(log,{childList:true})
  })
  await send('Last question','One',{stage:'reply'})
  await page.evaluate(()=>{window.stage.output='One two'})
  await page.clock.runFor(70)
  await page.evaluate(()=>{Object.assign(window.stage,{stage:'ready',output:'One two three'})})
  await page.clock.runFor(70)
  await select.press('Enter')
  assert.equal(await selected(),'One two three')
  assert.deepEqual(await page.evaluate(()=>window.additions),['One two three'])
  await page.evaluate(()=>{window.stage={stage:'idle'}})
  await page.clock.runFor(2100)
  assert.equal(await log.count(),0)
  assert.equal(await select.count(),0)
  assert.equal(await selected(),'')
})
