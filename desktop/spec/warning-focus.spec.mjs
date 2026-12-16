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
    return {top,bottom,height:innerHeight}
  })
  // The 2 px outline is offset by another 2 px.
  assert(focus.top >= 4 && focus.bottom <= focus.height-4, JSON.stringify(focus))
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
    assert.match(await warning.innerText(),/less than the .*reserve/)
    await checkFocus(page,'test')
    assert.deepEqual(await button.boundingBox(),initial)
    // A change in wording alone shouldn't snap a reader back to the page's
    // default scroll padding. Leave the focus ring just inside the top edge.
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
    for (const [width,height] of [[240,270],[1220,820]]) {
      await page.setViewportSize({width,height})
      await button.scrollIntoViewIfNeeded()
      const box = await button.boundingBox()
      const pt = {x:box.x+box.width/2,y:box.y+box.height/2}
      await page.mouse.move(pt.x,pt.y)
      assert(!await button.evaluate(el=>el.matches(':focus-visible')))
      for (const free of [7,4,10]) {
        await advance(page,free)
        assert.equal(await page.locator('#offer-load').isVisible(),free<10)
        if (width===240 && free<10) {
          await cue.waitFor()
          assert.equal(await cue.innerText(),free===7?'Loading may use your reserve':'Low RAM while loading')
          const line = await cue.boundingBox()
          assert(line.y >= box.y+box.height && line.y+line.height <= height)
          assert.equal(await cue.getAttribute('aria-hidden'),'true')
        } else await cue.waitFor({state:'hidden'})
        assert.deepEqual(await button.boundingBox(),box)
        assert(await button.evaluate((el,p)=>el.matches(':hover') && document.elementFromPoint(p.x,p.y)===el,pt))
      }
    }
  })
}

test('scrolling to the full loading warning retires the cue without changing the accessible action',async t=>{
  const {page,action} = await home(t,240)
  const button = action('test')
  const cue = page.locator('.load-cue')
  await advance(page,7)
  await button.evaluate(el=>el.scrollIntoView({block:'center'}))
  await cue.waitFor()
  // Both the start of the explanation and the bottom of the actions can be clipped.
  await button.evaluate(el=>scrollBy(0,el.getBoundingClientRect().top-156))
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

test('a warning already on Home clears without moving the action at the top scroll limit',async t=>{
  const {page,action} = await home(t,480,540,{free:7})
  const before = await action('test').boundingBox()
  assert.equal(await page.evaluate(()=>scrollY),0)
  assert(await page.locator('#offer-load').isVisible())
  await advance(page,10)
  assert(await page.locator('#offer-load').isHidden())
  assert.deepEqual(await action('test').boundingBox(),before)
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
  const before = await action('test').boundingBox()
  await advance(page,7)
  await checkFocus(page,'test')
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
