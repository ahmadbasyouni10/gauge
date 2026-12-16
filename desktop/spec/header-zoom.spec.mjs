import assert from 'node:assert/strict'
import {test} from 'node:test'
import {browser} from './suite.mjs'
import {open} from './browser.mjs'
import {indexFixture} from './catalog-fixture.mjs'
import {data as codingStudy} from './coding-fixture.mjs'

// The 480 × 540 minimum desktop window leaves 240 × 270 CSS pixels at 200%.
const windows = [[240,270],[288,324],[289,325],[320,360],[480,540],[1220,820]]

async function targets(page, selector) {
  assert(await page.evaluate(() => !scrollX && document.documentElement.scrollWidth <= innerWidth))
  const failures = await page.locator(selector).evaluateAll(buttons => buttons.filter(button => {
    const r = button.getBoundingClientRect()
    return r.width < 44 || r.height < 44 || r.left < 4 || r.right > innerWidth - 4 ||
      r.top < 4 || r.bottom > innerHeight - 4 ||
      !button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
  }).map(button => button.getAttribute('aria-label') || button.innerText))
  assert.deepEqual(failures, [], `Clipped or undersized control at ${page.viewportSize().width}px`)
}

test('Home with Coding and Explore keep every header action in reach at double zoom', async t => {
  const {page,action,close} = await open(browser,{data:codingStudy(),index:indexFixture()})
  t.after(close)
  for (const [width,height] of windows) {
    await page.setViewportSize({width,height})
    await action('coding').waitFor()
    await targets(page,'header button')
    await action('explore').press('Enter')
    await page.locator('.catalog').waitFor()
    await page.keyboard.press('Shift+Tab')
    assert(await action('theme').evaluate(el => el === document.activeElement))
    await targets(page,'header button')
    await page.keyboard.press('Enter')
    assert(await page.getByRole('button',{name:'Use dark theme'}).evaluate(el => el === document.activeElement))
    await targets(page,'header button')
    await page.keyboard.press('Enter')
    await action('home').press('Enter')
  }
})

test('long model and benchmark titles wrap beside a full-size keyboard Close button', async t => {
  const {page,action,close,capture} = await open(browser,{index:indexFixture()})
  t.after(close)
  await action('explore').press('Enter')
  const dialog = page.getByRole('dialog')
  for (const [section,id] of [['models','ministral3-3'],['benchmark','bfcl']]) {
    await page.setViewportSize({width:240,height:270})
    await page.getByRole('combobox',{name:'Explore section'}).selectOption(section)
    const row = page.locator(`.catalog-row[data-id="${id}"]`)
    for (const [width,height] of windows) {
      await page.setViewportSize({width,height})
      await row.press('Enter')
      await dialog.waitFor()
      await page.keyboard.press('Tab')
      assert(await dialog.getByRole('button',{name:'Close',exact:true}).evaluate(el => el === document.activeElement))
      await targets(page,'dialog .sheet-head button')
      assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth))
      if (width === 240) await capture('zoom-sheet-' + section)
      await page.keyboard.press('Enter')
      assert(await row.evaluate(el => el === document.activeElement))
    }
  }
})
