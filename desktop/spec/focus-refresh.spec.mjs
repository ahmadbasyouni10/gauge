import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { fixture, holdNextReply, open } from './browser.mjs'
import { indexFixture } from './catalog-fixture.mjs'

function laptop() {
  const data = fixture()
  const index = indexFixture()
  const files = []
  Object.assign(data.machine,{gpus:[],ramTotal:8*2**30,ramAvailable:5*2**30})
  data.history = []
  index.rows = ['q25-05','q35-08'].map(id=>index.rows.find(r=>r.setup.model.id===id))
  for (const {setup} of index.rows) {
    const {id,title,quant,files:parts} = setup.model
    files.push({id,title,quant,bytes:parts[0].bytes,identity:parts[0].sha256})
    Object.assign(setup,{backend:'cpu',gpu:null,layers:0,gpuNeeded:0,reserveGpu:0,
      ramNeeded:2**30,runtimeId:'fixture-cpu',last:null})
  }
  data.setup = index.rows[0].setup
  const {gpuNeeded,ramNeeded,reserveRam,reserveGpu} = data.setup
  data.projection = {auto:0,gpu:null,backend:null,files,
    points:[{gpuNeeded,ramNeeded,reserveRam,reserveGpu,blocked:null,measurement:null}]}
  return {data,index}
}

const focused = (page,selector)=>page.evaluate(s=>document.activeElement.matches(s),selector)

test('a memory check respects the next Tab, including a control below the fold',async t=>{
  const {page,close,capture} = await open(browser,laptop())
  t.after(close)
  await page.setViewportSize({width:320,height:410})
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  const picker = page.getByLabel('Preview a model')
  const pending = await holdNextReply(page,'home')
  await picker.press('ArrowDown')
  await pending.wait()
  await page.keyboard.press('Tab')
  assert(await focused(page,'[data-mode=live]'))
  assert(await page.locator('#apply').isDisabled())
  await pending.release()
  await page.locator('.picker span').filter({hasText:'Qwen3.5'}).waitFor()
  assert(await focused(page,'[data-mode=live]'))
  await capture('inspect-live-focus-fixture')

  const next = await holdNextReply(page,'home')
  await picker.press('ArrowUp')
  await next.wait()
  for (let i=0;i<3;i++) await page.keyboard.press('Tab')
  assert(await focused(page,'.method summary'))
  await page.keyboard.press('Enter')
  await next.release()
  await page.locator('.picker span').filter({hasText:'Qwen2.5'}).waitFor()
  assert(await focused(page,'.method[open] summary'))
  assert(await page.locator('.method summary').evaluate(el=>{
    const r=el.getBoundingClientRect()
    return r.top>=0 && r.bottom<=innerHeight
  }))
  assert(!await page.evaluate(()=>window.commands.some(c=>c.name==='start')))
})

test('a delayed change of memory view respects focus in the toolbar and header',async t=>{
  const {page,close} = await open(browser,laptop())
  t.after(close)
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  const live = await holdNextReply(page,'home')
  await page.locator('[data-mode=live]').press('Enter')
  await live.wait()
  await page.keyboard.press('Tab')
  await live.release()
  await page.locator('[data-live=true]').waitFor()
  assert(await focused(page,'[data-mode=preview]'))
  const preview = await holdNextReply(page,'home')
  await page.keyboard.press('Enter')
  await preview.wait()
  for (let i=0;i<8 && !await focused(page,'[data-action=theme]');i++) await page.keyboard.press('Shift+Tab')
  assert(await focused(page,'[data-action=theme]'))
  await preview.release()
  await page.locator('[data-live=false]').waitFor()
  assert(await focused(page,'[data-action=theme]'))
})

test('choosing the current memory view again supersedes a delayed switch',async t=>{
  const {page,close} = await open(browser,laptop())
  t.after(close)
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  const live = page.locator('[data-mode=live]')
  const preview = page.locator('[data-mode=preview]')
  for (const [from,to] of [[preview,live],[live,preview]]) {
    await from.press('Enter')
    await page.locator('#monitor-status:not([data-checking])').waitFor({state:'attached'})
    const pending = await holdNextReply(page,'home')
    await to.press('Enter')
    await pending.wait()
    await from.press('Enter')
    await pending.release()
    await page.locator('#monitor-status:not([data-checking])').waitFor({state:'attached'})
    assert.equal(await from.getAttribute('aria-pressed'),'true')
    assert(await from.evaluate(el=>el===document.activeElement))
  }
})

