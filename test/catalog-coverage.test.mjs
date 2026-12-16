import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { review } from '../tools/catalog/history.mjs'
import { github, hub, scanBudget, transport } from '../tools/catalog/network.mjs'
import { collect } from '../tools/catalog/signals.mjs'

const sha = 'a'.repeat(40)
const file = { source: 'model.gguf', bytes: 120, sha256: 'b'.repeat(64) }
const model = { repo: 'pack/model', source: 'author/base', revision: sha, files: [file] }
const guide = 'https://docs.vllm.ai/guide'
const listing = 'https://huggingface.co/' + model.repo + '/tree/' + sha
const data = {
  models: [model],
  families: [
    { source: model.source, links: [{ url: guide }, { url: listing + '#files' }] },
    { source: 'author/other', links: [{ url: 'https://aider.chat/docs' }] },
  ],
  tools: Array.from({ length: 9 }, (_, i) => ({
    id: 'site' + i, repo: null,
    links: Array.from({ length: 16 }, (_, j) => ({ url: 'https://aider.chat/' + i + '/' + j })),
  })),
}
const first = '2026-04-19T10:00:00.000Z'
const second = '2026-04-20T10:00:00.000Z'
const meta = id => ({ id, sha, private: false, disabled: false, gated: false, likes: 20,
  downloads: 100, tags: ['gguf'], pipeline_tag: 'text-generation' })

test('a partial page cannot present an older CLI release as the latest version', async () => {
  const repo = 'QwenLM/qwen-code'
  const link = github + repo + '/releases'
  const previous = { schema: 1, last: { ['release/' + repo]: 'v1.0.2 (2)' }, changes: {}, seen: [], pending: [] }
  const catalog = { ...data, tools: [{ id: 'cli', repo, links: [{ url: guide }] }] }
  for (const reply of [{ status: 206 }, { headers: { 'Content-Range': 'items 1-1/2' } }, { status: 202 }]) {
    const { request } = transport({ send: async url => {
      assert.equal(url, link + '?per_page=12')
      return Response.json([{ id: 1, url: link + '/1', tag_name: 'v1.0.1',
        draft: false, prerelease: false, published_at: first.replace('.000Z', 'Z') }], reply)
    } })
    const report = await collect(catalog, {
      page: async () => new Headers(),
      request: async url => {
        if (url === github + repo)
          return { full_name: repo, archived: false, private: false, disabled: false, stargazers_count: 53 }
        if (url.startsWith(link)) return request(url)
        if (url.startsWith(hub + '?')) return [meta(model.repo)]
        return { ...meta(url.slice(hub.length + 1).split('?')[0].split('/revision/')[0]),
          siblings: [{ rfilename: file.source, size: file.bytes, lfs: { size: file.bytes, sha256: file.sha256 } }] }
      },
    }, { start: second, state: previous })
    assert.deepEqual(report.stars, { [repo]: 53 })
    assert.deepEqual(report.issues, ['CLI release ' + repo + ' — Incomplete response'])
    const result = review(previous, report, false)
    assert.equal(result.state.last['release/' + repo], 'v1.0.2 (2)')
    assert.deepEqual(result.changed, [])
  }
})

// 146 documentation links, one distinct pin listing, four model calls and six discovery calls.
// With both retries and two redirects per link, all but one page fit in 450 requests.
async function scan(start, state, eligible = 5, catalog = data) {
  const heads = new Set()
  const lookups = []
  let calls = 0
  const send = async (url, { method, signal }) => {
    calls++
    if (method === 'HEAD') {
      if (!heads.has(url)) {
        heads.add(url)
        if (url === guide) return new Response(null, { status: 429, headers: { 'retry-after': '1' } })
        if (url === listing) return delay(500, null, { signal })
      }
      if (!url.endsWith('/hop/hop'))
        return new Response(null, { status: 302, headers: { location: url + '/hop' } })
      return new Response(null, { headers: { 'last-modified': 'Wed, 01 Apr 2026 12:00:00 GMT' } })
    }
    if (url.startsWith(hub + '?'))
      return Response.json(Array.from({ length: eligible }, (_, i) => meta('pack/test' + i)))
    const [id, revision] = url.slice(hub.length + 1).split('?')[0].split('/revision/')
    if (revision && id !== model.repo) lookups.push(id)
    const valid = id === model.repo || id === 'pack/test5'
    const siblings = valid ? [{ rfilename: file.source, size: file.bytes,
      lfs: { size: file.bytes, sha256: file.sha256 } }] : []
    return Response.json({ ...meta(id), siblings })
  }
  const network = transport({ send, pause: async () => {}, timeout: 5 })
  const report = await collect(catalog, network, { start, state })
  return { report, heads, calls, lookups }
}

