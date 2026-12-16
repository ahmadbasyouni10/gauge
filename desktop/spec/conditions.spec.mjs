import { test } from 'node:test'
import { browser } from './suite.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fixture, open } from './browser.mjs'

// Synthetic app groups and outcomes. Native tests cover selection and evidence.
async function setup(t, apps=['browser'], appsKnown=true) {
  const data=JSON.parse(readFileSync(new URL('recorded-splits.json',import.meta.url)))
  const m=data.machine
  Object.assign(m, {appsKnown, apps})
  const s=data.setup
  const r=s.last
  Object.assign(r,{
    apps, at:Date.now()-60000, checkLevel:'quick', checkMs:2700,
    checks:['Chat follow-up','Follow instructions','Extract JSON'].map(name=>({name,detail:'Fixture',passed:true})),
    verdict:{grade:'cooking',reason:'passed',passed:3,expected:3},
    environment:{status:'stable',platform:m.platform,arch:m.arch,threads:m.threads,
      driver:m.gpus.find(g=>g.name===s.gpu).driver}
  })
  s.checkRunId=r.id
  data.history=[r]
  const ctx=await open(browser,{data})
  t.after(ctx.close)
  const {page}=ctx
  const selected={id:r.id,at:r.at,apps:r.apps,firstMs:r.firstMs,decode:r.decode,passed:3,
    attempted:3,expected:3,ramFree:m.ramAvailable,graphicsFree:null}
  await page.evaluate(selected=>{
    window.comparison={kind:'single',selected}
    const orig=window.__TAURI__.core.invoke
    window.__TAURI__.core.invoke=async (cmd,args)=>{
      if (window.delay===cmd) await new Promise(resolve=>{window.resume=resolve})
      if (cmd==='home' && args?.repeatOf && window.incompatible) return null
      if (cmd!=='compare_apps') return orig(cmd,args)
      if (!window.comparison) throw Error('private diagnostic')
      return structuredClone(window.comparison)
    }
  },selected)
  const dialog=page.getByRole('dialog')
  const tap=action=>dialog.locator(`[data-action="${action}"]`).first().click()
  const start=async ()=>{
    await ctx.action('open-apps').click()
    await tap('conditions')
  }
  return {...ctx,dialog,tap,start}
}

test('check the earlier settings, refresh costs, then wait for explicit approval',async t=>{
  const {start,page,tap,capture,dialog,action}=await setup(t)
  await start()
  await capture('app-first-run')
  await tap('repeat-apps')
  await dialog.getByText(/Still the same/).waitFor()
  await capture('app-no-change')
  await page.evaluate(()=>{window.data.machine.apps=['music']})
  await tap('repeat-apps')
  await dialog.getByText(/close one without adding another/).waitFor()
  await page.evaluate(()=>{window.data.machine.apps=['browser','music'];window.data.setup.modelBytes=2**30})
  await tap('repeat-apps')
  await page.locator('.decision .kicker').filter({hasText:/Repeat test/}).waitFor()
  assert.match(await action('test').innerText(),/Download/)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  await capture('app-review-cost')
  await action('test').click()
  await action('cancel').waitFor()
  const {args:{offer}}=await page.evaluate(()=>window.commands.find(c=>c.name==='start'))
  assert.equal(offer.modelBytes,2**30)
  assert.deepEqual(offer.apps,['browser','music'])
  assert.equal(offer.appsKnown,true)
  assert.equal(offer.repeatOf,await page.evaluate(()=>window.comparison.selected.id))
  assert.equal(offer.layers,33)
  assert.equal(offer.choices.level,'quick')
  assert.equal(offer.choices.layers,offer.layers)
})

