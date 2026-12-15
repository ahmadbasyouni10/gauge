import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const root = resolve(import.meta.dirname, '../..')
const require = createRequire(resolve(root, 'desktop/package.json'))
const { chromium } = require(process.env.GAUGE_PLAYWRIGHT || 'playwright')
const samples = resolve(import.meta.dirname, '.review')
const guide = pathToFileURL(resolve(root,'Inside-Will-It-Cook.html')).href
mkdirSync(samples, { recursive:true })
const browser = await chromium.launch({
  channel: process.env.GAUGE_BROWSER || (process.platform === 'win32' ? 'msedge' : undefined),
  headless: true, args: ['--disable-gpu']
})
const failures = []

async function inspect(width, height, thorough) {
  const page = await browser.newPage({ viewport: {width,height}, offline:true, reducedMotion:'reduce' })
  page.setDefaultTimeout(4000)
  page.on('pageerror', error => failures.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error') failures.push(message.text().slice(0,250))
  })
  page.on('request', req => {
    if (/^https?:/.test(req.url())) failures.push(req.url())
  })
  const check = async (name, capture = false) => {
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    if (wide) failures.push(name+' overflow '+width)
    if (capture) await page.screenshot({ path:resolve(samples,`${width}-${name}.png`), fullPage:true })
    assert.equal(await page.locator('article h2').count(),1,name)
    assert.equal(await page.locator('nav [aria-current]').count(),1,name)
  }
  const visit = async route => {
    const anchor = page.locator(`a[href="#${route}"]`).first()
    await anchor.click()
    await page.waitForURL(guide+'#'+route)
    await page.waitForFunction(() => document.activeElement.matches('#reading, #content') || window.location.hash === '#content')
  }

  await page.goto(guide)
  await page.evaluate(()=>document.fonts.ready)
  assert.deepEqual(failures,[])
  await check('system',true)
  assert.equal(await page.locator('.node').count(),9)
  assert(await page.locator('.map').evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight),`Map is clipped at ${width}×${height}`)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  assert(await page.locator('#content').evaluate(el=>el===document.activeElement))
  await visit('system/2')
  await check('plan',true)
  await page.locator('.method summary').click()
  assert.equal(await page.locator('.method pre').count(),4)
  await check('ranking',thorough)

  if (thorough) {
    for (let i=0; i<9; i++) {
      await visit('system/'+i)
      await check('module-'+i)
      const code = await page.locator('.inspect pre').allTextContents()
      assert(code.length > 0 && code.every(text => text.trim().length > 0))
      assert.equal(await page.locator('.source a[href*="#L"]').count(),code.length)
    }
    for (const flow of ['test','sensor','cli']) {
      await visit(flow+'/0')
      await check(flow,true)
      const count = Number((await page.locator('.pager .muted').innerText()).split(' ').at(-1))
      for (let index=1;index<count;index++) {
        await page.keyboard.press('ArrowRight')
        await page.waitForURL(guide+'#'+flow+'/'+index)
        await page.waitForFunction(i=>document.querySelector('.pager .muted').textContent.startsWith(i+' of'),index+1)
        await check(flow+'-'+index, index===count-1)
      }
      await page.keyboard.press('ArrowLeft')
      await page.waitForURL(guide+'#'+flow+'/'+(count-2))
      await visit('system')
    }

    await visit('concepts')
    await check('tokens',true)
    const result = page.locator('#result')
    assert.match(await result.textContent(),/3 tokens/)
    await page.locator('#line').fill('returnscore;')
    assert.match(await result.textContent(),/4 tokens/)
    await page.locator('#line').fill('ƥش🌐</span><script>throw 1</script>')
    assert.equal(await page.locator('#result script').count(),0)
    for (const id of ['attention','cache','quant','experts','offload','timing','harnesses']) {
      await visit('concepts/'+id)
      await check(id,true)
      const ranges = page.locator('input[type=range]')
      for (const input of await ranges.all()) {
        await input.press('Home')
        const low = await result.innerHTML()
        await input.press('End')
        assert.notEqual(await result.innerHTML(),low,id+' slider')
      }
      for (const input of await page.locator('select').all()) {
        const initial = await result.innerHTML()
        await input.selectOption({index:1})
        assert.notEqual(await result.innerHTML(),initial,id+' menu')
        await input.selectOption({index:0})
      }
      await check(id+'-edited')
    }
    for (const [model,client,solves] of [[0,0,0],[0,1,0],[1,0,6],[1,1,5]]) {
      await page.locator('#model').selectOption({index:model})
      await page.locator('#client').selectOption({index:client})
      assert.match(await page.locator('.metric').innerText(),new RegExp(`^${solves} / 10`))
      await page.locator('#result summary').click()
      await check(`patch-${model}-${client}`,model===0&&client===0)
    }
    await visit('concepts/timing')
    assert.match(await result.innerText(),/1,959\.6 ± 4\.44/)
    await page.locator('select').selectOption({index:3})
    assert.match(await result.innerText(),/1,662\.5 ± 47\.93/)
    await visit('review')
    for(let i=0;i<5;i++) {
      await visit('review/'+i)
      await check('edit-'+i)
    }
  }
  await page.locator('#theme').click()
  await visit('review')
  await check('review',true)
  await visit('system')
  await check('light',true)
  await page.close()
}

try {
  await inspect(1280,800,true)
  await inspect(380,830,true)
  await inspect(1024,640,false)
  await inspect(820,640,false)
  await inspect(320,667,false)
  await inspect(480,540,false)
} finally {
  await browser.close()
}
assert.deepEqual(failures,[])