test('a refreshed inspector leaves Test history open and restores its trigger after Escape',async t=>{
  const {page,action,close} = await open(browser,laptop())
  t.after(close)
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  const pending = await holdNextReply(page,'home')
  await page.getByLabel('Preview a model').press('ArrowDown')
  await pending.wait()
  await action('history').press('Enter')
  await page.getByRole('dialog').getByRole('heading',{name:'Nothing on the stove.'}).waitFor()
  await pending.release()
  await page.locator('.picker span').filter({hasText:'Qwen3.5'}).waitFor()
  assert(await focused(page,'dialog #heading'))
  await page.keyboard.press('Escape')
  await page.locator('#top [data-action=history]:focus').waitFor()
})

test('Explore uses the newest preference even before its Home check finishes',async t=>{
  const {page,action,close} = await open(browser,laptop())
  t.after(close)
  const pending = await holdNextReply(page,'home')
  await page.locator('[data-value=quiet]').press('Enter')
  await pending.wait()
  await action('explore').press('Enter')
  await page.locator('.catalog-row').first().waitFor()
  const search = page.getByRole('searchbox')
  await search.fill('Qwen')
  await pending.fail('Late Home failure')
  assert.equal(await search.inputValue(),'Qwen')
  assert(await focused(page,'input[type=search]'))
  const calls = await page.evaluate(()=>window.commands)
  assert.equal(calls.find(c=>c.name==='browse').args.choices.priority,'quiet')
  assert(!calls.some(c=>c.name==='start'))
  await action('home').press('Enter')
  await page.locator('[data-value=quiet][aria-pressed=true]').waitFor()
})

test('a paused sensor announces each outage once and leaves a pending check in place',async t=>{
  const {page,close} = await open(browser,{...laptop(),manualClock:true})
  t.after(close)
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  await page.locator('[data-mode=live]').press('Enter')
  await page.locator('[data-live=true]').waitFor()
  await page.evaluate(()=>{
    const status = document.querySelector('#monitor-status[role=status]')
    window.notes = []
    new MutationObserver(()=>{
      if (status.textContent) window.notes.push(status.textContent)
    }).observe(status,{childList:true})
    window.data.machine.unavailable = true
  })
  const paused = 'Readings paused. Showing the last sample.'
  await page.clock.runFor(6100)
  assert.deepEqual(await page.evaluate(()=>window.notes),[paused])
  await page.evaluate(()=>window.data.machine.unavailable=false)
  await page.clock.runFor(2100)
  await page.evaluate(()=>window.data.machine.unavailable=true)
  await page.clock.runFor(2100)
  const pending = await holdNextReply(page,'home')
  await page.locator('[data-mode=preview]').press('Enter')
  await pending.wait()
  await page.clock.runFor(2100)
  assert.deepEqual(await page.evaluate(()=>window.notes),[paused,paused,'Checking memory…'])
  await pending.release()
})

test('forced colors keep the main action distinct before and during keyboard focus',async t=>{
  const {page,action,close}=await open(browser,laptop())
  t.after(close)
  const button=action('test')
  for (const [colorScheme,width,height] of [['light',610,410],['dark',320,640]]) {
    await page.setViewportSize({width,height})
    await page.emulateMedia({colorScheme,forcedColors:'none'})
    await action('levels').focus()
    const normal=await button.boundingBox()
    await page.emulateMedia({colorScheme,forcedColors:'active'})
    const painted=()=>button.evaluate(el=>{
      const style=getComputedStyle(el)
      const edge=getComputedStyle(el,'::after')
      return matchMedia('(forced-colors:active)').matches &&
        edge.borderTopStyle==='solid' && edge.borderTopWidth==='2px' && edge.borderTopColor!==style.backgroundColor &&
        style.backgroundColor!==style.color && style.forcedColorAdjust==='auto'
    })
    assert.ok(await painted(),'The unfocused primary button must be distinct from the canvas')
    assert.deepEqual(await button.boundingBox(),normal)
    await page.keyboard.press('Tab')
    assert.ok(await painted())
    assert.ok(await button.evaluate(el=>el===document.activeElement &&
      getComputedStyle(el).outlineWidth==='2px' && getComputedStyle(el).outlineOffset==='2px'))
    await button.hover()
    assert.ok(await painted())
    await page.mouse.move(0,0)
  }
})