test('a change of capacity sends the user back to a fresh recommendation',async t=>{
  const {start,page,dialog,tap,capture,action}=await setup(t)
  await start()
  await page.evaluate(()=>{window.incompatible=true})
  await tap('repeat-apps')
  await dialog.getByText(/couldn’t verify the same setup/).waitFor()
  assert.doesNotMatch(await dialog.innerText(),/Run this test with different apps|Repeat this test/)
  await capture('app-capacity')
  assert.equal(await dialog.locator('[data-action="repeat-apps"]').count(),0)
  await dialog.getByRole('button',{name:'Back to Home'}).click()
  await action('open-apps').waitFor()
  assert.equal(await dialog.isVisible(),false)
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

test('a GPU history pair on a CPU-only computer offers Auto without losing the action below the fold',async t=>{
  const {start,page,dialog,tap,capture,action}=await setup(t)
  await page.setViewportSize({width:740,height:580})
  await page.evaluate(()=>{
    const a=window.comparison.selected
    window.comparison={kind:'pair',shared:false,driverChecked:true,more:a,
      fewer:{...a,id:'first',at:a.at-60000,apps:[]}}
    window.data.machine.gpus=[]
    window.data.setup.blocked='gpuUnknown'
  })
  await start()
  await tap('repeat-apps')
  const button=dialog.getByRole('button',{name:'Use Auto on Home'})
  await button.waitFor()
  assert.match(await dialog.innerText(),/selected graphics card was unavailable at the last check/)
  const rect=await button.boundingBox()
  assert.ok(rect.y>0 && rect.y+rect.height<=580)
  await capture('app-gpu-gone')
  await button.click()
  await action('open-apps').waitFor()
  const state=await page.evaluate(()=>window.commands)
  assert.equal(state.some(c=>c.name==='start'),false)
  const choice=state.findLast(c=>c.name==='home').args.choices
  assert.equal(choice.layers,null)
  assert.equal(choice.selected,null)
})

test('driver changes, games and unverified activity block the repeat offer',async t=>{
  const {start,page,dialog,tap,capture}=await setup(t)
  await start()
  await page.evaluate(()=>{window.data.machine.appsKnown=false})
  await tap('repeat-apps')
  await dialog.getByText(/can’t check open apps/).waitFor()
  await page.evaluate(()=>Object.assign(window.data.machine,{appsKnown:true,apps:['game'],busy:true}))
  await tap('repeat-apps')
  await dialog.getByText(/game or heavy/).waitFor()
  assert.equal(await dialog.locator('[data-repeat-hint]:visible').count(),0)
  await capture('app-game')
  await page.evaluate(()=>{
    Object.assign(window.data.machine,{apps:[],busy:false})
    window.data.machine.gpus[0].driver='different'
  })
  await tap('repeat-apps')
  await dialog.getByText(/setup has changed/).waitFor()
  await capture('app-stale')
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

test('a game opening during Compare open apps withdraws the offer behind it',async t=>{
  const data=fixture()
  Object.assign(data.machine,{appsKnown:true,apps:['browser']})
  const {action,capture,page,close}=await open(browser,{data,manualClock:true})
  t.after(close)
  const dialog=page.getByRole('dialog')
  await action('open-apps').press('Enter')
  await dialog.locator('summary').press('Enter')
  const checked=await dialog.locator('#app-check').innerText()
  await page.evaluate(()=>Object.assign(window.data.machine,{busy:true,apps:['browser','game'],at:window.data.machine.at+2000}))
  await page.clock.fastForward(2001)
  assert.equal(await action('test').count(),0)
  assert.match(await dialog.locator('.app-status').innerText(),/game or heavy/)
  assert.equal(await dialog.locator('h3').innerText(),'Browser, Game')
  assert.notEqual(await dialog.locator('#app-check').innerText(),checked)
  assert(await dialog.locator('summary').evaluate(el=>el===document.activeElement && el.parentElement.open))
  await capture('app-game-during-comparison')
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  await page.locator('[data-action="open-apps"]:focus').waitFor()
  await page.evaluate(()=>Object.assign(window.data.machine,{busy:false,apps:['browser']}))
  await page.clock.fastForward(2001)
  assert.equal(await action('test').count(),0)
  await action('refresh').press('Enter')
  await action('test').waitFor()
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

for (const sheet of ['open-apps','setup']) {
  test('losing and restoring an app scan keeps the offer withdrawn in '+sheet,async t=>{
    const data=fixture()
    Object.assign(data.machine,{appsKnown:true,apps:[],gpus:[],preferredGpu:null})
    Object.assign(data.setup,{backend:'cpu',gpu:null,layers:0,gpuNeeded:0,reserveGpu:0,
      ramNeeded:7*2**30,runtimeId:'fixture-cpu',last:null})
    data.history=[]
    const {action,capture,page,close}=await open(browser,{data,manualClock:true})
    t.after(close)
    await page.setViewportSize({width:375,height:685})
    const dialog=page.getByRole('dialog')
    const status=dialog.locator(sheet==='setup'?'#setup-reason':'.app-status')
    await action(sheet).press('Enter')
    for (const [appsKnown,title,reason] of [
      [false,'App check unavailable',/couldn’t tell which apps were open/],
      [true,'App check restored',/can check open apps again/],
    ]) {
      await page.evaluate(appsKnown=>{
        const m=window.data.machine
        Object.assign(m,{appsKnown,at:m.at+2000})
      },appsKnown)
      await page.clock.fastForward(2001)
      const message=await page.locator('#offer-reason').textContent()
      assert.match(message,reason)
      assert.equal(await page.locator('.decision .kicker span').first().textContent(),title)
      assert.equal(await status.innerText(),message)
      assert.equal(await page.locator('[data-action="test"],[data-action="chat"],[data-action="xray"]').count(),0)
      if (sheet==='open-apps') assert.equal(await dialog.locator('h3').innerText(),
        appsKnown?'No recognized app groups':'App activity unavailable')
      const name=appsKnown?'restored':'lost'
      await capture('apps-'+name+'-'+sheet)
      await page.keyboard.press('Escape')
      if (sheet==='open-apps') await capture('apps-'+name+'-home')
      await action(sheet).press('Enter')
      assert.equal(await status.innerText(),message)
    }
    await page.keyboard.press('Escape')
    await action('refresh').press('Enter')
    await action('test').waitFor()
    assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>['home','start'].includes(c.name)).map(c=>c.name)),['home','home'])
  })
}

test('a changed app list offers a fresh check beside the focused saved test',async t=>{
  const {action,dialog,page,capture}=await setup(t)
  await page.setViewportSize({width:320,height:560})
  await action('open-apps').press('Enter')
  const saved=dialog.locator('[data-action="conditions"]')
  await saved.focus()
  await page.evaluate(()=>Object.assign(window.data.machine,{apps:['browser','editor'],at:window.data.machine.at+2000}))
  await dialog.getByText(/Open apps changed/).waitFor()
  assert.equal(await dialog.locator('h3').innerText(),'Browser, Editor')
  assert(await saved.evaluate(el=>{
    const {outlineWidth,outlineOffset}=getComputedStyle(el)
    const top=el.getBoundingClientRect().top-parseFloat(outlineWidth)-parseFloat(outlineOffset)
    return el===document.activeElement && top>el.previousElementSibling.getBoundingClientRect().bottom
  }))
  await capture('apps-changed-with-history')
  await dialog.getByRole('button',{name:'Refresh Home'}).press('Enter')
  await dialog.waitFor({state:'hidden'})
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

test('a busy computer with too little free memory explains both limits',async t=>{
  const data=fixture()
  Object.assign(data.machine,{appsKnown:true,busy:true,apps:['game'],ramAvailable:384*2**20})
  data.setup.blocked='memory'
  const {page,action,close,capture}=await open(browser,{data})
  t.after(close)
  const reason=await page.locator('#offer-reason').textContent()
  assert.match(reason,/game or heavy/)
  assert.match(reason,/system memory.*free/)
  assert.equal(await action('test').count(),0)
  await page.setViewportSize({width:320,height:640})
  await capture('app-game-and-memory')
  await action('setup').press('Enter')
  assert.equal(await page.locator('#setup-reason').textContent(),reason)
})

test('a successful scan with no recognized app groups still explains the first test',async t=>{
  const data=fixture()
  Object.assign(data.machine,{appsKnown:true,apps:[]})
  const {action,capture,page,close}=await open(browser,{data})
  t.after(close)
  const dialog=page.getByRole('dialog')
  await action('open-apps').click()
  assert.equal(await dialog.locator('h3').innerText(),'No recognized app groups')
  assert.match(await dialog.locator('.app-status').innerText(),/Test with your usual apps open/)
  assert.equal(await dialog.getByRole('button',{name:'Refresh Home'}).count(),0)
  await dialog.getByText('What Gauge can see').click()
  await dialog.getByText(/detect every program/).waitFor()
  await capture('app-none-fixture')
  await dialog.getByRole('button',{name:'Back to the recommendation'}).click()
  assert(!await dialog.isVisible())
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})

test('starting a comparison explains missing signals and other engines before the first test',async t=>{
  for (const state of ['missing','inference']) {
    const {action,dialog,capture,page}=await setup(t,state==='inference'?['inference']:[],state!=='missing')
    await action('open-apps').click()
    assert.match(await dialog.innerText(),state==='missing'?/reliable app reading/:/Another AI runtime is open/)
    assert.doesNotMatch(await dialog.innerText(),/Test with your usual apps/)
    await capture('app-before-'+state)
    assert.doesNotMatch(await dialog.innerText(),/App groups detected/)
    const prior=await dialog.locator('.app-caption').innerText()
    await page.evaluate(()=>{
      const m=window.data.machine
      Object.assign(m,{appsKnown:true,apps:['browser'],at:m.at+5000})
    })
    await dialog.getByRole('button',{name:'Refresh Home'}).click()
    await action('open-apps').click()
    assert.equal(await dialog.locator('h3').innerText(),'Browser')
    assert.notEqual(await dialog.locator('.app-caption').innerText(),prior)
    assert.match(await dialog.innerText(),/Test with your usual apps/)
    assert.equal(await dialog.getByRole('button',{name:'Refresh Home'}).count(),0)
    await capture('app-refreshed-'+state)
  }
})

test('the comparison names a selected baseline and never asks for an expired repeat',async t=>{
  const {start,page,tap,dialog,capture,action}=await setup(t)
  await page.evaluate(()=>{
    const a=window.comparison.selected
    window.data.history[0].repeatOf='original'
    window.comparison={kind:'pair',shared:false,driverChecked:true,more:a,
      fewer:{...a,id:'original',at:a.at-120000,apps:[]}}
  })
  // Reopen through a fresh quote so the renderer receives the saved baseline.
  await action('reserve').click()
  await start()
  await dialog.locator('summary').click()
  const dates = await dialog.locator('th[scope="col"] small:first-child').allTextContents()
  assert.equal(dates.length, 2)
  const stamps=dates[0].split(' · ')[0]===dates[1].split(' · ')[0] ?
    dates.map(s=>s.split(' · ').at(-1)) : dates
  assert.ok((await dialog.innerText()).includes(`The test at ${stamps[1]} repeated the one at ${stamps[0]}.`))
  assert.doesNotMatch(await dialog.innerText(),/closest match/)
  await capture('app-chosen')
  await page.keyboard.press('Escape')
  await page.evaluate(()=>{
    const r=window.data.history[0]
    delete r.repeatOf
    r.at=Date.now()-8*86400000
    window.comparison={kind:'single',selected:{...window.comparison.more,at:r.at}}
  })
  await action('reserve').click()
  await start()
  assert.match(await dialog.innerText(),/No matching test within seven days/)
  assert.doesNotMatch(await dialog.innerText(),/Repeat this test/)
  assert.equal(await dialog.locator('[data-action="repeat-apps"]').count(),0)
  await capture('app-expired')
  const message=await dialog.locator('.app-status').boundingBox()
  const check=await dialog.getByRole('button',{name:'Back to Home'}).boundingBox()
  assert.ok(check.y - message.y - message.height >= 16)
  await tap('record')
})

test('unavailable, interrupted and mismatched comparisons never replace a saved verdict',async t=>{
  const {page,start,tap,dialog,capture}=await setup(t)
  for (const [reason, message] of Object.entries({
    unknown:'verify the apps',conflict:'another AI runtime',changed:'apps changed',missing:'comparable recording',
    device:'same graphics device and driver',
    mismatch:'Couldn’t compare',error:'Couldn’t compare'
  })) {
    await page.evaluate(reason=>{
      window.comparison=reason==='error'?null:reason==='mismatch'?{kind:'single',selected:{id:'stale'}}:{kind:'unavailable',reason}
    },reason)
    await start()
    await dialog.getByText(message,{exact:false}).waitFor()
    assert.equal(await dialog.locator('[data-action="repeat-apps"]').count(),0)
    assert.doesNotMatch(await dialog.innerText(),/private diagnostic/)
    await capture('app-'+reason)
    await tap('record')
    await dialog.getByText('Quick answer checks').waitFor()
    await tap('close')
  }
})

for (const pending of ['compare_apps','home']) {
  test('closing the comparison wins over a delayed '+pending,async t=>{
    const {page,start,action,tap,dialog,capture}=await setup(t)
    if (pending==='compare_apps') await page.evaluate(()=>{window.delay='compare_apps'})
    await start()
    if (pending==='home') {
      await page.evaluate(()=>{window.delay='home';window.data.machine.apps=[]})
      await tap('repeat-apps')
    }
    await page.waitForFunction(()=>!!window.resume)
    await capture('app-wait-'+pending)
    await page.keyboard.press('Escape')
    await action('history').click()
    await page.evaluate(()=>window.resume())
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
    assert.equal(await dialog.locator('h2').innerText(),'Test history')
    assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
  })
}

test('a narrow pair keeps both results, dates and unknown readings, with shared memory only once',async t=>{
  const {start,page,capture,dialog}=await setup(t)
  await page.evaluate(()=>{
    const a=window.comparison.selected
    window.comparison={kind:'pair',shared:true,driverChecked:false,fewer:a,
      more:{...a,id:'second',at:a.at-60000,apps:['browser','voice chat','music','editor','streaming'],
        firstMs:null,ramFree:null,decode:12.3,passed:1,attempted:3}}
  })
  await page.setViewportSize({width:320,height:680})
  await start()
  const table=dialog.getByRole('table')
  assert.match(await table.innerText(),/Unavailable/)
  assert.match(await table.innerText(),/Not recorded/)
  assert.match(await table.innerText(),/1 of 3/)
  assert.doesNotMatch(await table.innerText(),/GPU memory|RAM free/)
  assert.equal((await table.innerText()).match(/Shared memory free/g).length,1)
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await capture('app-narrow')
  await dialog.locator('summary').click()
  await dialog.getByText(/driver version was unavailable/).waitFor()
  await capture('app-method')
})
