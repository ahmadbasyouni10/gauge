import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { open } from './browser.mjs'

const first = 'fixture-worker-A'
const second = 'fixture-worker-B'

// Hold the request on its way to the worker, before it changes native state.
// A reply ID identifies one message, and can start over in each new chat.
async function delayDispatch(t, command) {
  const recovery = command==='stop'
  const initial = recovery ? {stage:'ready',job:'chat',output:'',sessionId:first} : undefined
  const {page,action,close} = await open(browser,{initial,manualClock:recovery})
  t.after(close)
  await page.evaluate(({command,ids})=>{
    const api=window.__TAURI__.core,invoke=api.invoke
    window.dispatched=[]
    api.invoke=async(name,args)=>{
      if (name==='start' && args.offer.job==='chat') {
        await invoke(name,args)
        Object.assign(window.stage,{job:'chat',sessionId:ids.shift()})
        return
      }
      if (name!=='send' && name!=='stop') return invoke(name,args)
      if (name===command && !window.deliver) await new Promise(done=>{window.deliver=done})
      const state=window.stage
      const entry={command:name,sessionId:args?.sessionId,active:state.sessionId}
      window.dispatched.push(entry)
      if (entry.sessionId!=null && entry.sessionId!==state.sessionId) throw new Error('This chat ended.')
      if (name==='send' && (state.stage!=='ready' || args.replyId<=(state.replyId??0))) {
        throw new Error('Not ready or already handled.')
      }
      await invoke(name,args)
      entry.accepted=true
      if (name==='send') Object.assign(window.stage,{stage:'reply',job:'chat',sessionId:state.sessionId,output:'Writing'})
    }
  },{command,ids:recovery ? [second] : [first,second]})
  const field=page.getByRole('textbox',{name:'Message'})
  const start=async()=>{
    await action('chat').press('Enter')
    await field.waitFor()
  }
  const deliver=async()=>{
    await page.evaluate(()=>window.deliver())
    await page.waitForFunction(name=>window.dispatched.some(row=>row.command===name),command)
    return page.evaluate(name=>window.dispatched.find(row=>row.command===name),command)
  }
  return {page,action,field,start,deliver}
}

test('a delayed send from a stopped chat cannot enter the next conversation', async t=>{
  const {page,action,field,start,deliver}=await delayDispatch(t,'send')
  await start()
  await field.fill('First conversation only')
  await field.press('Enter')
  await page.waitForFunction(()=>!!window.deliver)
  await action('cancel').press('Enter')
  await page.locator('.decision').waitFor()
  await start()
  await field.fill('New conversation')
  const stale=await deliver()
  assert.deepEqual(stale,{command:'send',sessionId:first,active:second})
  assert.equal(await field.inputValue(),'New conversation')
  assert.doesNotMatch(await page.locator('#messages').innerText(),/First conversation/)
  await field.press('Enter')
  await page.getByRole('group',{name:'You'}).filter({hasText:'New conversation'}).waitFor()
  await page.getByText('Writing',{exact:true}).waitFor()
  await page.evaluate(()=>{Object.assign(window.stage,{stage:'ready',output:'New answer'})})
  await page.getByText('New answer',{exact:true}).waitFor()
  assert.deepEqual(await page.evaluate(()=>window.dispatched.filter(row=>row.command==='send' && row.accepted)),
    [{command:'send',sessionId:second,active:second,accepted:true}])
  assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>c.name==='send').map(c=>c.args.text)),['New conversation'])
})

test('a delayed recovery Stop cannot cancel a new chat after the first went idle',async t=>{
  const {page,action,start,deliver}=await delayDispatch(t,'stop')
  await action('end-session').press('Enter')
  await page.waitForFunction(()=>!!window.deliver)
  await page.evaluate(()=>{window.stage={stage:'idle'}})
  await page.clock.runFor(2100)
  // The recovery monitor can observe the old idle deadline before Stop arrives.
  if (await action('chat').isVisible()) {
    await start()
    const stale=await deliver()
    assert.deepEqual(stale,{command:'stop',sessionId:first,active:second})
  } else {
    // Waiting for the outstanding Stop before offering another chat also works.
    await deliver()
    await page.clock.runFor(2100)
    await start()
  }
  assert.deepEqual(await page.evaluate(()=>[window.stage.stage,window.stage.sessionId]),['ready',second])
})
