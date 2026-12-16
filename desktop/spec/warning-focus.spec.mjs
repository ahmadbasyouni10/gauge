import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { fixture, holdNextReply, open } from './browser.mjs'
import { placement } from './catalog-fixture.mjs'

const GiB = 1024 ** 3

async function home(t, width, height = 270) {
  const data = fixture()
  const modelBytes = data.setup.model.files[0].bytes
  Object.assign(data.setup, placement(data.setup.model.id), {
    installed:false, last:null, modelBytes, diskNeeded:data.setup.diskNeeded+modelBytes,
  })
  data.history = []
  const app = await open(browser,{data,manualClock:true})
  t.after(app.close)
  const {page} = app
  await page.setViewportSize({width,height})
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
  test('loading warnings keep the focused download visible at '+width+' px',async t=>{
    const {page,action} = await home(t,width)
    const warning = page.locator('#offer-load')
    await advance(page,7)
    assert.match(await warning.innerText(),/less than the .*reserve/)
    await checkFocus(page,'test')
    // A change in wording alone shouldn't snap a reader back to the page's
    // default scroll padding. Leave the focus ring just inside the top edge.
    const position = await action('test').evaluate(el=>{
      el.scrollIntoView({block:'start'})
      scrollBy(0,3)
      return scrollY
    })
    await advance(page,4)
    assert.match(await warning.innerText(),/more than is free/)
    await checkFocus(page,'test')
    assert.equal(await page.evaluate(()=>scrollY),position)
    await advance(page,10)
    assert(await warning.isHidden())
    await checkFocus(page,'test')
    const calls = await page.evaluate(()=>window.commands.map(c=>c.name))
    assert.deepEqual(calls.filter(c=>c==='home'||c==='start'),['home'])
  })
}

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
  await poll.release()
  await page.locator('#offer-load').waitFor()
  await checkFocus(page,'setup')
})

test('a warning leaves a visible action and the open setup sheet in place',async t=>{
  const {page} = await home(t,320,540)
  const position = () => page.evaluate(()=>[scrollY,document.querySelector('dialog').scrollTop,document.activeElement.id])
  const before = await position()
  await advance(page,7)
  await checkFocus(page,'test')
  assert.deepEqual(await position(),before)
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
