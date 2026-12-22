import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, holdNextReply, open } from './browser.mjs'
import { browser } from './suite.mjs'

// A timed-out probe has an attempt time but no readings or adapter identity.
async function unavailable(t, timeout = true) {
  const data = fixture()
  Object.assign(data.machine,{unavailable:timeout,cpu:timeout?'':'Fixture CPU',threads:timeout?0:8,gpus:[],ramTotal:0,
    ramAvailable:null,diskAvailable:null,appsKnown:false,apps:[]})
  const point = {gpuNeeded:0,reserveGpu:0,ramNeeded:6*2**30,reserveRam:2**29,blocked:'memoryUnknown'}
  Object.assign(data.setup,point,{gpu:null,backend:'cpu',layers:0,threads:1,last:null})
  const {id,title,quant,files} = data.setup.model
  data.projection = {gpu:null,backend:null,auto:0,points:[{...point,measurement:null}],
    files:[{id,title,quant,bytes:files.reduce((n,f)=>n+f.bytes,0)}]}
  const ui = await open(browser,{data,manualClock:true})
  t.after(ui.close)
  const {page} = ui
  async function poll(available) {
    const at = await page.evaluate(available=>{
      const m = window.data.machine
      m.at += 2000
      m.unavailable = !available
      if (available) Object.assign(m,{cpu:'Fixture CPU',threads:8,ramTotal:16*2**30,ramAvailable:10*2**30})
      return m.at
    },available)
    await page.clock.fastForward(2001)
    return new Date(at).toISOString()
  }
  return {...ui,poll}
}

for (const failure of ['timeout','disconnected']) {
  test('Home holds the last reading and withdraws launch actions on '+failure, async t=>{
    const {page,action,close,capture} = await open(browser,{data:fixture(),manualClock:true})
    t.after(close)
    const stamp = page.locator('#sample')
    const usage = page.locator('[data-pool=gpu] strong')
    const latest = await page.evaluate(()=>{
      const m = window.data.machine
      m.at += 2000
      Object.assign(m.gpus[0],{used:2*1024**3,free:10*1024**3})
      return new Date(m.at).toISOString()
    })
    await page.clock.fastForward(2001)
    assert.match(await usage.innerText(),/^2\.0 of/)
    await action('test').focus()
    const request = failure === 'disconnected' ? await holdNextReply(page,'sample') : null
    if (!request) await page.evaluate(()=>window.data.machine.unavailable=true)
    await page.clock.fastForward(2001)
    if (request) { await request.wait(); await request.fail('Worker unavailable') }
    await stamp.filter({hasText:'Sensor paused'}).waitFor()
    assert.equal(await stamp.getAttribute('datetime'),latest)
    assert.match(await usage.innerText(),/^2\.0 of/)
    assert.equal(await action('test').count(),0)
    assert.equal(await action('chat').count(),0)
    assert.ok(await action('refresh').evaluate(el=>el===document.activeElement))
    assert.match(await page.locator('#offer-reason').innerText(),/lost.*reading/i)
    if (!request) await capture('paused-offer')
    await action('setup').press('Enter')
    assert.equal(await action('xray').count(),0)
    await page.keyboard.press('Escape')
    await page.evaluate(()=>window.data.machine.unavailable=false)
    await page.clock.fastForward(2001)
    await stamp.filter({hasText:'Measured at'}).waitFor()
    assert.equal(await action('test').count(),0)
    await action('refresh').press('Enter')
    await action('test').waitFor()
    assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  })
}


