import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const readData = (name) => JSON.parse(readFileSync(new URL('../native/data/' + name, import.meta.url)))
const catalog = readData('families.json')
const { models } = readData('models.json')
const hosts = new Set([
  'arxiv.org',
  'blog.google',
  'github.com',
  'huggingface.co',
  'mistral.ai',
  'qwenlm.github.io',
  'www.apache.org',
])

function utc(value) {
  assert.match(value, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/)
  const date = new Date(value)
  assert.equal(date.toISOString(), value.includes('.') ? value : value.replace('Z', '.000Z'))
  return date.getTime()
}

function plain(value, limit) {
  assert.equal(typeof value, 'string')
  assert.ok(value.length > 0 && value.length <= limit, value)
  assert.equal(value, value.trim())
  assert.doesNotMatch(value, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>{}\[\]\x60*]|https?:\/\//u)
}

test('every indexed file points to exactly one original with the same license', () => {
  assert.deepEqual(Object.keys(catalog).sort(), ['asOf', 'families', 'schema'])
  assert.equal(catalog.schema, 1)
  const bySource = new Map(catalog.families.map((row) => [row.source, row]))
  assert.equal(bySource.size, catalog.families.length)
  assert.deepEqual(new Set(bySource.keys()), new Set(models.map((model) => model.source)))
  for (const model of models) {
    assert.equal(bySource.get(model.source).license, model.license, model.id)
  }
})

test('notes are plain text and each known release has a source by the review date', () => {
  const reviewed = utc(catalog.asOf)
  for (const row of catalog.families) {
    assert.deepEqual(Object.keys(row).sort(), [
      'caveat', 'license', 'links', 'purpose', 'released', 'source', 'terms', 'tools',
    ])
    assert.match(row.source, /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/)
    assert.match(row.license, /^[a-z0-9][a-z0-9.-]*$/)
    if (row.released !== null) {
      assert.ok(utc(row.released) <= reviewed, row.source)
      assert.ok(row.links.some(({ title }) => /release/i.test(title)), row.source)
    }
    for (const field of ['purpose', 'terms', 'tools', 'caveat']) plain(row[field], 210)
  }
})

test('each release day in the source notes links to the evidence shown in Explore', () => {
  const notes = readFileSync(new URL('../docs/research/model-sources.md', import.meta.url), 'utf8').split(/\r?\n/)
  for (const { source, released, links } of catalog.families) {
    if (released === null) continue
    const row = notes.find(line => line.startsWith('| [' + source + ']('))
    const day = released.slice(0, 10)
    assert.ok(links.some(({ title, url }) => /release/i.test(title) &&
      row?.includes('[' + day + '](' + url + ')')), source)
  }
})

test('references lead to the original model, published evidence and a discussion', () => {
  for (const { source, links } of catalog.families) {
    const card = 'https://huggingface.co/' + source
    assert.ok(Array.isArray(links) && links.length >= 2 && links.length <= 7, source)
    assert.equal(new Set(links.map(({ url }) => url)).size, links.length, source)
    assert.ok(links.some(({ url }) => url === card), source)
    assert.ok(links.some(({ title }) => /scores/i.test(title)), source)
    assert.ok(links.some(({ url }) => url.startsWith(card + '/discussions/')), source)
    for (const link of links) {
      assert.deepEqual(Object.keys(link).sort(), ['title', 'url'])
      plain(link.title, 55)
      const url = new URL(link.url)
      assert.equal(url.href, link.url)
      assert.ok(hosts.has(url.hostname), link.url)
      assert.match(link.url, /^https:\/\/[a-z.]+\/[A-Za-z0-9._/-]+(?:#[A-Za-z0-9._-]+)?$/)
    }
  }
})
