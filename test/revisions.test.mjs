import assert from 'node:assert/strict'
import test from 'node:test'
import { checkRevisions } from '../server/revisions.mjs'

const sha = 'a1'.repeat(20)
const date = '2026-11-24T11:45:23Z'
const iso = '2026-11-24T11:45:23.000Z'
const model = (name) => ({ id: 'lab/' + name, kind: 'models' })
const runtime = (name) => ({ id: 'team/' + name, kind: 'runtimes' })
const hub = (id) => Response.json({ id, lastModified: date, sha, private: false, gated: false })
const git = (id) => Response.json({ full_name: id, pushed_at: date, private: false })
const run = (...items) => checkRevisions({ items })

test('invalid batches fail before contacting either host', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => hub('lab/test'))
  for (const items of [
    undefined,
    {},
    [],
    [null],
    new Array(1),
    Array(6).fill(model('test')),
    [model('test'), runtime('../another/repo')],
    [runtime('repo?q=1')],
    [{ kind: 'models', id: 'https://example.org/owner/repo' }],
    [{ kind: 'models', id: 'spaces/lab' }],
    [{ kind: 'constructor', id: 'team/agent' }],
  ]) {
    await assert.rejects(checkRevisions({ items }))
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('fixed anonymous endpoints request metadata only and preserve selection order', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', (url) =>
    url.host === 'huggingface.co'
      ? hub('lab/Weights')
      : Response.json({
          full_name: 'TEAM/agent',
          private: false,
          updated_at: '2026-12-01T14:00:01Z',
          pushed_at: date,
        }),
  )
  const selection = model('weights')
  const agent = { ...runtime('agent'), kind: 'harnesses' }
  const result = await run({ ...selection, url: 'https://untrusted.invalid/' }, agent)
  assert.equal(new Date(result.checkedAt).toISOString(), result.checkedAt)
  assert.deepEqual(result.items, [
    { ...selection, revision: sha, updated: iso, error: null },
    { ...agent, revision: null, updated: iso, error: null },
  ])
  const [hf, gh] = fetch.mock.calls.map((call) => call.arguments[0])
  assert.equal(hf.origin + hf.pathname, 'https://huggingface.co/api/models/lab/weights')
  assert.deepEqual(hf.searchParams.getAll('expand[]'), [
    'sha',
    'lastModified',
    'private',
    'gated',
    'disabled',
  ])
  assert.equal(gh.href, 'https://api.github.com/repos/team/agent')
  for (const call of fetch.mock.calls) {
    const [, options] = call.arguments
    assert.equal(options.credentials, 'omit')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal instanceof AbortSignal)
    assert.equal(new Headers(options.headers).has('authorization'), false)
  }
})

test('mismatched, restricted and malformed responses cannot supply a revision', async (t) => {
  const selection = model('verify')
  const good = { id: selection.id, sha, private: false, lastModified: date }
  const fetch = t.mock.method(globalThis, 'fetch', () => hub(selection.id))
  for (const body of [
    { ...good, id: 'lab/other' },
    { ...good, private: true },
    { ...good, disabled: true },
    { ...good, gated: 'auto' },
    { ...good, sha: 'main' },
    { ...good, sha: 'f'.repeat(41) },
  ]) {
    fetch.mock.mockImplementationOnce(() => Response.json(body))
    const [row] = (await run(selection)).items
    assert.ok(row.error)
    assert.equal(row.revision, null)
    assert.equal(row.updated, null)
  }
  assert.equal((await run(selection)).items[0].revision, sha)
  fetch.mock.mockImplementationOnce(() =>
    Response.json({ full_name: 'team/empty', private: false, updated_at: date, pushed_at: null }),
  )
  const [empty] = (await run(runtime('empty'))).items
  assert.ok(empty.error)
  assert.equal(empty.updated, null)
})

