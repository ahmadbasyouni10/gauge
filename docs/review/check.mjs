// Run after build.mjs. Only the browser check needs desktop's Playwright.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build, inspectPng, inventory } from './build.mjs'
import { profiles } from './captures.mjs'
import { screens } from './states.mjs'

const [shots, simulations, output, samples] = process.argv.slice(2)
assert(shots && simulations && output && process.argv.length <= 6,
  'Use node docs/review/check.mjs <edge-shots-dir> <profiles-dir> <gallery-dir> [new-sample-dir]')
const { entries, labels, extras, files } = inventory()
const index = resolve(output, 'index.html')
const captures = resolve(output, 'captures')
const pngs = [...files].map(name => name + '.png').sort()
assert.deepEqual(readdirSync(captures).sort(), pngs)
assert.deepEqual(readdirSync(output).sort(), ['Inter-LICENSE.txt', 'captures', 'index.html'])
assert.doesNotMatch(readFileSync(index, 'utf8'), /(?:https?|file):\/\/|[a-z]:\\|\/(?:Users|home)\//i)

const stamps = {}
for (const file of files) {
  const original = join(profiles.has(file) ? simulations : shots, file + '.png')
  assert(readFileSync(join(captures, file + '.png')).equals(readFileSync(original)), file)
  // Use integer milliseconds. Node rounds the Date on floating-point stats.
  stamps[file] = lstatSync(original, { bigint: true }).mtime.toISOString()
}
const targets = entries.flatMap(({ id, name, states }) => Object.entries(states).map(([key, state]) =>
  ({ path: id + '/' + key, name, title: labels[key], file: state.shot || state.shared,
    type: state.na ? 'Not applicable' : state.shared ? 'Shared' : 'Direct', note: state.na || state.note })))
for (const { id, title, file } of extras) {
  targets.push({ path: 'extra/' + file, name: entries.find(screen => screen.id === id).name, title, file, type: 'Extra capture' })
}

// Exercise the failure paths with real capture bytes. Leave inputs untouched.
const scratch = mkdtempSync(join(realpathSync(tmpdir()), 'Gauge review Δ '))
const partial = join(scratch, 'index.html')
const missing = join(scratch, 'missing')
const source = readFileSync(join(captures, 'first-run.png'))
assert.throws(() => inspectPng(source.subarray(0, -1)))
const corrupt = Buffer.from(source)
corrupt[corrupt.length >> 1] ^= 1
assert.throws(() => inspectPng(corrupt))
assert.throws(() => build(shots, simulations, output), /empty/)
assert.throws(() => build(scratch, simulations, missing), /first-run\.png/)
assert(!lstatSync(missing, { throwIfNoEntry: false }))
for (const mutate of [
  home => delete home.states.empty,
  home => home.states.cancelled.na = '',
  home => home.states.finished.shot = '../first-run',
  home => home.states.finished.shot = home.states.first.shot,
  home => home.states.first.shared = 'home',
  home => home.source = 'https:' + '//invalid',
]) {
  const copy = structuredClone(screens)
  mutate(copy[0])
  assert.throws(() => inventory(copy))
}

const require = createRequire(new URL('../../desktop/package.json', import.meta.url))
const { chromium } = require(process.env.GAUGE_PLAYWRIGHT || 'playwright')
const browser = await chromium.launch({
  channel: process.env.GAUGE_BROWSER || (process.platform === 'win32' ? 'msedge' : undefined),
  headless: true, args: ['--disable-gpu'],
})
try {
  if (samples) mkdirSync(samples)
  const page = await browser.newPage({ offline: true, reducedMotion: 'reduce', viewport: { width: 1220, height: 820 } })
  const local = pathToFileURL(index).href
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (!request.url().startsWith('file:')) errors.push('External request')
  })
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
  page.setDefaultTimeout(4000)
  const shot = async name => {
    if (samples) await page.screenshot({path: join(samples, name + '.png'), fullPage: true})
  }
  const key = value => page.keyboard.press(value)
  const focus = selector => page.locator(selector).evaluate(el => el === document.activeElement)
  const view = async hash => {
    const target = targets.find(item => item.path === hash)
    assert(target, hash)
    await page.waitForFunction(({ path, file, name, title }) => location.hash === '#' + path &&
      document.querySelector('#screen').ariaLabel === name && document.querySelector('#title').textContent === title &&
      (file ? document.querySelector('#stage img')?.getAttribute('src') === 'captures/' + file + '.png' &&
        !document.querySelector('#zoom').disabled : document.querySelector('figure').hidden), target)
  }
  const visit = async hash => {
    await page.goto(local + '#' + hash)
    await view(hash)
    await page.evaluate(() => document.fonts.ready)
  }

  await visit('home/first')
  await shot('first-run')
  assert.equal(await page.getByRole('radio', { name: 'First run Direct', checked: true }).count(), 1)
  await key('Tab')
  assert(await focus('#find'))
  await key('Enter')
  assert(await focus('#filter'))
  assert.equal(await page.getByRole('link').count(), entries.length)
  await page.keyboard.type('not a screen name')
  assert.equal(await page.getByRole('link').count(), 0)
  await page.locator('#filter').fill('inspect memory')
  assert.equal(await page.getByRole('link').count(), 2)
  await key('ArrowDown')
  assert(await focus('#results li:first-child a'))
  await key('Enter')
  await view('inspect-memory-with-model/first')
  assert(await focus('#find'))
  await page.getByRole('radio', { checked: true }).focus()
  await key('ArrowDown')
  await view('inspect-memory-with-model/loading')
  assert(await focus('#states input:checked'))
  assert(await page.locator('#states label:has(:checked)').evaluate(el =>
    getComputedStyle(el).outlineStyle !== 'none'))
  await page.getByRole('button', { name: 'Next screen' }).press('Enter')
  await view('inspect-memory-live/loading')
  await page.goBack()
  await view('inspect-memory-with-model/loading')
  await page.goForward()
  await view('inspect-memory-live/loading')
  await shot('shared')
  await visit('inspect-memory-with-model/first')
  await shot('placement')
  await page.getByRole('button', { name: 'Full size' }).press('Enter')
  assert(await focus('#full [data-close]'))
  await key('Tab')
  assert(await focus('.pixels'))
  assert(await page.locator('.pixels img').evaluate(img =>
    img.offsetWidth === img.naturalWidth && img.offsetHeight === img.naturalHeight))
  await shot('full-size')
  await key('Escape')
  assert(await focus('#zoom'))

  await page.getByRole('button', { name: 'Extra captures' }).press('Enter')
  assert.equal(await page.getByRole('link').count(), extras.length)
  await page.locator('#filter').fill('amd-live.png')
  await key('Enter')
  await view('extra/amd-live')
  assert.match(await page.locator('#origin').textContent(), /Developer simulation/)
  await shot('profile')
  await page.getByRole('button', { name: 'Next extra capture' }).press('Enter')
  await view('extra/amd-preview')
  await page.getByRole('button', {name: 'Find a screen'}).press('Enter')
  await page.locator('#filter').fill('home/cancelled')
  await key('Enter')
  await view('home/cancelled')
  assert.equal(await page.getByRole('img').count(), 0)
  await shot('unreachable')

  // Every route must show its own context, origin and source timestamp, with
  // no residual image, caption or action on an unreachable state.
  async function sweep(cases) {
    const descriptions = Object.fromEntries(entries.map(({ name, job, source, freshness }) => [name, { job, source, freshness }]))
    await page.evaluate(async ({ cases, stamps, profiles, descriptions }) => {
      const $ = selector => document.querySelector(selector)
      for (const item of cases) {
        const check = (ok, label) => { if (!ok) throw Error(item.path + ' · ' + label) }
        if (location.hash !== '#' + item.path) {
          const changed = new Promise(resolve => window.addEventListener('hashchange', resolve, { once: true }))
          location.hash = item.path
          await changed
        }
        check($('#screen').ariaLabel === item.name && $('#title').textContent === item.title, 'wrong view')
        check($('#kind').textContent === item.type && $('#note').textContent.includes(item.note || ''), 'wrong evidence')
        for (const [id, copy] of Object.entries(descriptions[item.name])) check($('#' + id).textContent === copy, id)
        const img = $('#stage img')
        if (!item.file) {
          check(!img && $('figure').hidden && $('#zoom').hidden, 'unexpected capture')
        } else {
          check(img && img.alt && img.getAttribute('src') === 'captures/' + item.file + '.png', 'wrong image')
          await img.decode()
          check(img.naturalWidth && img.naturalHeight && !$('#zoom').hidden, 'bad PNG')
          check($('time').dateTime === stamps[item.file], 'wrong date')
          const origin = $('#origin')
          const simulated = profiles.includes(item.file) || ['simulation','tuning-380','tuning-1220'].includes(item.file)
          check(origin.innerText === (simulated ? 'Developer simulation' : 'Test data') + ' · Edge test build', 'wrong origin')
          check(origin.getBoundingClientRect().bottom <= img.getBoundingClientRect().top, 'origin after image')
        }
        check(document.documentElement.scrollWidth <= innerWidth, 'horizontal overflow')
        if (innerWidth === 1220) check(document.documentElement.scrollHeight <= innerHeight, 'desktop overflow')
        for (const control of document.querySelectorAll('button,select,label')) {
          if (control.offsetWidth) check(control.offsetWidth >= 44 && control.offsetHeight >= 44, 'small control')
        }
      }
    }, { cases, stamps, profiles: [...profiles.keys()], descriptions })
  }
  await sweep(targets)
  await page.setViewportSize({ width: 320, height: 640 })
  await visit('inspect-memory-with-model/offline')
  await shot('narrow')
  await page.getByRole('combobox', { name: 'Screen state' }).selectOption('error')
  await view('inspect-memory-with-model/error')
  await sweep(targets)
  await page.setViewportSize({ width: 610, height: 410 })
  await page.emulateMedia({ forcedColors: 'active' })
  await visit('home/first')
  await page.locator('#find').press('Enter')
  await shot('high-contrast')
  await key('Escape')
  assert(await focus('#find'))
  await page.goto(local + '#../stale')
  await page.getByRole('heading', { name: 'View unavailable' }).waitFor()
  assert.equal(await page.getByRole('img').count(), 0)
  await page.locator('#home').click()
  await view('home/first')
  assert.deepEqual(errors, [])

  copyFileSync(index, partial)
  await page.goto(pathToFileURL(partial).href)
  await page.getByRole('alert').waitFor()
  assert.equal(await page.getByRole('img').count(), 0)
  assert(await page.locator('#zoom').isHidden())
  console.log('Verified %d local PNGs across %d routes at desktop and narrow widths.', files.size, targets.length)
} finally {
  await browser.close()
  if (lstatSync(partial, { throwIfNoEntry: false })) unlinkSync(partial)
  rmdirSync(scratch)
}
