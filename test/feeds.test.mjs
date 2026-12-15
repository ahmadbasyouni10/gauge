import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import test from 'node:test'
import { discoverFeed } from '../server/feeds.mjs'

const model = {
  id: 'test/model-GGUF',
  sha: 'a'.repeat(40),
  private: false,
  gated: false,
  pipeline_tag: 'text-generation',
  tags: ['gguf', 'llama.cpp'],
  lastModified: '2026-12-09T10:05:17Z',
  likes: 0,
  downloads: 123,
}
const project = {
  full_name: 'test/agent',
  description: 'A local coding agent.',
  stargazers_count: 700,
  topics: ['coding-agent', 'terminal'],
  updated_at: '2026-12-09T10:05:17Z',
}
const models = { kind: 'models' }
const runtimes = { kind: 'runtimes' }
const harnesses = { kind: 'harnesses' }

test('invalid inputs fail before fetch', async (t) => {
  const fn = t.mock.method(globalThis, 'fetch', async () => Response.json([]))
  for (const input of [
    {},
    { kind: ['runtimes'] },
    { kind: 'constructor' },
    { ...models, sort: 'toString' },
    { ...harnesses, query: 'user:name' },
    { ...models, query: 'x'.repeat(81) },
    { ...models, query: '"\nfoo' },
  ]) {
    await assert.rejects(discoverFeed(input))
  }
  assert.equal(fn.mock.callCount(), 0)
})

test('requests anonymous, fixed-origin metadata and preserves provider order', async (t) => {
  const fn = t.mock.method(globalThis, 'fetch', async () =>
    Response.json([model, { ...model, id: 'org/z', likes: 5 }]),
  )
  for (const [sort, field] of [
    ['popular', 'downloads'],
    ['trending', 'trendingScore'],
    ['new', 'createdAt'],
  ]) {
    const result = await discoverFeed({
      ...models,
      sort,
      query: '  A+B  î  ',
      url: 'https://untrusted.invalid',
    })
    const {
      arguments: [url, options],
    } = fn.mock.calls.at(-1)
    assert.equal(url.origin + url.pathname, 'https://huggingface.co/api/models')
    assert.equal(url.searchParams.get('filter'), 'gguf')
    assert.equal(url.searchParams.has('pipeline_tag'), false)
    assert.equal(url.searchParams.get('gated'), 'false')
    assert.equal(url.searchParams.get('sort'), field)
    assert.equal(url.searchParams.get('search'), 'A+B î')
    assert.ok(url.searchParams.getAll('expand[]').includes('sha'))
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.equal(new Headers(options.headers).has('Authorization'), false)
    assert.ok(options.signal instanceof AbortSignal)
    assert.equal(result.warning, null)
    assert.deepEqual(
      result.items.map((v) => v.id),
      [model.id, 'org/z'],
    )
    assert.equal(result.items[0].revision, model.sha)
    assert.equal(result.items[0].stars, null)
    assert.equal(result.items[0].likes, 0)
  }
})

test('includes multimodal GGUF repositories that support text generation', async (t) => {
  const tasks = ['image-text-to-text', 'any-to-any', 'text2text-generation', 'image-to-image']
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(tasks.map((pipeline_tag) => ({ ...model, id: 'org/' + pipeline_tag, pipeline_tag }))),
  )
  const result = await discoverFeed({ ...models, query: 'multimodal' })
  assert.deepEqual(
    result.items.map((i) => i.title),
    tasks.slice(0, 3),
  )
})