test('failed checks do not leak remote text, cache errors or discard other results', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => git('team/working'))
  for (const response of [
    new Response('private detail', { status: 404 }),
    Response.json(
      { id: 'lab/large', sha, private: false },
      { headers: { 'content-length': '999999' } },
    ),
    Response.json({ unused: 'x'.repeat(300_000), id: 'lab/large', sha, private: false }),
    new Response('private detail'),
    Response.redirect('https://untrusted.invalid/'),
  ]) {
    fetch.mock.mockImplementationOnce(() => response)
    const [failed, success] = (await run(model('large'), runtime('working'))).items
    assert.ok(failed.error)
    assert.doesNotMatch(failed.error, /private detail|untrusted/)
    assert.equal(failed.revision, null)
    assert.equal(success.updated, iso)
  }
})

test('timeouts produce an individual error and leave the next attempt available', async (t) => {
  const controller = new AbortController()
  const timeout = t.mock.method(AbortSignal, 'timeout', () => controller.signal)
  const fetch = t.mock.method(globalThis, 'fetch', () => hub('lab/slow'))
  fetch.mock.mockImplementationOnce(() => {
    controller.abort()
    throw controller.signal.reason
  })
  assert.match((await run(model('slow'))).items[0].error, /timed out/)
  assert.equal(timeout.mock.callCount(), 1)
  timeout.mock.restore()
  assert.equal((await run(model('slow'))).items[0].revision, sha)
})

test('concurrent selections share work, preserve labels and refresh after one minute', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const fetch = t.mock.method(globalThis, 'fetch', () => git('team/same'))
  const first = runtime('same')
  const second = { kind: 'harnesses', id: 'TEAM/SAME' }
  const [a, b] = await Promise.all([run(first, second), run(first)])
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(a.items[1].kind, second.kind)
  assert.equal(a.items[1].id, second.id)
  a.items[0].updated = 'mutated'
  assert.equal(b.items[0].updated, iso)
  now += 59_999
  assert.equal((await run(first)).items[0].updated, iso)
  assert.equal(fetch.mock.callCount(), 1)
  now += 1
  await run(first)
  assert.equal(fetch.mock.callCount(), 2)
})

test('work is bounded per selection and across simultaneous calls', async (t) => {
  let active = 0
  let peak = 0
  t.mock.method(globalThis, 'fetch', async (url) => {
    peak = Math.max(peak, ++active)
    await new Promise((resolve) => setImmediate(resolve))
    active--
    return hub(url.pathname.slice('/api/models/'.length))
  })
  const rows = Array.from({ length: 5 }, (_, i) => model('bounds-' + i))
  assert.ok((await checkRevisions({ items: rows })).items.every((row) => !row.error))
  assert.equal(peak, 2)
  const batches = await Promise.all(rows.map((_, index) => run(model('parallel-' + index))))
  assert.equal(peak, 4)
  assert.equal(batches.filter((batch) => batch.items[0].error).length, 1)
})

test('rate limits pause only the affected provider and expire at reset', async (t) => {
  let now = Date.parse(iso)
  t.mock.method(Date, 'now', () => now)
  const fetch = t.mock.method(globalThis, 'fetch', (url) =>
    url.host === 'huggingface.co' ? hub('lab/resume') : git('team/resume'),
  )
  fetch.mock.mockImplementationOnce(() =>
    new Response(null, {
      status: 403,
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now / 1000 + 15) },
    }),
  )
  assert.match((await run(runtime('limited'))).items[0].error, /15s/)
  const [gitRow, hubRow] = (await run(runtime('resume'), model('resume'))).items
  assert.match(gitRow.error, /Rate limit/)
  assert.equal(hubRow.error, null)
  assert.equal(fetch.mock.callCount(), 2)
  now += 15_000
  assert.equal((await run(runtime('resume'))).items[0].error, null)
  fetch.mock.mockImplementationOnce(() =>
    new Response(null, { status: 429, headers: { 'retry-after': '90' } }),
  )
  assert.match((await run(model('limited'))).items[0].error, /90s/)
})
