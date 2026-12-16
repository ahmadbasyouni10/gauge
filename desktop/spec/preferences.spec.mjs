import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browser } from './suite.mjs'
import { fixture, open } from './browser.mjs'

// Install the failure before the first application script, in a fresh page.
function restrictedStorage(reason) {
  return {
    async newPage(options) {
      const page = await browser.newPage(options)
      await page.addInitScript(name => {
        window.storageErrors = 0
        const fail = () => {
          window.storageErrors++
          throw new DOMException('Storage fixture', name)
        }
        if (name === 'SecurityError') {
          Object.defineProperty(window, 'localStorage', {get: fail})
        } else {
          // An older value must not override the latest choice after a failed save.
          localStorage.setItem('chatDepth', 'standard')
          Storage.prototype.setItem = fail
        }
      }, reason)
      return page
    },
  }
}

for (const reason of ['SecurityError', 'QuotaExceededError']) {
  test('Home and in-session choices survive a storage ' + reason, async t => {
    const data = fixture()
    data.history = []
    data.measured = 0
    Object.assign(data.setup, {last:null, installed:false, modelBytes:data.setup.model.files[0].bytes})
    const {page, action, close} = await open(restrictedStorage(reason), {data})
    t.after(close)
    await page.waitForFunction(() => window.commands.some(c => c.name === 'rendered' && c.args.ready))
    assert.equal(await action('test').innerText(), 'Download & test')
    assert(await action('test').isEnabled())
    await action('levels').click()
    await page.locator('dialog [data-value="deep"]').click()
    await action('levels').filter({hasText:'Deep'}).waitFor()
    const task = page.getByRole('combobox', {name:'What should the model do?'})
    await task.selectOption('json')
    await page.locator('.decision .kicker').filter({hasText:'JSON extraction'}).waitFor()
    await action('theme').click()
    await page.getByRole('button', {name:'Quiet', exact:true}).click()
    await action('reserve').check()
    await task.selectOption('chat')
    await action('levels').filter({hasText:'Deep'}).waitFor()
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light')
    assert.equal(await page.locator('[data-value="quiet"]').getAttribute('aria-pressed'), 'true')
    assert(await action('reserve').isChecked())
    assert(await page.evaluate(() => window.storageErrors > 0))
    const calls = await page.evaluate(() => window.commands)
    const choices = calls.filter(c => c.name === 'home').at(-1).args.choices
    assert.deepEqual([choices.level, choices.priority, choices.reserve], ['deep', 'quiet', true])
    assert.equal(calls.some(c => c.name === 'start'), false)
  })
}