test('Setup details withdraws X-ray without closing or stealing focus when a game starts',async t=>{
  const {page,action,close,capture}=await open(browser,{data:fixture(),manualClock:true})
  t.after(close)
  await page.setViewportSize({width:390,height:520})
  await action('setup').press('Enter')
  const sheet=page.getByRole('dialog')
  const xray=sheet.locator('[data-action="xray"]')
  await xray.focus()
  await xray.evaluate(el=>window.passButton=el)
  await page.evaluate(()=>Object.assign(window.data.machine,{busy:true,appsKnown:true,apps:['game']}))
  await page.clock.fastForward(2100)
  assert.equal(await xray.count(),0)
  assert(await sheet.isVisible())
  assert.match(await sheet.locator('#xray-note').innerText(),/game or heavy graphics/)
  assert(await sheet.getByRole('button',{name:'Check again'}).evaluate(el=>el===window.passButton && el===document.activeElement))
  assert(await sheet.locator('#xray-note').evaluate(note=>{
    const next = note.nextElementSibling
    const {outlineWidth,outlineOffset} = getComputedStyle(next)
    const top = next.getBoundingClientRect().top - parseFloat(outlineWidth) - parseFloat(outlineOffset)
    return top > note.getBoundingClientRect().bottom
  }))
  await capture('setup-after-game')
  await page.keyboard.press('Escape')
  await page.locator('[data-action="setup"]:focus').waitFor()
  assert.equal(await action('test').count(),0)
  assert.equal(await action('chat').count(),0)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

test('a game supersedes an app change at the focused X-ray replacement',async t=>{
  const data=fixture()
  data.machine.appsKnown=true
  const {page,action,close,capture}=await open(browser,{data,manualClock:true})
  t.after(close)
  await page.setViewportSize({width:375,height:550})
  await action('setup').press('Enter')
  const sheet=page.getByRole('dialog')
  await action('xray').focus()
  await action('xray').evaluate(el=>window.passButton=el)
  const note=sheet.locator('#xray-note')
  const check=sheet.getByRole('button',{name:'Check again'})
  for (const [app,reason] of [['editor',/Open apps changed/],['game',/game or heavy graphics/]]) {
    await page.evaluate(app=>{
      const m=window.data.machine
      m.at+=2000
      Object.assign(m,{apps:['browser',app],busy:app==='game'})
    },app)
    await page.clock.fastForward(2100)
    await capture('setup-change-'+app)
    assert.match(await sheet.locator('#setup-reason').innerText(),reason)
    assert.equal(await note.innerText(),await sheet.locator('#setup-reason').innerText())
    assert.equal(await check.getAttribute('aria-describedby'),'xray-note')
    assert(await check.evaluate(el=>{
      const box=el.getBoundingClientRect()
      return el===window.passButton && el===document.activeElement &&
        box.top>document.querySelector('.sheet-head').getBoundingClientRect().bottom && box.bottom<innerHeight
    }))
    assert.equal(await action('xray').count(),0)
  }
  await page.keyboard.press('Escape')
  await page.locator('[data-action="setup"]:focus').waitFor()
  assert.equal(await action('test').count(),0)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

test('a second withdrawal keeps the original graphics identity until recheck',async t=>{
  const {page,action,close,capture}=await open(browser,{data:fixture(),manualClock:true})
  t.after(close)
  await page.evaluate(()=>Object.assign(window.data.machine.gpus[0],{index:6,temperature:71}))
  for (const busy of [false,true,false]) {
    await page.evaluate(busy=>{
      const m=window.data.machine
      m.at+=2000
      Object.assign(m,{busy,apps:busy?['browser','game']:['browser']})
    },busy)
    await page.clock.fastForward(2100)
    if (busy) await capture('swapped-device-game')
    assert.equal(await action('test').count(),0)
    assert.equal(await page.locator('#degrees').innerText(),'No reading')
    assert.equal(await page.locator('[data-pool=gpu] strong').innerText(),'No reading')
    assert.equal(await page.locator('.instrument .assembly').getAttribute('data-level'),'unknown')
  }
  await action('refresh').press('Enter')
  await action('test').waitFor()
  assert.equal(await page.locator('#degrees').innerText(),'71 °C')
  assert.match(await page.locator('[data-pool=gpu] strong').innerText(),/GiB$/)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

test('Setup details keeps a missing reading blocked until an explicit check',async t=>{
  const {page,action,close}=await open(browser,{data:fixture(),manualClock:true})
  t.after(close)
  await action('setup').press('Enter')
  await action('xray').focus()
  await page.evaluate(()=>window.data.machine.unavailable=true)
  await page.clock.fastForward(2100)
  assert.equal(await action('xray').count(),0)
  await page.evaluate(()=>window.data.machine.unavailable=false)
  await page.clock.fastForward(2100)
  assert.equal(await action('xray').count(),0)
  await page.keyboard.press('Enter')
  await action('test').waitFor()
  assert.equal(await page.getByRole('dialog').count(),0)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

test('Home distinguishes the first failed check from a paused reading',async t=>{
  const {page,action,poll,capture} = await unavailable(t)
  const stamp = page.locator('#sample')
  assert.match(await stamp.textContent(),/Check failed/)
  assert.doesNotMatch(await stamp.getAttribute('title') ?? '',/measured/i)
  assert.equal(await page.locator('[data-pool=ram] strong').textContent(),'No reading')
  await capture('first-check-home')
  await poll(false)
  assert.doesNotMatch(await stamp.textContent(),/measured|paused/i)
  const last = await poll(true)
  assert.match(await stamp.textContent(),/Measured at/)
  assert.match(await page.locator('.instrument figcaption').innerText(),/Fixture CPU/)
  assert.equal(await stamp.getAttribute('datetime'),last)
  await poll(false)
  assert.equal(await stamp.textContent(),'Sensor paused')
  assert.equal(await stamp.getAttribute('datetime'),last)
  assert.match(await page.locator('[data-pool=ram] strong').textContent(),/^6\.0 of 16\.0/)
  assert.equal(await action('test').count(),0)
})

test('a successful probe with no sensor values cannot supply a last reading',async t=>{
  const {page,poll,capture} = await unavailable(t,false)
  assert.match(await page.locator('#sample').textContent(),/Checked at/)
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  await page.locator('[data-mode=live]').press('Enter')
  await page.locator('.inspector[data-live=true]').waitFor()
  const source=page.locator('#reading-source')
  const status=page.locator('#monitor-status')
  const stamp=page.locator('#basis time')
  assert.equal(await source.textContent(),'No readings')
  assert.equal(await page.locator('#system .amount').textContent(),'Usage unknown')
  assert.equal(await stamp.count(),1,'show when the check ran')
  await capture('live-without-sensors')
  await poll(false)
  assert.match(await status.textContent(),/Waiting to retry/)
  await poll(true)
  assert.equal(await source.textContent(),'Measured')
  assert.match(await page.locator('#system .amount').textContent(),/^6\.0/)
  await page.evaluate(()=>Object.assign(window.data.machine,{ramAvailable:null}))
  await page.clock.fastForward(2001)
  assert.equal(await source.textContent(),'No readings')
  assert.match(await page.locator('#system .explain').textContent(),/16\.0\sGiB total/)
  await poll(false)
  assert.match(await status.textContent(),/Waiting to retry/)
})

test('Live waits for its first reading before it can pause on a sample',async t=>{
  const {page,poll,capture} = await unavailable(t)
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  const origin = page.locator('.inspector .origin')
  assert.doesNotMatch(await origin.innerText(),/from readings|measured/i)
  assert.match(await page.locator('#system .explain').innerText(),/Switch to Live/)
  assert.equal(await page.locator('#apply,#layers').count(),0)
  await capture('first-check-preview')
  const live = page.locator('[data-mode=live]')
  const pending = await holdNextReply(page,'home')
  await live.press('Enter')
  await pending.wait()
  await pending.fail('Unavailable')
  await page.locator('#monitor-status').filter({hasText:/couldn’t refresh/i}).waitFor()
  assert.doesNotMatch(await origin.innerText(),/last reading/i)
  await live.press('Enter')
  await page.locator('.inspector[data-live=true]').waitFor()
  const status = page.locator('#monitor-status')
  const stamp = page.locator('#basis time')
  for (const width of [1220,320]) {
    await page.setViewportSize({width,height:760})
    await poll(false)
    assert.match(await status.textContent(),/first reading/)
    assert.doesNotMatch(await origin.innerText(),/measured|last sample/i)
    assert.equal(await stamp.count(),0)
    assert.equal(await page.locator('#system .amount').textContent(),'Usage unknown')
    assert.equal(await page.locator('#system .breakdown').isVisible(),false)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await capture('first-check-live-'+width)
  }
  const last = await poll(true)
  assert.match(await origin.innerText(),/measured/i)
  assert.equal(await status.textContent(),'')
  assert.match(await page.locator('#system figcaption').innerText(),/Fixture CPU/)
  assert.equal(await stamp.getAttribute('datetime'),last)
  await poll(false)
  assert.equal(await status.textContent(),'Readings paused. Showing the last sample.')
  assert.equal(await stamp.getAttribute('datetime'),last)
  assert.match(await page.locator('#system .amount').innerText(),/^6\.0 \/ 16\.0/)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})
