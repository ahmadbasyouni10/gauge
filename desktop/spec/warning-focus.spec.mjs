import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { fixture, holdNextReply, open } from './browser.mjs'
import { placement } from './catalog-fixture.mjs'

const GiB = 1024 ** 3

async function home(t, width, height = 270, {installed=false,pointer=false,free=10}={}) {
  const data = fixture()
  data.machine.ramAvailable = free*GiB
  Object.assign(data.setup, placement(data.setup.model.id))
  if (!installed) {
    const modelBytes = data.setup.model.files[0].bytes
    Object.assign(data.setup,{installed:false, last:null, modelBytes, diskNeeded:data.setup.diskNeeded+modelBytes})
    data.history = []
  }
  const app = await open(browser,{data,manualClock:true})
  t.after(app.close)
  const {page} = app
  await page.setViewportSize({width,height})
  if (pointer) return app
  const download = page.locator('[data-action=test]:focus-visible')
  for (let i = 0; i < 12 && !await download.count(); i++) await page.keyboard.press('Tab')
  await checkFocus(page,'test')
  return app
}

async function checkFocus(page, action) {
  const focus = await page.locator(`[data-action=${action}]:focus-visible`).evaluate(el=>{
    const {top,bottom} = el.getBoundingClientRect()
    const bar = document.querySelector('#bar').getBoundingClientRect().bottom
    return {top,bottom,bar,height:innerHeight}
  })
  // The 2 px outline is offset by another 2 px and stays clear of the title bar.
  assert(focus.top >= focus.bar+4 && focus.bottom <= focus.height-4, JSON.stringify(focus))
}

async function advance(page, free) {
  await page.evaluate(n=>{
    window.data.machine.ramAvailable = n
    window.data.machine.at += 2000
  },free*GiB)
  await page.clock.fastForward(2100)
}

// The minimum 480 × 540 window has 240 × 270 CSS pixels at 200% zoom.
for (const width of [240,320]) {
  test('loading warnings keep the focused download still at '+width+' px',async t=>{
    const {page,action} = await home(t,width)
    const warning = page.locator('#offer-load')
    const button = action('test')
    const initial = await button.boundingBox()
    await advance(page,7)
    assert.match(await warning.innerText(),/less than the .*kept for other apps/)
    await checkFocus(page,'test')
    assert.deepEqual(await button.boundingBox(),initial)
    // A change in wording alone shouldn't snap a reader back to the page's
    // default scroll padding. Leave the focus ring just below the title bar.
    const position = await button.evaluate(el=>{
      el.scrollIntoView({block:'start'})
      scrollBy(0,3)
      return scrollY
    })
    const moved = await button.boundingBox()
    await advance(page,4)
    assert.match(await warning.innerText(),/more than is free/)
    await checkFocus(page,'test')
    assert.equal(await page.evaluate(()=>scrollY),position)
    await advance(page,10)
    assert(await warning.isHidden())
    await checkFocus(page,'test')
    assert.deepEqual(await button.boundingBox(),moved)
    const calls = await page.evaluate(()=>window.commands.map(c=>c.name))
    assert.deepEqual(calls.filter(c=>c==='home'||c==='start'),['home'])
  })
}

