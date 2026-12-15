import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { launch, open } from './browser.mjs'

let browser
before(async () => { browser = await launch() })
after(async () => { await browser?.close() })

// Synthetic app groups and outcomes. Native tests cover selection and evidence.
async function setup(t, apps=['browser']) {
  const data=JSON.parse(readFileSync(new URL('recorded-splits.json',import.meta.url)))
  const m=data.machine
  Object.assign(m, {appsKnown:true, apps})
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
  await dialog.getByText(/Only add/).waitFor()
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
  assert.equal(offer.layers,33)
  assert.equal(offer.choices.level,'quick')
  assert.equal(offer.choices.layers,offer.layers)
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

test('unavailable, interrupted and mismatched comparisons never replace a saved verdict',async t=>{
  const {page,start,tap,dialog,capture}=await setup(t)
  for (const [reason, message] of Object.entries({
    unknown:'verify the apps',conflict:'another AI runtime',changed:'apps changed',missing:'comparable recording',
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
