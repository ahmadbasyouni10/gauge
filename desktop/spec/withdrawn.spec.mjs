import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, open } from './browser.mjs'
import { browser } from './suite.mjs'

const GiB = 1024**3

async function poll(page, changes) {
  const stamp = await page.evaluate(changes=>{
    const m = window.data.machine
    Object.assign(m,changes)
    m.at += 2000
    return new Date(m.at).toISOString()
  },changes)
  await page.clock.fastForward(2001)
  assert.equal(await page.locator('#sample').getAttribute('datetime'),stamp)
}

async function blocked(page, heading, reason) {
  assert.equal(await page.locator('[data-action=test],[data-action=chat],[data-action=xray]').count(),0)
  assert.equal(await page.locator('.decision .kicker span').first().textContent(),heading)
  assert.match(await page.locator('#offer-reason').innerText(),reason)
  assert.match(await page.locator('.decision .primary').getAttribute('aria-describedby'),/offer-reason/)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
}

async function retry(page, button, expected) {
  const requests = () => page.evaluate(()=>window.commands.filter(c=>c.name==='home'||c.name==='start').map(c=>c.name))
  assert.deepEqual(await requests(),['home'])
  await button.press('Enter')
  const test = page.locator('.decision [data-action=test]')
  await test.waitFor()
  assert.equal(await test.innerText(),expected)
  assert.deepEqual(await requests(),['home','home'])
}

for (const [cause,heading,reason] of [
  ['card','Graphics check failed',/The selected graphics card was unavailable at the last check\. Your processor may be slower\./],
  ['driver','Graphics check failed',/last check.*couldn’t confirm the graphics card was ready for this test.*slower on your processor/],
  ['disk','Disk space was low',/Allow 5\.4\sGiB of free disk space\. The last check was 1 byte short\./],
  ['disk-full','Disk space was low',/Allow 5\.4\sGiB of free disk space\. The last check was about 5\.4\sGiB short\./],
  ['disk-unknown','Free disk space was unknown',/could not check free disk space\. No download has started\./],
  ['memory','System memory was low',/2\.9\sGiB of system memory.*1\.0\sGiB was free at the last check\. Close other apps if needed/],
  ['reading','Free memory was unknown',/last check.*couldn’t read free system memory.*system monitor/],
]) {
  test('Home keeps the failed '+cause+' check separate from a recovered reading', async t=>{
    const data = fixture()
    const {setup:s,machine:m} = data
    const [card,other] = m.gpus
    const graphics = cause==='card' || cause==='driver'
    const download = cause.startsWith('disk')
    if (download) {
      s.installed = false
      s.modelBytes = s.model.files[0].bytes
      s.diskNeeded += s.modelBytes
      m.diskAvailable = s.diskNeeded
    }
    const failure = {
      card:{gpus:[other]}, driver:{gpus:[{...card,driver:'changed'},other]},
      disk:{diskAvailable:s.diskNeeded-1}, 'disk-full':{diskAvailable:0}, 'disk-unknown':{diskAvailable:null},
      memory:{ramAvailable:GiB}, reading:{ramAvailable:null},
    }[cause]
    const {page,action,capture,close} = await open(browser,{data,manualClock:true})
    t.after(close)
    if (cause!=='card') await page.setViewportSize({width:320,height:640})
    const offer = download ? 'Download & test' : 'Test this model'
    assert.equal(await action('test').innerText(),offer)
    await action('test').focus()
    await poll(page,failure)
    const message = await page.locator('#offer-reason').textContent()
    await blocked(page,heading,reason)
    assert.equal(await page.locator('#announce').textContent(),message)
    if (graphics) assert.equal(await page.locator('#degrees').innerText(),'Unavailable')
    if (cause==='card'||cause==='disk') await capture('withdrawn-'+cause)

    await poll(page,{gpus:m.gpus,ramAvailable:m.ramAvailable,diskAvailable:20*GiB})
    await blocked(page,heading,reason)
    assert.equal(await page.locator('#offer-reason').textContent(),message)
    assert.equal(await page.locator('#degrees').innerText(),'46 °C')
    assert.match(await page.locator('#in-use').innerText(),/1\.1 of 12\.0\sGiB used/)
    assert.equal(await action('refresh').innerText(),graphics?'Retry graphics':'Check again')
    assert.ok(await action('refresh').evaluate(el=>{
      const box=el.getBoundingClientRect()
      return box.top>=0 && box.bottom<=innerHeight
    }))
    await capture('recovered-'+cause)
    await action('setup').press('Enter')
    assert.equal(await page.locator('#setup-reason').textContent(),message)
    assert.equal(await action('xray').count(),0)
    await page.keyboard.press('Escape')
    await retry(page,action('refresh'),offer)
  })
}

test('a withdrawn test keeps its reason above the focused retry at high zoom',async t=>{
  const {page,action,capture,close} = await open(browser,{manualClock:true})
  t.after(close)
  await page.setViewportSize({width:240,height:270})
  const test = action('test')
  for (let i=0;i<12 && !await test.evaluate(el=>el===document.activeElement);i++) {
    await page.keyboard.press('Tab')
  }
  assert(await test.evaluate(el=>el===document.activeElement))
  await poll(page,{ramAvailable:4*GiB})
  await poll(page,{diskAvailable:3*1024**2})
  await blocked(page,'Disk space was low',/61\sMiB short/)
  const reason = await page.locator('#offer-reason').boundingBox()
  assert.ok(reason.y>=0)
  assert.ok(await action('refresh').evaluate(el=>el===document.activeElement && el.getBoundingClientRect().bottom<=innerHeight))
  await capture('withdrawn-disk-zoom')
  await poll(page,{diskAvailable:20*GiB,ramAvailable:12*GiB})
  await retry(page,action('refresh'),'Test this model')
})

test('Setup details keeps the failed graphics memory check by the focused retry',async t=>{
  const data = fixture()
  const [card,other] = data.machine.gpus
  const free = data.setup.gpuNeeded + data.setup.reserveGpu - 1
  const {page,action,capture,close} = await open(browser,{data,manualClock:true})
  t.after(close)
  await page.setViewportSize({width:320,height:540})
  await action('setup').press('Enter')
  await action('xray').focus()
  const sheet = page.getByRole('dialog')
  const check = sheet.getByRole('button',{name:'Check again'})
  for (const recovered of [false,true]) {
    await poll(page,{gpus:recovered?data.machine.gpus:[{...card,free,used:card.total-free},other]})
    await blocked(page,'Graphics memory was low',/6\.4\sGiB of graphics memory.*The last check was 1 byte short\. Close other apps if needed/)
    const message = await page.locator('#offer-reason').textContent()
    assert.equal(await sheet.locator('#setup-reason').textContent(),message)
    assert.equal(await sheet.locator('#xray-note').textContent(),message)
    assert.equal(await check.getAttribute('aria-describedby'),'xray-note')
    assert.ok(await check.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().bottom<=innerHeight))
    assert.ok(await sheet.evaluate(el=>el.scrollWidth<=el.clientWidth))
  }
  await capture('recovered-setup')
  await retry(page,check,'Test this model')
})
