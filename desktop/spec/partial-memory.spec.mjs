import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { open } from './browser.mjs'
import { capacity, memoryBudget } from '../dist/split.js'

const read = file => JSON.parse(readFileSync(new URL(file,import.meta.url)))
const GiB = 2 ** 30

test('missing usage cannot erase a one-byte deficit or turn the reserve into spare memory',()=>{
  const add = 4*GiB, reserve = 768*2**20
  const card = {total:12*GiB,used:null,add,reserve}
  for (const delta of [-1,0,1]) {
    const data = {...card,free:add+reserve+delta}
    const b = memoryBudget(data)
    assert.equal(capacity(data),undefined)
    assert.equal(b.detail,delta<0?'1 byte over budget':delta>0?'1 byte spare':'0.0\u00a0GiB spare')
    assert.equal(b.deficit,Math.max(0,-delta))
    assert.equal(b.reserveShortfall,0)
    assert.equal(capacity({...data,used:GiB}).detail,b.detail)
    const low = memoryBudget({...card,free:reserve+delta})
    assert.equal(low.deficit,add-delta)
    assert.equal(low.reserveShortfall,Math.max(0,-delta))
  }
  for (const free of [null,-1,card.total+1]) assert.equal(memoryBudget({...card,free}),undefined)
})

function partial(free) {
  const h = read('recorded-splits.json')
  Object.assign(h.machine.gpus[0],{used:null, free})
  h.history = []
  const points = h.projection.points
  read('slider-placements.json').forEach((p,i)=>{
    Object.assign(points[i],p,{measurement:null,
      blocked:p.gpuNeeded+points[i].reserveGpu>free ? 'gpu' : null})
  })
  const layers = h.projection.auto = points.findLastIndex(p=>!p.blocked)
  Object.assign(h.setup,points[layers],{layers,last:null})
  return h
}

test('a missing usage counter leaves the drawing blank but the split still has a cost',async t=>{
  const data = partial(6*GiB)
  const {page,capture,close} = await open(browser,{data,manualClock:true})
  t.after(close)
  // The recorded quote used Auto. Live requests the split left on the slider.
  await page.evaluate(()=>{
    const api = window.__TAURI__.core
    const invoke = api.invoke
    api.invoke = async (name,args)=>{
      const reply = await invoke(name,args)
      if (name==='home' && args.choices.layers!=null) {
        const layers = args.choices.layers
        Object.assign(reply.setup,reply.projection.points[layers],{layers})
        if (layers===0) Object.assign(reply.setup,{backend:'cpu',gpu:null,runtimeId:'fixture-cpu'})
      }
      return reply
    }
  })
  await page.getByRole('button',{name:'Try a model in this memory'}).press('Enter')
  const slider = page.locator('#layers')
  const video = page.locator('#video')
  const need = video.locator('.breakdown dd').nth(1)
  for (const width of [1220,320]) {
    await page.setViewportSize({width,height:820})
    await slider.press('End')
    assert(await page.locator('#apply').isDisabled())
    assert.equal(await video.locator('.assembly').getAttribute('data-level'),'unknown')
    assert(await video.locator('.allocation i').evaluateAll(bars=>bars.every(bar=>bar.style.width==='0%')))
    assert.match(await video.innerText(),/12\.0\sGiB total[\s\S]*6\.0\sGiB free[\s\S]*0\.4\sGiB over budget/)
    assert.match(await page.locator('#split-deficit').textContent(),/^Graphics memory 0\.4\sGiB over budget\.$/)
    assert.deepEqual(await video.locator('.breakdown dd:visible').allTextContents(),
      ['Unknown','5.7\u00a0GiB','0.8\u00a0GiB target'])
    assert.equal(await need.getAttribute('title'),'6,089,639,936 bytes')
    assert(await video.evaluate(el=>{
      const {left,right} = el.getBoundingClientRect()
      return document.documentElement.scrollWidth<=innerWidth &&
        [...el.querySelectorAll('.memory-scale span, dt, dd')].every(label=>{
          const r = label.getBoundingClientRect()
          return !r.width || (r.left>=left-1 && r.right<=right+1)
        })
    }))
    await capture('partial-over-'+width)
    const top = await slider.evaluate(el=>el.getBoundingClientRect().top+scrollY)
    await slider.press('Home')
    assert.match(await video.locator('.available').innerText(),/6\.0\sGiB spare/)
    assert.equal(await need.getAttribute('title'),'0 bytes')
    assert(await page.locator('#apply').isEnabled())
    assert.equal(await slider.evaluate(el=>el.getBoundingClientRect().top+scrollY),top)
    await capture('partial-cpu-'+width)
  }
  await page.locator('[data-mode=live]').press('Enter')
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='home').at(-1).args.choices.layers),0)
  assert(await video.locator('.breakdown').isHidden())
  assert.doesNotMatch(await video.innerText(),/spare|budget|combined/)
  for (const used of [5*GiB,null,4*GiB]) {
    await page.evaluate(used=>{
      const m = window.data.machine
      m.at += 2000
      m.gpus[0].used = used
    },used)
    await page.clock.fastForward(2001)
    assert.equal(await video.locator('.assembly').getAttribute('data-level'),used==null?'unknown':(used/(12*GiB)).toFixed(4))
    assert.equal(await video.locator('.amount').textContent(),used==null?'Usage unknown':(used/GiB).toFixed(1)+' / 12.0\u00a0GiB')
  }
  const {gpuNeeded,reserveGpu} = data.projection.points.at(-1)
  for (const delta of [-1,1]) {
    await page.evaluate(next=>Object.assign(window.data,next),partial(gpuNeeded+reserveGpu+delta))
    await page.locator('[data-mode=preview]').press('Enter')
    assert.equal(await slider.inputValue(),delta<0?'0':await slider.getAttribute('max'))
    await slider.press('End')
    assert.equal(await video.locator('.available').innerText(),delta<0?'1 byte over budget':'1 byte spare')
    assert.equal(await page.locator('#split-deficit').textContent(),delta<0?'Graphics memory 1 byte over budget.':'')
    assert.equal(await page.locator('#apply').isDisabled(),delta<0)
    await capture(delta<0?'partial-byte-short':'partial-byte-spare')
    await page.locator('[data-mode=live]').press('Enter')
    assert(await video.locator('.breakdown').isHidden())
  }
  assert.equal(await page.evaluate(()=>window.commands.some(c=>c.name==='start')),false)
})