test('discards invalid IDs, gated and non-GGUF listings, bad SHAs, duplicates and wrong tasks', async (t) => {
  const invalid = [
    { id: '../b' },
    { id: 'a/b#c' },
    { id: 'bad/../path' },
    { id: 'a/b?foo' },
    { gated: 'auto' },
    { private: true },
    { disabled: true },
    { sha: 'main' },
    { tags: ['other'] },
    { pipeline_tag: 'image-classification' },
  ]
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json([
      null,
      ...invalid.map((change) => ({ ...model, ...change })),
      { ...model, likes: -2, downloads: '5', lastModified: 'today' },
      model,
    ]),
  )
  const { items } = await discoverFeed(models)
  assert.equal(items.length, 1)
  assert.equal(items[0].url, 'https://huggingface.co/' + model.id)
  assert.equal(items[0].updated, null)
  assert.equal(items[0].likes, null)
  assert.equal(items[0].downloads, null)
})

test('GitHub search discloses the ranking proxy, filters adjacent skills and ignores returned URLs', async (t) => {
  const data = {
    incomplete_results: true,
    items: [
      { ...project, archived: true },
      { ...project, fork: true },
      { ...project, private: true },
      { ...project, full_name: 'other/skill', description: 'A coding-agent skill for reviews.' },
      { ...project, full_name: 'other/plugin', description: 'Plugin for your coding agent.' },
      { ...project, html_url: 'javascript:void(0)', description: 'A coding agent.\n\u202etext' },
    ],
  }
  const fn = t.mock.method(globalThis, 'fetch', async () => Response.json(data))
  const result = await discoverFeed(harnesses)
  const [url] = fn.mock.calls[0].arguments
  assert.equal(url.origin + url.pathname, 'https://api.github.com/search/repositories')
  assert.match(url.searchParams.get('q'), /coding agent.*pushed:>=\d{4}-\d\d-\d\d/)
  assert.equal(url.searchParams.get('sort'), 'stars')
  assert.match(result.ranking, /last week/)
  assert.equal(result.partial, true)
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].url, 'https://github.com/test/agent')
  assert.equal(result.items[0].description, 'A coding agent. text')
  assert.equal(result.items[0].revision, null)
  assert.equal(result.items[0].stars, 700)
  assert.equal(result.items[0].downloads, null)
})

test('runtime queries stay bounded, even with oversized responses', async (t) => {
  const rows = Array.from({ length: 50 }, (_, i) => ({
    ...project,
    full_name: 'org/repo' + i,
    description: 'a'.repeat(999),
    topics: Array(90).fill('a'.repeat(70)),
  }))
  const fn = t.mock.method(globalThis, 'fetch', async () => Response.json({ items: rows }))
  const result = await discoverFeed({ ...runtimes, sort: 'new', query: 'llama.cpp' })
  const [url] = fn.mock.calls[0].arguments
  assert.equal(url.searchParams.get('sort'), 'updated')
  assert.match(url.searchParams.get('q'), /LLM inference.*"llama.cpp"/)
  assert.equal(result.items.length, 30)
  assert.equal(result.items[0].tags.length, 12)
  assert.equal(result.items[0].tags[0].length, 64)
  assert.equal(result.items[0].description.length, 220)
})

test('rejects unreadable, wrong-shape and oversized pages without returning untrusted error text', async (t) => {
  const pages = [
    new Response('bad'),
    Response.json({}),
    Response.json([], { headers: { 'content-length': 2 ** 21 } }),
    Response.json(['x'.repeat(2 ** 20)]),
    new Response('bad', { status: 502 }),
  ]
  t.mock.method(globalThis, 'fetch', async () => pages.shift())
  for (let i = 0; i < 5; i++) {
    const result = await discoverFeed({ ...models, query: 'bad' })
    assert.ok(result.warning)
    assert.doesNotMatch(result.warning, /bad/)
    assert.deepEqual(result.items, [])
    assert.equal(result.fetchedAt, null)
  }
})

