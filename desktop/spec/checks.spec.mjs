import assert from 'node:assert/strict'
import { test, before, after } from 'node:test'
import { launch, fixture, open } from './browser.mjs'

let browser
before(async () => { browser = await launch() })
after(async () => { await browser?.close() })

// Synthetic outcomes exercise display and navigation only. Native tests
// decide grades. None of these fixtures are bundled in the app.
function checked(grade = 'cooking', level = 'quick') {
  const original = fixture().setup.last
  const names = ['Chat follow-up','Follow instructions','Extract JSON','Call a tool','Calculate totals','Find two records']
  const expected = {quick:3,standard:5,deep:6}[level]
  const failed = grade === 'cooked'
  const checks = names.slice(0,failed ? 3 : expected).map((name,i) => ({
    name, passed: !failed || i === 0,
    detail: i === 1 && failed ? '<img src=x onerror=alert(1)>' : 'Fixture response',
  }))
  return {...original, id: 'test-'+level, checks, checkLevel:level, checkMs:900,
    verdict:{grade,expected,passed:checks.filter(c=>c.passed).length,
      reason:failed ? 'failed' : grade === 'simmering' ? 'slow' : 'passed'},
    decode: grade === 'simmering' ? 5 : 35, elapsedMs:12000, hasTrace:true}
}

test('choosing a level changes the offer without running it', async () => {
  const {page,action,capture,close} = await open(browser)
  assert.match(await action('levels').innerText(), /Quick/)
  await action('levels').click()
  const dialog = page.getByRole('dialog')
  assert.equal(await dialog.locator('.depth').count(),3)
  const choice = dialog.locator('[aria-pressed="true"]')
  assert(await choice.locator('strong .icon').isVisible())
  assert(await choice.evaluate(el => el.offsetHeight <= Math.max(...[...el.parentElement.children]
    .filter(node => node !== el).map(node => node.offsetHeight))))
  await capture('choose-test')
  await dialog.locator('[data-value="deep"]').click()
  await page.locator('[data-action="levels"]:focus').waitFor()
  assert.match(await action('levels').innerText(), /Deep/)
  assert.equal(await page.evaluate(()=>window.commands.filter(c=>c.name==='start').length),0)
  await action('test').click()
  await action('cancel').waitFor()
  const offer = await page.evaluate(()=>window.commands.find(c=>c.name==='start').args.offer)
  assert.equal(offer.choices.level,'deep')
  await page.evaluate(()=>{window.stage={stage:'check',fraction:1/6}})
  await page.getByText('1 of 6 answers checked').waitFor()
  await page.evaluate(()=>{window.stage={stage:'check',fraction:3/6}})
  await page.getByText('3 of 6 answers checked').waitFor()
  assert.equal(await page.locator('svg.device').count(),0)
  await capture('checking-answers')
  await action('cancel').click()
  await page.getByRole('heading',{name:'Test cancelled'}).waitFor()
  await action('home').click()
  await action('test').waitFor()
  assert.doesNotMatch(await page.locator('.evidence').innerText(),/Cooking|Cooked|Simmering/)
  await close()
})

test('the result explains a miss and never treats a skipped check as a pass', async () => {
  const {page,action,capture,close} = await open(browser)
  await action('levels').click()
  await page.getByRole('dialog').locator('[data-value="deep"]').click()
  await page.locator('[data-action="levels"]:focus').waitFor()
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(run=>{window.stage={stage:'complete',run}},checked('cooked','deep'))
  await page.getByRole('heading',{name:'Cooked'}).waitFor()
  await page.getByText(/3 more checks were skipped/).waitFor()
  assert.match(await page.locator('.reason').innerText(),/1 passed, 2 failed, 3 skipped.*Follow instructions.*Extract JSON/)
  assert.deepEqual(await page.locator('.checks b').allInnerTexts(),['Passed','Failed','Failed'])
  assert.equal(await page.locator('.checks img').count(),0)
  assert.equal(await page.locator('.checks details[open]').count(),2)
  assert.equal(await page.locator('main .primary').getAttribute('data-action'),'reset')
  await capture('missed-check')
  await action('record').click()
  await page.getByText('How the verdict works').click()
  await page.getByText(/at least 15 tokens/).waitFor()
  const title = await page.getByText('Deep answer checks').boundingBox()
  const bar = await page.locator('.sheet-head').boundingBox()
  assert(title.y >= bar.y + bar.height + 16, 'The heading is hidden under the sticky bar')
  await capture('check-reason')
  await page.keyboard.press('Escape')
  await action('reset').click()
  await action('test').waitFor()
  await close()
})

for (const [grade,title] of [['cooking','Cooking'],['simmering','Simmering']]) {
  test(title+' keeps one action and readable test details at 320 px', async () => {
    const {page,action,capture,close} = await open(browser)
    await action('test').click()
    await action('cancel').waitFor()
    await page.evaluate(run=>{window.stage={stage:'complete',run}},checked(grade))
    await page.getByRole('heading',{name:title}).waitFor()
    assert.equal(await page.locator('main .primary').getAttribute('data-action'),'chat')
    assert.equal(await page.locator('.checks summary').count(),3)
    await capture(grade+'-fixture')
    await action('theme').click()
    await page.setViewportSize({width:320,height:640})
    await page.locator('.checks summary').first().click()
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await capture(grade+'-small-fixture')
    await action('chat').click()
    await page.getByRole('textbox',{name:'Message'}).waitFor()
    await close()
  })
}

test('Home preserves the decisive deeper failure alongside a newer short pass', async () => {
  const data = fixture()
  const quick = checked()
  const deep = checked('cooked','deep')
  deep.at = quick.at - 5000
  data.setup.last = quick
  data.setup.checkRunId = deep.id
  data.setup.failedChecks = true
  data.history = [quick,deep]
  const {page,action,close} = await open(browser,{data})
  assert.doesNotMatch(await page.locator('main').innerText(),/Cooking/)
  assert.match(await page.locator('.evidence').innerText(),/Follow instructions/)
  await action('record').click()
  await page.getByText('Deep answer checks').waitFor()
  await page.keyboard.press('Escape')
  await action('test').click()
  await action('cancel').waitFor()
  await page.evaluate(run=>{window.stage={stage:'complete',run}},checked())
  await page.getByRole('heading',{name:'More to check'}).waitFor()
  await page.getByText('See the earlier failure').click()
  await page.getByText('Deep answer checks').waitFor()
  await close()
})