test('both retries and all redirects still fit, with a dated comparison kept for the skipped page', async () => {
  const today = await scan(first)
  const { report, calls, heads } = today
  assert.equal(calls, scanBudget)
  assert.equal(report.stats.maxRequests, calls)
  assert.equal(report.stats.verified, 1)
  assert.equal(report.stats.links, 147)
  assert.equal(report.stats.skippedLinks, 1)
  assert.ok(heads.has(listing))
  assert.ok(heads.has(guide))
  assert.equal(report.issues.filter(s => s.includes('No GGUF')).length, 5)
  assert.equal(report.issues.length, 6)
  assert.deepEqual(report.candidates, [])
  const skipped = Object.keys(report.watches).filter(key => report.watches[key].value === null)
  assert.equal(skipped.length, 1)
  const [key] = skipped
  assert.match(key, /^page\//)
  const previous = review(undefined, report, false).state
  previous.last[key] = '2026-04-01T12:00:00.000Z'
  previous.changes[key] = '2026-03-20T12:00:00.000Z'
  const notice = review(previous, report, true)
  assert.match(notice.body, /skipped.*450-request limit/)
  assert.match(notice.body, /changed from 2026-03-20.*to 2026-04-01/)
  assert.deepEqual(notice.state, previous)
  const retry = await scan('2026-04-19T23:59:59.000Z', previous)
  assert.deepEqual(retry.heads, heads)
  const tomorrow = await scan(second, notice.state)
  assert.equal(tomorrow.report.watches[key].value, previous.last[key])
  assert.equal(tomorrow.calls, scanBudget)
  assert.equal(heads.union(tomorrow.heads).size, 147 * 3)
  assert.deepEqual(review(notice.state, tomorrow.report, true).state.changes, previous.changes)
})

test('failed candidates neither count as seen nor block later eligible rows indefinitely', async () => {
  const baseline = await scan(first, undefined, 6)
  assert.equal(baseline.lookups.length, 5)
  const previous = review(undefined, baseline.report, false).state
  assert.deepEqual(previous.seen, [])
  const next = await scan(second, previous, 6)
  assert.equal(next.lookups.length, 5)
  assert.deepEqual(next.report.candidates, ['pack/test5'])
  assert.deepEqual(review(previous, next.report, true).state.pending, ['pack/test5'])
})

test('a full review queue preserves older candidates and makes overflow visible until space opens', () => {
  const pending = Array.from({ length: 100 }, (_, n) => 'pack/pending' + n)
  const previous = { schema: 1, last: {}, changes: {}, seen: pending, pending }
  const report = { watches: {}, issues: [], candidates: ['pack/extra'], indexed: [] }
  const full = review(previous, report, true)
  assert.deepEqual(full.state, previous)
  assert.match(full.body, /queue full.*could not be saved[\s\S]*pack\/extra/)
  const room = review(full.state, { ...report, indexed: [pending[0].toUpperCase()] }, true)
  assert.deepEqual(room.state.pending, [...pending.slice(1), 'pack/extra'])
  assert.doesNotMatch(room.body, /queue full/)
})

test('a long list of skipped links cannot hide candidates the reviewer would acknowledge', async () => {
  const pending = Array.from({ length: 100 }, (_, n) => 'pack/pending' + n)
  const prior = { schema: 1, last: {}, changes: {}, seen: pending, pending }
  const tools = Array.from({ length: 64 }, (_, i) => ({
    id: 'tool-with-platform-specific-guides-' + i, repo: null,
    links: Array.from({ length: 16 }, (_, j) => ({ url: 'https://aider.chat/' + i + '/' + j })),
  }))
  const { report, calls } = await scan(second, prior, 1, { ...data, tools })
  assert.ok(calls <= scanBudget)
  assert.ok(report.issues.join('\n').length > 60_000)
  assert.deepEqual(report.candidates, [])
  const notice = review(prior, report, true)
  assert.match(notice.body, /See the full list in the workflow log/)
  assert.ok(notice.body.includes(report.issues[0]))
  for (const id of pending) assert.ok(notice.body.includes('`' + id + '`'))
  assert.ok(notice.body.length <= 60_000)
  assert.deepEqual(notice.state.pending, pending)
})
