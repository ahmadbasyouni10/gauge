import assert from 'node:assert/strict'
import test from 'node:test'
import { checkProviders } from '../server/check-providers.mjs'
import { discoverFeed } from '../server/feeds.mjs'
import { checkRevisions } from '../server/revisions.mjs'

const flag = ['--use-github-token']
const env = { GITHUB_TOKEN: 'fixture-only' }
const date = '2026-12-15T11:00:00Z'
const model = {
  id: 'test/model', private: false, sha: 'a'.repeat(40), lastModified: date,
  pipeline_tag: 'text-generation', tags: ['gguf'],
}

function metadata(url) {
  if (url.pathname === '/api/models') return Response.json([model])
  if (url.pathname === '/api/models/test/model') return Response.json(model)
  if (url.pathname === '/search/repositories') {
    const id = url.searchParams.get('q').includes('coding agent') ? 'test/agent' : 'test/engine'
    return Response.json({ items: [{ full_name: id, description: 'A coding agent.' }] })
  }
  return Response.json({ full_name: url.pathname.slice(7), private: false, pushed_at: date })
}

function offline(t, send = metadata) {
  const output = []
  for (const method of ['log', 'error']) t.mock.method(console, method, (...args) => output.push(...args))
  const calls = []
  t.mock.method(globalThis, 'fetch', (url, options) => {
    calls.push({ url, options })
    return send(url)
  })
  t.after(() => assert.doesNotMatch(output.join(' '), /fixture-only/))
  return calls
}

test('only opted-in GitHub requests receive authorization, isolated from the dashboard', async (t) => {
  const calls = offline(t)
  assert.equal(await checkProviders(flag, env), 0)
  assert.equal(calls.length, 6)
  const kind = 'harnesses'
  const page = await discoverFeed({ kind, sort: 'popular', ...env })
  assert.equal(page.cached, false)
  await checkRevisions({ items: [{ kind, id: page.items[0].id }], ...env })
  assert.equal(calls.length, 8)
  assert.equal(await checkProviders([], env), 0)
  assert.equal(calls.length, 14)
  for (const [index, { url, options }] of calls.entries()) {
    const authorized = index >= 2 && index < 6
    if (index < 2) assert.equal(url.origin, 'https://huggingface.co')
    if (authorized) assert.equal(url.origin, 'https://api.github.com')
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    const authorization = new Headers(options.headers).get('authorization')
    assert.equal(authorization, authorized ? 'Bearer fixture-only' : null)
    assert.doesNotMatch(url.href, /fixture-only/)
  }
})

test('missing credentials and unexpected arguments fail before a request', async (t) => {
  const calls = offline(t)
  assert.equal(await checkProviders(flag, {}), 1)
  assert.equal(await checkProviders([...flag, env.GITHUB_TOKEN], env), 1)
  assert.equal(calls.length, 0)
})

function clock(t) {
  let now = Date.parse(date)
  const waits = []
  t.mock.method(Date, 'now', () => now)
  function pause(ms) {
    waits.push(ms)
    now += ms
  }
  return { waits, pause }
}

test('a short GitHub search reset gets one retry after the deadline', async (t) => {
  const { waits, pause } = clock(t)
  const reset = Date.now() + 13_000
  const calls = offline(t, (url) => {
    if (url.pathname === '/search/repositories' && Date.now() < reset)
      return new Response(null, {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset / 1000) },
      })
    return metadata(url)
  })
  assert.equal(await checkProviders(flag, env, pause), 0)
  assert.deepEqual(waits, [14_000])
  assert.equal(calls.length, 7)
  assert.equal(calls[2].url.href, calls[3].url.href)
  assert.equal(calls[3].options.headers.Authorization, 'Bearer fixture-only')
})

test('persistent or long limits fail without extra attempts or an anonymous fallback', async (t) => {
  const { waits, pause } = clock(t)
  let after = '5'
  const calls = offline(t, (url) => url.origin === 'https://api.github.com'
    ? new Response(env.GITHUB_TOKEN, { status: 429, headers: { 'retry-after': after } })
    : metadata(url))
  assert.equal(await checkProviders(flag, env, pause), 1)
  after = '600'
  assert.equal(await checkProviders(flag, env, pause), 1)
  assert.deepEqual(waits, [6000])
  const searches = calls.filter(({ url }) => url.pathname === '/search/repositories')
  assert.equal(searches.length, 3)
  for (const { options } of searches) assert.equal(options.headers.Authorization, 'Bearer fixture-only')
})

test('redirects and transport errors fail without exposing upstream details', async (t) => {
  const calls = offline(t, (url) => {
    if (url.pathname === '/repos/test/agent') return Response.redirect('https://example.invalid/fixture-only')
    if (url.pathname === '/repos/test/engine') throw Error(env.GITHUB_TOKEN)
    return metadata(url)
  })
  assert.equal(await checkProviders(flag, env), 1)
  assert.equal(calls.length, 6)
})
