import {test} from 'node:test'
import assert from 'node:assert/strict'
import {open} from './browser.mjs'
import {indexFixture} from './catalog-fixture.mjs'
import {browser} from './suite.mjs'

const now = Date.parse('2026-12-16T06:00:00Z')
const day = 86_400_000

async function setup(t,{daily=false,hold=false,refuse=false,checkedAt=null}={}) {
  const index = indexFixture()
  index.cache.checkedAt = checkedAt
  const ui = await open(browser,{index})
  t.after(ui.close)
  const {page,action} = ui
  await page.clock.setFixedTime(new Date(now))
  await page.evaluate(({daily,hold,refuse})=>{
    if (daily) localStorage.setItem('indexDaily','yes')
    if (refuse) Storage.prototype.setItem=()=>{ throw Error('Full') }
    const bridge = window.__TAURI__.core
    const run = bridge.invoke
    let seq = 0
    window.activeRefresh = null
    bridge.invoke = async(name,args)=>{
      if (name==='reserve_refresh') {
        if (window.activeRefresh) throw 'The index is already updating.'
        window.commands.push({name,args})
        if (hold) await new Promise(resolve=>{window.grant=resolve})
        return String(++seq)
      }
      if (name==='cancel_refresh') {
        window.commands.push({name,args})
        return
      }
      if (name==='discover') {
        window.commands.push({name,args})
        return null
      }
      if (name==='browse' && args.refreshId) {
        window.commands.push({name,args})
        window.activeRefresh = args.refreshId
        return new Promise((resolve,reject)=>{
          window.finish = (error,change=false)=>{
            window.activeRefresh = null
            if (error) return reject(error)
            const next = structuredClone(window.index)
            if (change) next.rows.reverse()
            next.cache = {checkedAt:Date.now(),revision:'c'.repeat(40),activityCurrent:true}
            next.trends = {captures:1,through:'2026-12-15',since:null,likes:{},stars:{}}
            window.index = next
            resolve({...next,choices:args.choices})
          }
        })
      }
      return run(name,args)
    }
  },{daily,hold,refuse})
  const button = key=>page.locator(`[data-index="${key}"]`)
  const calls = name=>page.evaluate(name=>window.commands.filter(c=>c.name===name).map(c=>c.args),name)
  const enter = async()=>{
    await action('explore').press('Enter')
    await button('about').waitFor()
  }
  const leave = async()=>{
    await action('home').press('Enter')
    await page.locator('.decision').waitFor()
  }
  const dialog = page.getByRole('dialog')
  const close = async()=>{
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
  }
  const check = dialog.getByRole('checkbox',{name:/Check GitHub daily/})
  const active = () => page.waitForFunction(()=>!!window.activeRefresh)
  const finish = (error=null,change=false)=>page.evaluate(([error,change])=>window.finish(error,change),[error,change])
  return {...ui,button,calls,enter,leave,close,dialog,check,active,finish}
}

test('index consent starts after the next local list and a background reply never moves a row under the pointer',async t=>{
  const {page,enter,leave,button,check,calls,close,active,finish,capture,dialog} = await setup(t)
  await enter()
  await button('about').press('Enter')
  assert(!(await check.isChecked()))
  await check.press('Space')
  assert(await check.isChecked())
  assert.deepEqual(await calls('reserve_refresh'),[])
  await close()
  await leave()
  await enter()
  await active()
  const search = page.getByRole('searchbox')
  await search.fill('Qwen')
  const results = page.locator('[data-index="model"]')
  const ids = ()=>results.evaluateAll(rows=>rows.map(row=>row.dataset.id))
  const first = await ids()
  assert(first.length>2)
  await capture('daily-check-progress')
  await finish(null,true)
  await button('about').getByText('Index checked').waitFor()
  assert.deepEqual(await ids(),first)
  assert(await search.evaluate(el=>el===document.activeElement))
  await capture('daily-check-ready')
  await button('about').press('Enter')
  assert.match(await dialog.innerText(),/Index and activity checked.*16 Dec 2026.*GMT-5/s)
  assert(await check.isChecked())
  await capture('daily-check-received')
  await close()
  assert.deepEqual(await ids(),[first[0],...first.slice(1).reverse()])
  assert.equal(await search.inputValue(),'Qwen')
  assert.deepEqual((await calls('browse')).map(a=>a.refreshId),[null,null,'1'])
  assert.deepEqual(await calls('discover'),[])
  assert.deepEqual(await calls('start'),[])
  await leave()
  await enter()
  assert.equal((await calls('reserve_refresh')).length,1)
  await button('about').press('Enter')
  await check.uncheck()
  await close()
  await leave()
  await page.clock.setFixedTime(new Date(now+2*day))
  await enter()
  assert.equal((await calls('reserve_refresh')).length,1)
})