test('cache is short-lived and falls back only for the same query for up to one day', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const fn = t.mock.method(globalThis, 'fetch', async () => {
    if (fn.mock.callCount()) throw Error('offline')
    return Response.json([model])
  })
  const input = { ...models, query: 'cache' }
  const result = await discoverFeed(input)
  assert.equal(result.cached, false)
  assert.equal((await discoverFeed(input)).cached, true)
  assert.equal(fn.mock.callCount(), 1)
  now += 6 * 60_000
  const old = await discoverFeed(input)
  assert.ok(old.warning)
  assert.ok(old.stale)
  assert.equal(old.fetchedAt, result.fetchedAt)
  assert.equal((await discoverFeed({ ...input, query: 'other' })).items.length, 0)
  now += 24 * 60 * 60_000
  assert.equal((await discoverFeed(input)).items.length, 0)
})

test('a provider timeout becomes a status message instead of a failed request', async (t) => {
  const timeout = t.mock.method(AbortSignal, 'timeout', () =>
    AbortSignal.abort(new DOMException('timeout', 'TimeoutError')),
  )
  t.mock.method(globalThis, 'fetch', async (url, options) => options.signal.throwIfAborted())
  const result = await discoverFeed({ ...models, query: 'timeout' })
  assert.equal(timeout.mock.calls[0].arguments[0], 10_000)
  assert.match(result.warning, /timed out/)
  assert.equal(result.fetchedAt, null)
})

test('caller abort propagates before fetch and during fetch', async (t) => {
  const controller = new AbortController()
  const fn = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    controller.abort()
    opts.signal.throwIfAborted()
  })
  for (let i = 0; i < 2; i++)
    await assert.rejects(discoverFeed(runtimes, { signal: controller.signal }), { name: 'AbortError' })
  assert.equal(fn.mock.callCount(), 1)
})

test('GitHub uses the latest push, falling back to an update only for absent push times', async (t) => {
  const pushed_at = '2026-12-04T14:02:31Z'
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      items: [
        { ...project, pushed_at },
        { ...project, full_name: 'test/legacy' },
        { ...project, full_name: 'test/bad', pushed_at: 'unknown' },
      ],
    }),
  )
  const { items } = await discoverFeed({ ...runtimes, query: 'timestamps' })
  assert.deepEqual(
    items.map((item) => item.updated),
    [new Date(pushed_at).toISOString(), new Date(project.updated_at).toISOString(), null],
  )
})

test('normalized concurrent searches share one read and cannot mutate another caller or the cache', async (t) => {
  const page = Promise.withResolvers()
  const fn = t.mock.method(globalThis, 'fetch', () => page.promise)
  const input = { ...models, query: 'parallel search' }
  const first = discoverFeed(input)
  const other = discoverFeed({ ...input, query: '  parallel   search  ', sort: 'trending' })
  assert.equal(fn.mock.callCount(), 1)
  page.resolve(Response.json([model]))
  const [a, b] = await Promise.all([first, other])
  assert.deepEqual(a, b)
  a.items[0].tags.length = 0
  assert.deepEqual(b.items[0].tags, model.tags)
  const cached = await discoverFeed(input)
  assert.equal(cached.cached, true)
  assert.deepEqual(cached.items, b.items)
  assert.equal(fn.mock.callCount(), 1)
})

test('one caller can abort without cancelling a shared search or retaining abort listeners', async (t) => {
  const page = Promise.withResolvers()
  const fn = t.mock.method(globalThis, 'fetch', () => page.promise)
  const input = { ...models, query: 'independent' }
  const first = new AbortController()
  const second = new AbortController()
  const a = discoverFeed(input, first)
  const b = discoverFeed(input, second)
  const reason = Error('closed tab')
  first.abort(reason)
  await assert.rejects(a, (error) => error === reason)
  assert.equal(fn.mock.calls[0].arguments[1].signal.aborted, false)
  page.resolve(Response.json([model]))
  assert.equal((await b).items[0].id, model.id)
  assert.equal(fn.mock.callCount(), 1)
  assert.deepEqual(getEventListeners(second.signal, 'abort'), [])
})