for (const installed of [true,false]) {
  test('a stationary pointer can still click the '+(installed?'test':'download')+' after each reading',async t=>{
    const {page,action} = await home(t,240,270,{installed,pointer:true})
    const button = action('test')
    const cue = page.locator('.load-cue')
    for (const [width,height] of [[240,270],[320,539],[640,1600],[1220,820]]) {
      await page.setViewportSize({width,height})
      if (width!==240) await page.evaluate(()=>scrollTo(0,0))
      await button.scrollIntoViewIfNeeded()
      const box = await button.boundingBox()
      const title = await page.locator('#offer-file').boundingBox()
      const pt = {x:box.x+box.width/2,y:box.y+box.height/2}
      await page.mouse.move(pt.x,pt.y)
      assert(!await button.evaluate(el=>el.matches(':focus-visible')))
      for (const free of [7,4,10]) {
        await advance(page,free)
        assert.equal(await page.locator('#offer-load').isVisible(),free<10)
        if (width===240 && free<10) {
          // Chat and Setup details can push the line out of the window. The button then carries a shorter one.
          const short = () => button.evaluate(el=>getComputedStyle(el,'::before').content)
          await page.waitForFunction(()=>getComputedStyle(document.querySelector('.load-cue')).visibility==='visible' ||
            getComputedStyle(document.querySelector('.decision .primary'),'::before').content!=='none')
          if (await cue.isVisible()) {
            assert.equal(await cue.innerText(),free===7?'Loading may use your reserve':'Low RAM while loading')
            const line = await cue.boundingBox()
            assert(line.y >= box.y+box.height && line.y+line.height <= height)
            assert.equal(await short(),'none')
          } else assert.match(await short(),free===7?/May use reserve/:/Low RAM at load/)
          assert.equal(await cue.getAttribute('aria-hidden'),'true')
        } else await cue.waitFor({state:'hidden'})
        assert.deepEqual(await button.boundingBox(),box)
        if (width!==240) assert.deepEqual(await page.locator('#offer-file').boundingBox(),title)
        assert(await button.evaluate((el,p)=>el.matches(':hover') && document.elementFromPoint(p.x,p.y)===el,pt))
      }
    }
  })
}

test('an idle Home uses the space below the actions without moving the quote or scrolling',async t=>{
  const {page} = await home(t,1220,820,{pointer:true})
  const quote = () => page.evaluate(()=>[scrollY,...['#offer-file','.test-cost','.decision .primary','.instrument']
    .map(selector=>document.querySelector(selector).getBoundingClientRect().top)])
  const before = await quote()
  for (const free of [7,4,10]) {
    await advance(page,free)
    assert.deepEqual(await quote(),before)
    if (free < 10) {
      const note = await page.locator('#offer-load').boundingBox()
      const buttons = await page.locator('.decision .actions').boundingBox()
      assert(note.y >= buttons.y + buttons.height + 8)
    }
  }
})

test('a narrow window keeps the header when the full warning fits below the actions',async t=>{
  const {page,action} = await home(t,320,539,{installed:true})
  const button = await action('test').boundingBox()
  const title = await page.locator('#offer-file').boundingBox()
  await advance(page,7)
  for (const height of [539,540,539]) {
    await page.setViewportSize({width:320,height})
    const note = await page.locator('#offer-load').boundingBox()
    assert(note.y>button.y+button.height && note.y+note.height<=height)
    assert.equal(await page.evaluate(()=>scrollY),0)
    assert.deepEqual(await action('test').boundingBox(),button)
    assert.deepEqual(await page.locator('#offer-file').boundingBox(),title)
    await checkFocus(page,'test')
  }
  await advance(page,10)
  assert.equal(await page.evaluate(()=>scrollY),0)
  assert.deepEqual(await action('test').boundingBox(),button)
  // The controls still fit but the full explanation no longer does.
  const full = await page.locator('.decision .actions').boundingBox()
  await page.setViewportSize({width:320,height:Math.ceil(full.y+full.height)+20})
  await advance(page,4)
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.decision .primary'),'::before').content.includes('Low RAM'))
  assert.equal(await page.evaluate(()=>scrollY),0)
  assert.deepEqual(await page.locator('#offer-file').boundingBox(),title)
  assert.deepEqual(await action('test').boundingBox(),button)
  await checkFocus(page,'test')
})