test('a successful manual or CLI index check suppresses the next daily request for 24 hours',async t=>{
  const {page,enter,leave,active,finish,calls,button} = await setup(t,{daily:true,checkedAt:now-day+1})
  await enter()
  assert.deepEqual(await calls('reserve_refresh'),[])
  await leave()
  await page.clock.setFixedTime(new Date(now+1))
  await enter()
  await active()
  await finish('Could not reach GitHub.')
  assert.match(await button('about').innerText(),/Check interrupted/)
  await button('about').press('Enter')
  assert.match(await page.getByRole('dialog').innerText(),/Could not reach GitHub.*still browse/s)
  await page.keyboard.press('Escape')
  await leave()
  await enter()
  assert.equal((await calls('reserve_refresh')).length,1)
  await button('about').press('Enter')
  await button('update').press('Enter')
  await active()
  await finish()
  assert.deepEqual((await calls('browse')).filter(c=>c.refreshId).map(c=>c.refreshId),['1','2'])
})

test('turning daily checks off before GitHub is contacted releases the reservation and leaves no request',async t=>{
  const {page,enter,button,calls,check,dialog,capture} = await setup(t,{daily:true,hold:true})
  await enter()
  await page.waitForFunction(()=>!!window.grant)
  await button('about').press('Enter')
  await page.setViewportSize({width:320,height:640})
  assert(await button('cancel').isVisible())
  await capture('daily-check-cancel-320')
  await check.press('Space')
  await page.evaluate(()=>window.grant())
  await dialog.getByText(/before contacting GitHub/).waitFor()
  assert(!(await check.isChecked()))
  assert.deepEqual(await calls('cancel_refresh'),[{id:'1'}])
  assert.deepEqual((await calls('browse')).map(a=>a.refreshId),[null])
  assert.equal(await page.evaluate(()=>localStorage.getItem('indexDaily')),null)
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
})

test('leaving a pending daily check cannot repaint Home or reopen Explore',async t=>{
  const {page,enter,leave,calls,active,finish} = await setup(t,{daily:true})
  await enter()
  await active()
  await leave()
  await finish(null,true)
  assert(await page.locator('.decision').isVisible())
  assert.deepEqual(await calls('cancel_refresh'),[{id:'1'}])
  assert.equal(await page.locator('.catalog').count(),0)
  assert.deepEqual(await calls('start'),[])
})

test('daily checks pause when the profile cannot record a time and manual access still works',async t=>{
  const {enter,button,calls,dialog,check,close,active,finish,capture} = await setup(t,{daily:true,refuse:true})
  await enter()
  await button('about').press('Enter')
  assert.match(await dialog.innerText(),/Daily checks paused/)
  assert(await check.isChecked())
  assert.deepEqual(await calls('reserve_refresh'),[])
  await capture('daily-check-storage')
  await check.press('Space')
  await check.press('Space')
  assert(!(await check.isChecked()))
  await close()
  await button('about').press('Enter')
  assert.match(await dialog.innerText(),/Daily checks are off/)
  await button('update').press('Enter')
  await active()
  await finish()
  assert.equal((await calls('reserve_refresh')).length,1)
})

test('a publisher request waits for the cancelled GitHub reader to release the native slot',async t=>{
  const {page,enter,button,calls,dialog,active,finish} = await setup(t,{daily:true})
  await enter()
  await active()
  await button('find').press('Enter')
  await dialog.getByRole('button',{name:'Show trending models'}).press('Enter')
  assert.deepEqual(await calls('cancel_refresh'),[{id:'1'}])
  assert.equal((await calls('reserve_refresh')).length,1)
  await finish('Update cancelled.')
  await dialog.getByText(/No publisher response/).waitFor()
  assert.deepEqual((await calls('discover')).map(c=>c.refreshId),[null,'2'])
  assert.deepEqual(await calls('start'),[])
  assert.equal(await page.locator('.refresh-note').count(),0)
})