test('the last cancellation frees the slot and a late response cannot poison a replacement', async (t) => {
  const old = Promise.withResolvers()
  const next = Promise.withResolvers()
  const fn = t.mock.method(globalThis, 'fetch', () =>
    fn.mock.callCount() ? next.promise : old.promise,
  )
  const input = { ...models, query: 'replacement' }
  const a = new AbortController()
  const b = new AbortController()
  const cancelled = [discoverFeed(input, a), discoverFeed(input, b)]
  a.abort()
  b.abort()
  const signal = fn.mock.calls[0].arguments[1].signal
  assert.equal(signal.aborted, true)
  const retry = discoverFeed(input)
  old.resolve(Response.json([{ ...model, id: 'old/request' }]))
  for (const request of cancelled) await assert.rejects(request, { name: 'AbortError' })
  const duplicate = discoverFeed(input)
  next.resolve(Response.json([model]))
  assert.equal(fn.mock.callCount(), 2)
  for (const result of await Promise.all([retry, duplicate])) assert.equal(result.items[0].id, model.id)
})

test('limits outstanding searches while serving cached pages and existing subscribers', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const gate = Promise.withResolvers()
  const fn = t.mock.method(globalThis, 'fetch', async () => {
    if (fn.mock.callCount()) await gate.promise
    return Response.json([model])
  })
  const saved = { ...models, query: 'busy' }
  await discoverFeed(saved)
  const active = Array.from({ length: 4 }, (_, i) => discoverFeed({ ...models, query: 'open ' + i }))
  assert.equal((await discoverFeed(saved)).cached, true)
  now += 6 * 60_000
  const stale = await discoverFeed(saved)
  assert.ok(stale.stale)
  assert.match(stale.warning, /in progress/)
  assert.equal((await discoverFeed({ ...models, query: 'extra' })).fetchedAt, null)
  const duplicate = discoverFeed({ ...models, query: 'open 0' })
  assert.equal(fn.mock.callCount(), 5)
  gate.resolve()
  for (const result of await Promise.all([...active, duplicate])) assert.equal(result.warning, null)
  assert.equal((await discoverFeed(saved)).cached, false)
  assert.equal(fn.mock.callCount(), 6)
})

test('partial refreshes leave the prior complete page available offline', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const pages = [
    Response.json({ items: [project] }),
    Response.json({ incomplete_results: true, items: [] }),
    new Response(null, { status: 503 }),
  ]
  t.mock.method(globalThis, 'fetch', async () => pages.shift())
  const input = { ...runtimes, query: 'partial' }
  const complete = await discoverFeed(input)
  now += 6 * 60_000
  assert.equal((await discoverFeed(input)).partial, true)
  const offline = await discoverFeed(input)
  assert.ok(offline.stale)
  assert.deepEqual(offline.items, complete.items)
})

test('rate limits are provider-wide, honor Retry-After and GitHub reset, and allow recovery', async (t) => {
  const { discoverFeed } = await import('../server/feeds.mjs?cooldown')
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const pages = [
    new Response(null, {
      status: 403,
      headers: {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(Math.floor(now / 1000) + 30),
      },
    }),
    new Response(null, { status: 429, headers: { 'Retry-After': '5' } }),
    new Response(null, { status: 429, headers: { 'Retry-After': '60' } }),
    Response.json({ items: [project] }),
  ]
  const fn = t.mock.method(globalThis, 'fetch', async () => pages.shift())
  const [blocked, shorter] = await Promise.all([discoverFeed(runtimes), discoverFeed(harnesses)])
  assert.match(blocked.warning, /rate limit/)
  assert.equal(shorter.retryAt, blocked.retryAt)
  assert.equal((await discoverFeed({ ...harnesses, query: 'test' })).retryAt, blocked.retryAt)
  assert.equal(fn.mock.callCount(), 2)
  const hub = await discoverFeed({ ...models, query: 'retry' })
  assert.equal(Date.parse(hub.retryAt), now + 60_000)
  now += 31_000
  assert.equal((await discoverFeed(runtimes)).warning, null)
  assert.equal((await discoverFeed({ ...models, query: 'retry' })).retryAt, hub.retryAt)
})