test('scrolling to the full loading warning retires the cue without changing the accessible action',async t=>{
  // Tall enough below the title bar for the whole warning and the action at once.
  const {page,action} = await home(t,240,330)
  const button = action('test')
  const cue = page.locator('.load-cue')
  await advance(page,7)
  await button.evaluate(el=>el.scrollIntoView({block:'center'}))
  await cue.waitFor()
  // Both the start of the explanation and the bottom of the actions can be clipped.
  await button.evaluate(el=>scrollBy(0,el.getBoundingClientRect().top-248))
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.decision .primary'),'::before').content.includes('May use reserve'))
  await checkFocus(page,'test')
  assert(await cue.isHidden())
  const box = await button.boundingBox()
  await advance(page,4)
  assert.match(await button.evaluate(el=>getComputedStyle(el,'::before').content),/Low RAM/)
  assert.deepEqual(await button.boundingBox(),box)
  assert(await page.getByRole('button',{name:'Download & test',exact:true}).count())
  assert.match(await button.getAttribute('aria-describedby'),/offer-load/)
  await page.locator('#offer-load').evaluate(el=>el.scrollIntoView({block:'start'}))
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.decision .primary'),'::before').content==='none')
  assert(await cue.isHidden())
  await checkFocus(page,'test')
})

for (const width of [480,820]) {
  test('a startup warning clears without moving the action or header at '+width+' px',async t=>{
    const {page,action} = await home(t,width,540,{free:7})
    const before = await action('test').boundingBox()
    const y = await page.evaluate(()=>scrollY)
    // The decision comes first in a narrow window, so nothing has scrolled there.
    if (width===480) assert.equal(y,0)
    assert(await page.locator('#offer-load').isVisible())
    await advance(page,10)
    assert(await page.locator('#offer-load').isHidden())
    assert.equal(await page.evaluate(()=>scrollY),y)
    assert.deepEqual(await action('test').boundingBox(),before)
    await checkFocus(page,'test')
  })
}

test('clearing the warning after a resize preserves the heading that came back into view',async t=>{
  const {page,action} = await home(t,320,270,{installed:true})
  await action('test').evaluate(el=>el.scrollIntoView({block:'center'}))
  await advance(page,7)
  await page.setViewportSize({width:320,height:480})
  await page.evaluate(()=>scrollTo(0,0))
  const title = await page.locator('#offer-file').boundingBox()
  const button = await action('test').boundingBox()
  assert((await page.locator('#offer-load').boundingBox()).y<button.y)
  await advance(page,10)
  assert.deepEqual(await action('test').boundingBox(),button)
  assert.deepEqual(await page.locator('#offer-file').boundingBox(),title)
  await checkFocus(page,'test')
})

test('a late reading respects scrolling away from the focused action',async t=>{
  const {page} = await home(t,240)
  const poll = await holdNextReply(page,'sample')
  await advance(page,7)
  await poll.wait()
  await page.evaluate(()=>scrollTo(0,0))
  assert(await page.locator('[data-action=test]:focus-visible').evaluate(el=>el.getBoundingClientRect().top>innerHeight))
  await poll.release()
  await page.locator('#offer-load').waitFor()
  assert.equal(await page.evaluate(()=>scrollY),0)
})

test('a delayed warning follows the next Tab to Setup details',async t=>{
  const {page,action} = await home(t,240)
  const poll = await holdNextReply(page,'sample')
  await advance(page,7)
  await poll.wait()
  await page.keyboard.press('Tab')
  await action('setup').evaluate(el=>el.scrollIntoView({block:'end'}))
  await checkFocus(page,'setup')
  const before = await action('setup').boundingBox()
  await poll.release()
  await page.locator('#offer-load').waitFor()
  await checkFocus(page,'setup')
  assert.deepEqual(await action('setup').boundingBox(),before)
})

test('a warning leaves a visible action and the open setup sheet in place',async t=>{
  const {page,action} = await home(t,320,540)
  const position = () => page.evaluate(()=>[scrollY,document.querySelector('dialog').scrollTop,document.activeElement.id])
  const homePosition = await position()
  const before = await action('test').boundingBox()
  await advance(page,7)
  await checkFocus(page,'test')
  assert.deepEqual(await position(),homePosition)
  assert.deepEqual(await action('test').boundingBox(),before)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await page.locator('dialog #setup-estimate').focus()
  const reading = await position()
  await advance(page,10)
  assert(await page.locator('#offer-load').isHidden())
  assert.deepEqual(await position(),reading)
  await page.keyboard.press('Escape')
  await checkFocus(page,'setup')
})