test('forced colors distinguish the selected setting from keyboard focus',async t=>{
  const {page,close,capture} = await open(browser,laptop())
  t.after(close)
  await page.emulateMedia({forcedColors:'active',reducedMotion:'reduce'})
  const check = async (selected,other)=>{
    const line = selector=>page.locator(selector).evaluate(el=>getComputedStyle(el).textDecorationLine)
    assert.equal(await line(selected),'underline')
    assert.equal(await line(other),'none')
    assert(await focused(page,other))
  }
  await page.locator('[data-value=quality]').press('Enter')
  await page.locator('[data-value=quality][aria-pressed=true]').waitFor()
  await page.keyboard.press('Tab')
  await check('[data-value=quality]','[data-value=quiet]')
  await capture('home-forced-colors-fixture')
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  await page.locator('[data-mode=live]').press('Enter')
  await page.locator('[data-live=true]').waitFor()
  await page.keyboard.press('Tab')
  await check('[data-mode=live]','[data-mode=preview]')
  await capture('inspect-forced-colors-fixture')
})

test('Explore keeps the conversation length visible through a delayed refresh',async t=>{
  const {page,action,close} = await open(browser,{index:indexFixture()})
  t.after(close)
  await action('explore').press('Enter')
  const length = page.getByRole('combobox',{name:'Conversation length'})
  for (const [width,height] of [[320,410],[1220,720]]) {
    await page.setViewportSize({width,height})
    await length.focus()
    if (width===1220) await page.evaluate(()=>scrollTo(0,120))
    const top = await page.evaluate(()=>scrollY)
    const pending = await holdNextReply(page,'browse')
    await page.keyboard.press('ArrowDown')
    await pending.wait()
    await page.getByText('Checking which files fit…').waitFor()
    await pending.release()
    await length.waitFor()
    assert(await focused(page,'[data-filter=context]'))
    const box = await length.boundingBox()
    assert(box.y>=0 && box.y+box.height<=height)
    assert.equal(await page.evaluate(()=>scrollY),top)
  }
})

test('an Explore reply leaves the skip link or header in control',async t=>{
  const {page,action,close} = await open(browser,{index:indexFixture()})
  t.after(close)
  await action('explore').press('Enter')
  const length = page.getByRole('combobox',{name:'Conversation length'})
  for (const target of ['.skip','#top [data-action=home]']) {
    const pending = await holdNextReply(page,'browse')
    await length.press('ArrowDown')
    await pending.wait()
    for (let i=0;i<4 && !await focused(page,target);i++) await page.keyboard.press('Tab')
    assert(await focused(page,target))
    await pending.release()
    await length.waitFor()
    assert(await focused(page,target))
  }
})

test('local search announces the settled count once without leaving the field',async t=>{
  const {page,action,close} = await open(browser,{...laptop(),manualClock:true})
  t.after(close)
  await action('explore').press('Enter')
  const search = page.getByRole('searchbox',{name:'Search files'})
  await search.focus()
  await page.evaluate(()=>{
    window.counts = []
    const head = document.querySelector('.catalog-head')
    new MutationObserver(()=>{
      const text = head.querySelector('[role=status]')?.textContent
      if (text) window.counts.push(text)
    }).observe(head,{childList:true,subtree:true})
  })
  await page.keyboard.type('Qwen3.5')
  await page.clock.runFor(500)
  await page.keyboard.type('z')
  await page.clock.runFor(500)
  await page.keyboard.type('zz')
  await page.clock.runFor(4200)
  assert.deepEqual(await page.evaluate(()=>window.counts),['1 match in this list.','No matching files in Gauge.'])
  assert(await focused(page,'input[type=search]'))
  await search.press('Escape')
  await page.clock.runFor(500)
  assert.equal(await page.locator('.catalog-head [role=status]').textContent(),'2 matches in this list.')
  await page.keyboard.type('zzz')
  await page.keyboard.press('Tab')
  await page.clock.runFor(500)
  assert.equal(await page.locator('.catalog-head [role=status]').textContent(),'')
  assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>['browse','start'].includes(c.name)).map(c=>c.name)),['browse'])
})
