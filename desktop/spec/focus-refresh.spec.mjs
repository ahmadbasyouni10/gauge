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
    files.push({id,title,quant,bytes:parts[0].bytes})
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
  await page.getByRole('button',{name:'Inspect memory'}).press('Enter')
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
  await page.getByRole('button',{name:'Inspect memory'}).press('Enter')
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
  for (let i=0;i<3;i++) await page.keyboard.press('Shift+Tab')
  assert(await focused(page,'[data-action=theme]'))
  await preview.release()
  await page.locator('[data-live=false]').waitFor()
  assert(await focused(page,'[data-action=theme]'))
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
  await page.getByRole('button',{name:'Inspect memory'}).press('Enter')
  await page.locator('[data-mode=live]').press('Enter')
  await page.locator('[data-live=true]').waitFor()
  await page.keyboard.press('Tab')
  await check('[data-mode=live]','[data-mode=preview]')
  await capture('inspect-forced-colors-fixture')
})
