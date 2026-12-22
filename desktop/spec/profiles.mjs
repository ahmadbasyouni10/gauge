// Pass the output of the native simulate example. This tool never runs in the app.
import assert from 'node:assert/strict'
import { readFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, open } from './browser.mjs'

const [file, out, option] = process.argv.slice(2)
const record = option === '--record'
if (!file || !out || (option && !record)) throw Error('Use profiles.mjs profiles.json new-output-directory [--record]')
const data = JSON.parse(await readFile(new URL('recorded-splits.json',import.meta.url),'utf8'))
const profiles = JSON.parse(await readFile(file,'utf8'))
const viewport = {width: 1440, height: 1024}
await mkdir(out)
const browser = await launch()
try {
  for (const name of ['hot','nvidia-8','nvidia-24','amd','intel','cpu','apple-8','apple-128','low','missing','offline']) {
    const simulated = profiles[name]
    assert.equal(simulated.setup.runtimeId, 'simulation')
    assert.ok(simulated.setup.blocked)
    assert.deepEqual(simulated.history, [])
    const {page,close} = await open(browser, {data, simulated, motion:'no-preference'})
    await page.setViewportSize(viewport)
    await page.locator('#side [data-place=machine]').click()
    await page.keyboard.press('Control+Shift+d')
    const hot = record && name === 'hot'
    if (hot) await page.screencast.start({path:join(out,'motion.webm'),size:viewport,fps:60,quality:95})
    await page.locator('#tuning select').selectOption(name)
    await page.locator('[data-simulated=true]').waitFor()
    await page.evaluate(() => window.commands.length = 0)
    if (hot) {
      await page.waitForTimeout(4600)
      await page.screencast.stop()
    }
    for (const mode of ['live','preview']) {
      await page.locator('[data-mode='+mode+']').click()
      await page.locator('[data-simulated=true][data-live='+String(mode==='live')+']').waitFor()
      await page.waitForTimeout(450)
      await page.screenshot({path:join(out, name+'-'+mode+'.png'),fullPage:true})
      assert.match(await page.locator('.origin').textContent(), /Simulation only/)
      assert.equal(await page.locator('#apply').count(),0)
      assert.equal(await page.locator('.part').count(),simulated.machine.unified || !simulated.projection.gpu ? 1 : 2)
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    }
    assert.deepEqual(await page.evaluate(()=>window.commands.filter(c=>c.name!=='simulate')),[])
    await close()
    console.log(name)
  }
} finally {
  await browser.close()
}
