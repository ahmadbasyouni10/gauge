import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { launch } from './browser.mjs'

test('the contributor demo opens every page and plays a saved test back', async t => {
  const port = 4391
  const server = spawn(process.execPath,[fileURLToPath(new URL('../demo/serve.mjs',import.meta.url))],{env:{...process.env,PORT:String(port)}})
  t.after(() => server.kill())
  await once(server.stdout,'data')
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({viewport:{width:1220,height:820},reducedMotion:'reduce'})
  const errors = []
  page.on('pageerror',e => errors.push(e.message))
  await page.goto(`http://localhost:${port}`)
  await page.locator('.decision').waitFor()
  for (const place of ['board','coding','machine','explore']) {
    await page.locator(`#side [data-place=${place}]`).click()
    await page.waitForFunction(place => document.querySelector(`#side [data-place=${place}]`).getAttribute('aria-current') === 'page',place)
  }
  // Each model brings its own memory split, not only its own name.
  await page.locator('#side [data-place=machine]').click()
  await page.locator('#preview-file').selectOption('q35-9')
  await page.getByText('33 of 33 layers on the GPU').waitFor()
  await page.locator('#side [data-place=explore]').click()
  await page.locator('.catalog-row',{hasText:'tokens/s'}).first().click()
  await page.locator('#sheet button',{hasText:/Set up .* again/}).click()
  await page.locator('.offer button',{hasText:'Test again'}).click()
  await page.locator('.verdict').waitFor({timeout:15000})
  await page.goto(`http://localhost:${port}/?computer=apple-8`)
  await page.getByText('This computer doesn’t report GPU use, temperature or power.').waitFor()
  assert.deepEqual(errors,[])
})
