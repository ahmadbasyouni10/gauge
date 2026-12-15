import assert from 'node:assert/strict'
import { test, before, after } from 'node:test'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { launch, open } from './browser.mjs'
import { defaults, ranges } from '../dist/fluid.js'

let browser
before(async () => { browser = await launch() })
after(async () => { await browser?.close() })

async function mount(page, profile) {
  await page.addStyleTag({url:'/tuning.css'})
  await page.evaluate(async name => {
    const {tuningPanel, Tuner} = await import('/tuning.js')
    const {defaults} = await import('/fluid.js')
    const main = document.querySelector('main')
    const root = document.querySelector('#tuning') || document.createElement('aside')
    root.id = 'tuning'
    root.hidden = false
    main.after(root)
    window.events = []
    root.innerHTML = tuningPanel(defaults, name)
    window.tuner = new Tuner(root, settings => window.events.push(settings),
      profile => window.events.push(profile), () => window.events.push('close'))
  }, profile)
}

test('motion changes reach the solver callback at native input time and reset together', async () => {
  const {page, close} = await open(browser)
  await mount(page,'')
  const strip = page.locator('#tuning')
  const changed = {...defaults}
  for (const [key, [min,max,step]] of Object.entries(ranges)) {
    const input = strip.locator(`input[name="${key}"]`)
    assert.deepEqual(await input.evaluate(e => [+e.min,+e.max,+e.step,e.valueAsNumber]), [min,max,step,defaults[key]])
    assert(await input.getAttribute('aria-describedby'))
    const before = await input.boundingBox()
    await input.press('End')
    changed[key] = max
    assert.deepEqual(await page.evaluate(() => window.events.at(-1)), changed)
    assert.equal(await input.evaluate(e => e.parentElement.querySelector('[data-number]').textContent), max.toFixed(2))
    assert.equal((await input.boundingBox()).width,before.width)
    await input.press('Home')
    changed[key] = min
    assert.deepEqual(await page.evaluate(() => window.events.at(-1)), changed)
  }
  await strip.getByRole('button', {name:'Reset motion'}).click()
  assert.deepEqual(await page.evaluate(() => window.events.at(-1)), defaults)
  await strip.getByRole('slider', {name:'Mass'}).press('Escape')
  await strip.getByRole('button', {name:'Close motion controls'}).click()
  assert.deepEqual(await page.evaluate(() => window.events.slice(-2)), ['close','close'])
  const count = await page.evaluate(() => { window.tuner.dispose(); return window.events.length })
  await strip.getByRole('slider', {name:'Mass'}).press('End')
  await strip.getByRole('combobox').selectOption('hot')
  await strip.getByRole('button', {name:'Reset motion'}).click()
  assert.equal(await page.evaluate(() => window.events.length), count)
  await close()
})

test('a simulation is labeled, cannot launch a job and remains in flow on small windows', async () => {
  const {page, close} = await open(browser)
  await mount(page,'hot')
  const strip = page.locator('#tuning')
  const select = strip.getByRole('combobox', {name:'Computer'})
  assert.equal(await select.inputValue(),'hot')
  assert.match(await strip.innerText(), /Simulation only/)
  assert.match(await strip.innerText(), /Reduced motion is on/)
  await page.emulateMedia({reducedMotion:'no-preference'})
  assert.doesNotMatch(await strip.innerText(), /Reduced motion is on/)
  const profiles = ['apple-8','apple-128','amd','cpu','missing','low','offline','hot','']
  for (const name of profiles) await select.selectOption(name)
  assert.deepEqual(await page.evaluate(() => window.events), profiles)
  assert.equal(await page.evaluate(() => window.commands.some(c => c.name === 'start')), false)
  await select.selectOption('apple-128')
  for (const width of [1440,1220,1081,840,610,480,380,320]) {
    await page.setViewportSize({width, height:720})
    const result = await strip.evaluate(node => ({
      fits: document.documentElement.scrollWidth <= innerWidth,
      clears: node.getBoundingClientRect().top >= document.querySelector('main').getBoundingClientRect().bottom,
      targets: [...node.querySelectorAll('select,input,button')].every(e => e.offsetHeight >= 44),
    }))
    assert.deepEqual(result,{fits:true, clears:true, targets:true},`${width}px`)
    if (process.env.GAUGE_SHOTS && [1220,380].includes(width)) {
      await mkdir(process.env.GAUGE_SHOTS, {recursive:true})
      await strip.screenshot({path:resolve(process.env.GAUGE_SHOTS,`tuning-${width}.png`)})
    }
  }
  await page.evaluate(() => window.tuner.dispose())
  await close()
})
