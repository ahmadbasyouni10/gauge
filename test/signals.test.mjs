import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync } from 'node:fs'
import { pageURL, transport, github, hub, project, scanBudget } from '../tools/catalog/network.mjs'
import { collect } from '../tools/catalog/signals.mjs'
import { marker, review, sample, validateActivity, validateState } from '../tools/catalog/history.mjs'
import { findIssue } from '../tools/catalog/publish.mjs'
import { message, reconcile } from '../tools/catalog/delivery.mjs'
import { refresh } from '../tools/catalog/refresh.mjs'

const a = 'a'.repeat(40)
const b = 'b'.repeat(40)
const now = '2026-04-19T10:00:00.000Z'
const later = '2026-04-20T10:00:00.000Z'
const weights = 'pack/model-GGUF'
const family = 'source/model'
const tool = 'vendor/tool'
const other = 'pack/other'
const first = { name: 'first.gguf', source: 'one.gguf', bytes: 120, sha256: 'c'.repeat(64) }
const second = { name: 'second.gguf', source: 'dir/two.gguf', bytes: 320, sha256: 'd'.repeat(64) }
const entry = { repo: weights, revision: a, source: family, files: [first, second] }
const card = 'https://huggingface.co/' + family
const doc = 'https://aider.chat/guide'
const link = (url) => ({ title: 'Official', url })
const data = {
  models: [entry],
  families: [{ source: family, links: [link(card), link(doc + '#part')] }],
  tools: [{ id: 'test', repo: tool, links: [link(doc)] }, { id: 'other', repo: null, links: [link(doc)] }],
}
const metadata = (id) => ({ id, sha: a, private: false, gated: false, disabled: false })
const file = ({ source, bytes, sha256 }) => ({ rfilename: source, size: bytes, lfs: { size: bytes, sha256 } })
const candidate = {
  ...metadata(other), downloads: 300, likes: 40, tags: ['gguf'], pipeline_tag: 'text-generation',
}
const own = github + project + '/'
const environment = {
  GITHUB_ACTIONS: 'true', GITHUB_SERVER_URL: 'https://github.com', GITHUB_API_URL: 'https://api.github.com',
  GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'schedule', GITHUB_SHA: a,
  GITHUB_REPOSITORY: project, GITHUB_REPOSITORY_OWNER: project.split('/')[0],
  GITHUB_WORKFLOW_REF: project + '/.github/workflows/providers.yml@refs/heads/main',
  GAUGE_PROVIDER_CHECK: 'success', GITHUB_TOKEN: 'test-only-token',
}
const response = (status, headers) => new Response(null, { status, headers })
const ok = (value) => Response.json(value)
const hash = (value) => createHash('sha1').update(value).digest('hex')
const ref = (sha) => ({ ref: 'refs/heads/gauge-activity', object: { type: 'commit', sha } })

// Memory-only REST fixture. Every URL is routed here, including dry runs.
function fixture() {
  const calls = []
  const blobs = new Map()
  const log = []
  const db = {
    calls, log, blobs, main: a, issues: [], sources: {
      [family]: { ...metadata(family), likes: 0 },
      [weights]: metadata(weights),
      [weights + '/revision/' + a]: { ...metadata(weights), siblings: [file(second), file(first)] },
      [other + '/revision/' + a]: { ...metadata(other), siblings: [file(first)] },
    },
    tool: { full_name: tool, stargazers_count: 123, private: false, disabled: false, archived: false },
    release: { tag_name: 'v1.0', id: 23, prerelease: false, draft: false },
    candidates: [candidate],
    writes: () => calls.filter(c => ['POST', 'PATCH'].includes(c.method)),
  }
  function repository(path, method, body) {
    if (path === 'git/ref/heads/main') return ok({ ...ref(db.main), ref: 'refs/heads/main' })
    if (path === 'git/ref/heads/gauge-activity') return db.head ? ok(ref(db.head)) : response(404)
    if (path === 'git/commits/' + db.head) return ok({ sha: db.head, tree: { sha: db.treeID } })
    if (path === 'git/trees/' + db.treeID) return ok({ sha: db.treeID, truncated: false, tree: db.tree })
    if (path.startsWith('git/blobs/')) return ok(blobs.get(path.slice('git/blobs/'.length)))
    if (path === 'git/blobs' && method === 'POST') {
      const bytes = Buffer.from(body.content)
      const sha = hash('blob ' + bytes.length + '\0' + body.content)
      blobs.set(sha, { sha, encoding: 'base64', size: bytes.length, content: bytes.toString('base64') })
      return ok({ sha })
    }
    if (path === 'git/trees' && method === 'POST') {
      db.tree = body.tree.map(item => ({ ...item, size: blobs.get(item.sha).size }))
      db.treeID = hash(JSON.stringify(db.tree))
      return ok({ sha: db.treeID })
    }
    if (path === 'git/commits' && method === 'POST') return ok({ sha: hash(JSON.stringify(body)) })
    if (path === 'git/refs' || path === 'git/refs/heads/gauge-activity') {
      db.head = body.sha
      return ok(ref(db.head))
    }
    if (path.startsWith('issues?')) return ok(db.issues)
    if (path === 'issues/5' && method === 'GET') return db.issues[0] ? ok(db.issues[0]) : response(404)
    if (path === 'issues' && method === 'POST') {
      const issue = {
        ...body, number: 5, repository_url: github + project, state: 'open',
        user: { login: 'github-actions[bot]', type: 'Bot' },
      }
      db.issues.push(issue)
      return ok(issue)
    }
    if (path === 'issues/5' && method === 'PATCH') return ok(Object.assign(db.issues[0], body))
    return response(500)
  }
  const send = async (url, options) => {
    const { method, headers } = options
    const body = options.body && JSON.parse(options.body)
    calls.push({ url, method, headers, body, redirect: options.redirect, credentials: options.credentials })
    const override = db.override?.(url, options)
    if (override) return override
    if (method === 'HEAD') return response(200, { 'last-modified': 'Wed, 01 Apr 2026 12:00:00 GMT' })
    if (url.startsWith(own)) return repository(url.slice(own.length), method, body)
    if (url.startsWith(hub + '?')) return ok(db.candidates)
    if (url.startsWith(hub + '/')) {
      const source = db.sources[url.slice(hub.length + 1).split('?')[0]]
      return source ? ok(source) : response(404)
    }
    if (url === github + tool) return ok(db.tool)
    if (url === github + tool + '/releases/latest')
      return ok({ url: github + tool + '/releases/' + db.release.id, published_at: '2025-03-01T00:00:00Z', ...db.release })
    return response(500)
  }
  db.send = send
  db.run = (options = {}, catalog = data) => refresh(catalog, {
    mode: '--publish', env: environment, send, now: () => now, pause: async () => {},
    log: line => log.push(line), ...options,
  })
  return db
}

test('dry run checks source identities, remote shard paths, deduplicated links and counts', async () => {
  const db = fixture()
  const { report, notice, activity } = await db.run({ mode: undefined, env: { GITHUB_TOKEN: 'ignore-local' } })
  assert.deepEqual(report.stats, {
    weights: 1, revisions: 1, files: 2, verified: 2, sources: 1, tools: 1, links: 3,
    skippedLinks: 0, maxRequests: 21,
  })
  assert.deepEqual(report.candidates, [other])
  assert.deepEqual(report.issues, [])
  assert.equal(notice.active, false)
  assert.deepEqual(activity, { schema: 1, asOf: now, days: [
    { day: '2026-04-19', likes: { [family]: 0 }, stars: { [tool]: 123 } },
  ] })
  assert.equal(db.calls.filter(c => c.method === 'HEAD').length, 3)
  assert.equal(db.calls.filter(c => c.url === 'https://huggingface.co/' + weights + '/tree/' + a).length, 1)
  assert.equal(db.calls.filter(c => c.url === github + tool + '/releases/latest').length, 1)
  assert.equal(db.calls.filter(c => c.url === hub + '/' + weights + '/revision/' + a + '?blobs=true').length, 1)
  assert.ok(!db.calls.some(c => c.url === own + 'git/ref/heads/main'))
  for (const c of db.calls) {
    assert.equal(c.redirect, 'manual')
    assert.equal(c.credentials, 'omit')
    assert.equal(c.headers.Authorization, undefined)
    assert.doesNotMatch(c.url, /resolve|\.gguf|#part/)
    assert.match(c.method, /^(?:GET|HEAD)$/)
  }
})

test('the offline scan covers every file daily and all official links within one rotation', async () => {
  const load = name => JSON.parse(readFileSync(new URL('../native/data/' + name + '.json', import.meta.url)))
  const { models } = load('models')
  const { tools } = load('directory')
  const { families } = load('families')
  const listings = new Set()
  const current = new Map()
  for (const row of models) {
    listings.add('https://huggingface.co/' + row.repo + '/tree/' + row.revision)
    const key = row.repo + '/revision/' + row.revision
    if (!current.has(key)) current.set(key, new Map())
    for (const part of row.files) current.get(key).set(part.source, file(part))
  }
  let pending
  const send = async (url, { method, headers }) => {
    if (method === 'HEAD') {
      assert.equal(headers.Range, undefined)
      assert.equal(headers.Authorization, undefined)
      return response(pending.delete(url) ? 200 : 500)
    }
    if (url.startsWith(hub + '?')) return ok([candidate])
    if (url.startsWith(hub + '/')) {
      const path = url.slice(hub.length + 1).split('?')[0]
      const [id, sha] = path.split('/revision/')
      if (!sha) return ok({ ...metadata(id), likes: 5 })
      if (!current.has(path) || !url.endsWith('?blobs=true')) return response(404)
      return ok({ ...metadata(id), sha, siblings: [...current.get(path).values()] })
    }
    if (url.endsWith('/releases/latest')) return response(404)
    if (url === cliPage) return ok([cliRelease(1, 'v1.0.0')])
    return ok({ ...fixture().tool, full_name: url.slice(github.length) })
  }
  const extra = { id: 'more', repo: null, links: Array.from({ length: 14 }, (_, n) => link(doc + '/' + n)) }
  for (const rows of [tools, [...tools, extra]]) {
    const links = [...families, ...rows].flatMap(row => row.links.map(l => pageURL(l.url)))
    const expected = new Set([...listings, ...links])
    let remaining = expected
    let days = 1
    for (let day = 0; day < days; day++) {
      pending = new Set(expected)
      const start = new Date(Date.parse(now) + day * 86_400_000).toISOString()
      const report = await collect({ models, tools: rows, families }, transport({ token: 'fixture', send }), { start })
      const { stats } = report
      assert.equal(stats.verified, models.flatMap(row => row.files).length)
      assert.equal(stats.revisions, current.size)
      assert.equal(stats.links, expected.size)
      assert.equal(Object.keys(report.likes).length, new Set(models.map(row => row.source)).size)
      assert.equal(Object.keys(report.stars).length, new Set(tools.map(row => row.repo).filter(Boolean)).size)
      assert.ok(stats.maxRequests <= scanBudget)
      assert.ok(pending.isDisjointFrom(listings))
      assert.equal(stats.skippedLinks, pending.size)
      const skipped = [...pending].map(url => {
        const key = 'page/' + createHash('sha256').update(url).digest('hex')
        assert.equal(report.watches[key].value, null)
        return report.watches[key].label + ' — skipped for the ' + scanBudget + '-request limit'
      })
      assert.deepEqual(report.issues, skipped.sort())
      if (pending.size) {
        assert.ok(stats.maxRequests + 3 > scanBudget)
        const docs = expected.size - listings.size
        assert.ok(docs > pending.size)
        if (!day) days = Math.ceil(docs / (docs - pending.size))
      }
      remaining = remaining.intersection(pending)
    }
    assert.equal(remaining.size, 0)
  }
})

test('a missing revision page needs review even if every pinned file still verifies', async () => {
  const db = fixture()
  const link = 'https://huggingface.co/' + weights + '/tree/' + a
  db.override = url => url === link && response(404)
  const { report, notice } = await db.run()
  assert.equal(report.stats.verified, 2)
  assert.equal(report.issues.length, 1)
  assert.match(notice.body, /Files pack\/model-GGUF.*HTTP 404/)
})

test('a steady trending page reaches new GGUFs while pending and acknowledged IDs stay out', async () => {
  const db = fixture()
  const ids = [...'ABCDE'].map(letter => 'pack/' + letter)
  db.candidates = ids.map(id => ({ ...candidate, id }))
  for (const id of ids) db.sources[id + '/revision/' + a] = { ...metadata(id), siblings: [file(first)] }
  // A short page still follows the Hub's order when there is room in the queue.
  const state = { schema: 1, last: {}, changes: {}, pending: [], seen: [] }
  const regular = await collect(data, transport({ send: db.send }), { start: later, state })
  assert.deepEqual(regular.candidates, ids.slice(0, 3))
  const baseline = await db.run()
  assert.deepEqual(baseline.report.candidates, ids.slice(0, 3))
  assert.equal(baseline.notice.active, false)
  db.calls.length = 0
  const next = await db.run({ now: () => later })
  assert.deepEqual(next.report.candidates, ids.slice(3))
  assert.deepEqual(next.notice.state.pending, ids.slice(3))
  assert.deepEqual(next.notice.state.seen, ids)
  const probes = db.calls.filter(c => c.url.startsWith(hub + '/pack/') &&
    c.url.includes('/revision/') && !c.url.includes(weights))
  assert.deepEqual(probes.map(c => c.url), ids.slice(3).map(id => hub + '/' + id + '/revision/' + a + '?blobs=true'))
  db.candidates = [weights, family, ...ids].map(id => ({ ...candidate, id: id.toUpperCase() }))
  const retry = await db.run({ now: () => later })
  assert.deepEqual(retry.report.candidates, [])
  assert.deepEqual(retry.report.issues, [])
  assert.deepEqual(retry.notice.state.pending, ids.slice(3))
  db.issues[0].state = 'closed'
  const acknowledged = await db.run({ now: () => later })
  assert.deepEqual(acknowledged.notice.state.pending, [])
  assert.equal(acknowledged.notice.active, false)
})

test('the issue keeps the exact checked GGUF revision when the repository moves', async () => {
  const db = fixture()
  await db.run()
  const id = 'pack/Next-GGUF'
  const tree = 'https://huggingface.co/' + id + '/tree/' + b
  db.candidates = [{ ...candidate, id, sha: b }]
  db.sources[id + '/revision/' + b] = {
    ...metadata(id), sha: b, siblings: [file(first)], description: 'untrusted text @everyone',
  }
  const next = await db.run({ now: () => later })
  assert.deepEqual(next.report.candidateRevisions, { [id]: b })
  assert.deepEqual(next.notice.state.pendingRevisions, { [id]: b })
  const line = '`' + id + '` [`' + b + '`](' + tree + ')'
  assert.ok(db.issues[0].body.includes(line))
  assert.ok(db.log.includes('Candidate ' + id + ' at ' + b))
  assert.doesNotMatch(JSON.stringify(next.activity), /Next-GGUF|pendingRevisions/)
  assert.doesNotMatch(JSON.stringify(db.writes()) + db.log.join(), /untrusted text|@everyone/)
  assert.equal(db.calls.filter(c => c.url.includes('/' + id + '/')).length, 1)

  // A changed search result can annotate the issue. The saved revision
  // remains the sole evidence for the link, even on an unrelated edit.
  db.calls.length = 0
  db.candidates = [{ ...candidate, id: id.toLowerCase(), sha: a }]
  db.release.tag_name = 'v1.2'
  const moved = await db.run({ now: () => later })
  assert.deepEqual(moved.report.candidates, [])
  assert.deepEqual(moved.report.pendingHeads, { [id]: a })
  assert.deepEqual(moved.notice.state.pendingRevisions, { [id]: b })
  assert.match(db.issues[0].body, /v1\.2/)
  assert.ok(db.issues[0].body.includes(line + ' · Hub also lists `' + a + '` (files not checked)'))
  assert.ok(!db.issues[0].body.includes('/tree/' + a))
  assert.ok(!JSON.stringify(moved.activity).includes(a))
  assert.ok(!db.calls.some(c => c.url.toLowerCase().includes('/' + id.toLowerCase() + '/')))
  db.issues[0].state = 'closed'
  const done = await db.run({ now: () => later })
  assert.deepEqual(done.notice.state.pending, [])
  assert.equal(done.notice.active, false)
  assert.ok(!done.notice.body.includes(id))
  assert.equal(done.notice.state.pendingRevisions, undefined)
})

test('only an unambiguous public revision can flag a different head on a pending pin', async () => {
  const db = fixture()
  const prior = { schema: 1, last: {}, changes: {}, seen: [other], pending: [other],
    pendingRevisions: { [other]: a } }
  const moved = { ...candidate, sha: b }
  for (const rows of [
    [candidate], [moved, candidate], [candidate, moved], [moved, { ...candidate, id: other.toUpperCase() }],
    [moved, { ...moved, modelId: 'different/project' }], [{ ...moved, sha: 'main' }], [{ ...moved, gated: true }],
    [{ ...moved, disabled: true }], [{ ...moved, private: true }], [{ ...moved, likes: null }],
  ]) {
    db.candidates = [...rows, { ...candidate, id: weights }]
    const report = await collect(data, transport({ send: db.send }), { start: later, state: prior })
    assert.deepEqual(report.pendingHeads, {})
    assert.deepEqual(report.issues, [])
    const notice = review(prior, report, true)
    assert.deepEqual(notice.state.pendingRevisions, prior.pendingRevisions)
    assert.doesNotMatch(notice.body, /Hub also lists/)
  }
  db.candidates = [moved, { ...moved, id: other.toUpperCase() }]
  const repeat = await collect(data, transport({ send: db.send }), { start: later, state: prior })
  assert.deepEqual(repeat.pendingHeads, { [other]: b })
  assert.deepEqual(review(prior, repeat, true).state.pendingRevisions, prior.pendingRevisions)
  assert.ok(!db.calls.some(c => c.url.toLowerCase().includes('/' + other + '/')))
  const report = { watches: {}, issues: [], indexed: [], candidates: [] }
  for (const pendingHeads of [null, [], { [other]: a }, { [other]: 'main' }, { 'pack/unknown': b }]) {
    assert.throws(() => review(prior, { ...report, pendingHeads }, true))
  }
})

test('a conflicting discovery hit cannot choose a revision by order or hide other projects', async () => {
  const good = 'pack/another-model'
  const healthy = { ...candidate, id: good }
  const conflict = { ...candidate, id: other.toUpperCase(), sha: b, description: 'private-value' }
  for (const disputed of [[candidate, conflict], [conflict, candidate],
    [candidate, { ...conflict, likes: 0 }], [{ ...conflict, tags: [] }, candidate],
    [candidate, { ...candidate, private: true }], [candidate, { ...candidate, tags: ['gguf', 'lora'] }],
    [{ ...candidate, modelId: 'private-value' }]]) {
    const db = fixture()
    db.candidates = [{ ...candidate, id: weights }]
    await db.run()
    db.calls.length = 0
    db.candidates = [...disputed, healthy, { ...healthy }]
    db.sources[good + '/revision/' + a] = { ...metadata(good), siblings: [file(first)] }
    const mixed = await db.run({ now: () => later })
    assert.deepEqual(mixed.report.candidateRevisions, { [good]: a })
    assert.deepEqual(mixed.notice.state.pendingRevisions, { [good]: a })
    assert.deepEqual(mixed.notice.state.seen, [good])
    assert.deepEqual(mixed.report.issues, ['GGUF discovery — conflicting repository details'])
    assert.doesNotMatch(JSON.stringify(db.writes()) + db.log.join(), /private-value/)
    assert.ok(!db.calls.some(c => c.url.toLowerCase().includes('/' + other + '/')))
    assert.equal(db.calls.filter(c => c.url.includes('/' + good + '/revision/')).length, 1)

    db.candidates = [healthy, candidate, candidate]
    const fixed = await db.run({ now: () => later })
    assert.deepEqual(fixed.report.issues, [])
    assert.deepEqual(fixed.notice.state.pendingRevisions, { [good]: a, [other]: a })
  }
})

test('a legacy review stays unpinned beside an exact revision until each item leaves the queue', () => {
  const prior = { schema: 1, last: {}, changes: {}, seen: [other], pending: [other] }
  const id = 'pack/new'
  const report = { watches: {}, issues: [], indexed: [], candidates: [other, id],
    candidateRevisions: { [other]: a, [id]: b } }
  const added = review(prior, report, true)
  assert.ok(added.body.includes('`' + other + '` · Revision not recorded'))
  assert.ok(!added.body.includes('/' + other + '/tree/'))
  assert.deepEqual(added.state.pendingRevisions, { [id]: b })
  const cleared = review(added.state, { ...report, indexed: [id.toUpperCase()] }, true)
  assert.deepEqual(cleared.state.pending, [other])
  assert.equal(cleared.state.pendingRevisions, undefined)
  assert.doesNotMatch(cleared.body, /huggingface\.co/)
})

test('unsafe, mismatched or orphaned revisions cannot become review links', async () => {
  const prior = { schema: 1, last: {}, changes: {}, seen: [other], pending: [other] }
  for (const pendingRevisions of [
    null, [], { [other.toUpperCase()]: a }, { [other]: a, 'pack/orphan': b },
    ...['main', a.slice(1), b.toUpperCase(), a + '\n@everyone', a + '](evil)', 1, null].map(v => ({ [other]: v })),
  ]) assert.throws(() => validateState({ ...prior, pendingRevisions }))
  for (const id of ['pack/../repo', 'pack/raw', 'pack/resolve', 'pack/bad](evil)'])
    assert.throws(() => validateState({ ...prior, pending: [id], pendingRevisions: { [id]: a } }))
  assert.throws(() => validateState({ ...prior, pending: [other, other.toUpperCase()],
    pendingRevisions: { [other]: a, [other.toUpperCase()]: b } }))

  const db = fixture()
  await db.run()
  const id = 'pack/new'
  db.candidates = [{ ...candidate, id }]
  db.sources[id + '/revision/' + a] = { ...metadata(id), sha: b, siblings: [file(first)] }
  const failed = await db.run({ now: () => later })
  assert.match(failed.notice.body, /Unexpected repository or revision/)
  assert.doesNotMatch(failed.notice.body, /\/tree\//)
  assert.deepEqual(failed.report.candidateRevisions, {})
  assert.ok(!failed.notice.state.seen.includes(id))
})

test('a full queue of the longest names keeps every link and leaves overflow eligible', () => {
  const ids = Array.from({ length: 103 }, (_, i) => 'o'.repeat(96) + '/' + String(i).padStart(96, 'x'))
  const pending = ids.slice(0, 100)
  const candidates = ids.slice(100)
  const prior = { schema: 1, last: {}, changes: {}, seen: pending, pending,
    pendingRevisions: Object.fromEntries(pending.map(id => [id, a])) }
  const report = { watches: {}, indexed: [], candidates,
    candidateRevisions: Object.fromEntries(candidates.map(id => [id, b])),
    pendingHeads: Object.fromEntries(pending.slice(0, 50).map(id => [id, b])),
    issues: Array(500).fill('Check ' + ids[0]) }
  const full = review(prior, report, true)
  assert.deepEqual(full.state, prior)
  const previous = { state: prior, files: { 'state.json': { sha: a } } }
  const body = message(previous, null, full)
  assert.ok(body.length <= 65_536)
  assert.deepEqual(reconcile(previous, { state: 'open', body }).state, prior)
  assert.match(full.body, /full list in the workflow log/)
  assert.match(full.body, /queue full/)
  assert.equal(full.body.match(/files not checked/g)?.length, 50)
  assert.ok(full.body.length <= 60_000)
  assert.throws(() => review(prior, { ...report, pendingHeads: { ...report.pendingHeads, [pending[50]]: b } }, true))
  assert.throws(() => review(prior, { ...report, candidateRevisions: {
    ...report.candidateRevisions, [candidates[0]]: 'main',
  } }, true))
  for (const id of ids) {
    const revision = pending.includes(id) ? a : b
    assert.ok(full.body.includes('](https://huggingface.co/' + id + '/tree/' + revision + ')'))
  }
  const room = review(full.state, { ...report, indexed: pending.slice(0, 3) }, true)
  assert.deepEqual(room.state.pending, ids.slice(3))
  assert.equal(Object.keys(room.state.pendingRevisions).length, 100)
  for (const id of candidates) assert.equal(room.state.pendingRevisions[id], b)
})

test('a full queue still gives every eligible repository a turn in the overflow notice', async () => {
  const pending = Array.from({ length: 100 }, (_, i) => 'pack/pending' + i)
  const pendingRevisions = Object.fromEntries(pending.map(id => [id, b]))
  const state = { schema: 1, last: {}, changes: {}, pending, seen: pending, pendingRevisions }
  for (const size of [4, 5, 6, 10, 15, 50]) {
    const db = fixture()
    const ids = Array.from({ length: size }, (_, i) => 'pack/extra' + i)
    db.candidates = ids.map(id => ({ ...candidate, id }))
    for (const id of ids) db.sources[id + '/revision/' + a] = { ...metadata(id), siblings: [file(first)] }
    const remaining = new Set(ids)
    // Two failures immediately after a successful trio must also be checked.
    if (size === 15) {
      db.sources[ids[3] + '/revision/' + a].siblings = [file({ ...first, source: 'part-00001-of-00002.gguf' })]
      db.override = url => url.startsWith(hub + '/' + ids[4] + '/') && response(503)
      remaining.delete(ids[3])
      remaining.delete(ids[4])
    }
    const issues = []
    for (let day = 0; day < Math.ceil(size / 3); day++) {
      const start = new Date(Date.parse(now) + day * 86_400_000).toISOString()
      const report = await collect(data, transport({ send: db.send }), { start, state })
      issues.push(...report.issues)
      const notice = review(state, report, true)
      assert.deepEqual(notice.state.pendingRevisions, pendingRevisions)
      assert.deepEqual(notice.state.seen, pending)
      assert.equal(report.candidates.length, 3)
      assert.match(notice.body, /queue full/)
      for (const id of report.candidates) {
        assert.ok(notice.body.includes('/' + id + '/tree/' + a))
        remaining.delete(id)
      }
    }
    assert.deepEqual(issues, size === 15 ? [
      'GGUF candidate pack/extra3 — No GGUF model with complete public file metadata',
      'GGUF candidate pack/extra4 — HTTP 503',
    ] : [])
    assert.deepEqual([...remaining], [])
  }
})

test('a discovery page missing the requested metadata cannot look like a healthy empty search', async () => {
  const db = fixture()
  const baseline = await db.run()
  db.candidates = [{ id: 'pack/new', tags: ['gguf'] }, { id: 'other/vendor', tags: ['gguf'] }]
  const failed = await db.run({ now: () => later })
  assert.match(failed.notice.body, /GGUF discovery.*invalid discovery results/)
  assert.deepEqual(failed.notice.state, baseline.notice.state)
  assert.equal(failed.activity.days.length, 2)

  // A valid page without eligible publishers or popular models needs no review.
  db.candidates = [{ ...candidate, id: 'other/vendor' }, { ...candidate, id: 'pack/new', likes: 0 }]
  const recovered = await db.run({ now: () => later })
  assert.deepEqual(recovered.report.candidates, [])
  assert.deepEqual(recovered.report.issues, [])
  assert.equal(db.issues[0].state, 'closed')
})

test('a mixed discovery page flags missing candidate metadata without losing healthy results', async () => {
  const db = fixture()
  db.candidates = [{ ...candidate, id: 'elsewhere/vendor' }]
  await db.run()
  const incomplete = { ...candidate, id: 'pack/new', downloads: undefined }
  db.candidates.push(incomplete, candidate)
  const partial = await db.run({ now: () => later })
  assert.deepEqual(partial.report.issues, ['GGUF discovery pack/new — missing or invalid metadata'])
  assert.match(partial.notice.body, /GGUF discovery pack\/new/)
  assert.deepEqual(partial.notice.state.pending, [other])
  assert.deepEqual(partial.notice.state.seen, [other])
  assert.ok(!db.calls.some(c => c.url.includes('/pack/new/')))

  for (const bad of [{ likes: -1 }, { sha: 'bad' }, { gated: null }, { disabled: undefined }, { private: 0 },
    { tags: ['gguf', null] }]) {
    db.candidates = [candidate, { ...candidate, id: 'pack/new', ...bad }]
    const failed = await db.run({ now: () => later })
    assert.deepEqual(failed.report.issues, partial.report.issues)
  }
  const excluded = [
    { id: weights }, { id: 'other/new' }, { id: 'pack/new-mmproj' }, { likes: 0 },
    { downloads: 99, likes: null }, { private: true }, { disabled: true }, { gated: 'auto' },
    { tags: [] }, { pipeline_tag: 'image-generation' },
  ].map((change, i) => ({ ...incomplete, id: 'pack/skip' + i, ...change }))
  db.candidates = [candidate, { ...incomplete, downloads: 100 }, ...excluded]
  db.sources['pack/new/revision/' + a] = { ...metadata('pack/new'), siblings: [file(first)] }
  const next = await db.run({ now: () => later })
  assert.deepEqual(next.report.issues, [])
  assert.deepEqual(next.notice.state.pending, [other, 'pack/new'])
})

test('a partial split stays eligible until its complete revision arrives in any order', async () => {
  const db = fixture()
  const part = (index, row) => file({ ...row, source: 'dir/model-Q4_K_M-' + index + '-of-00002.gguf' })
  const one = part('00001', first)
  const two = part('00002', second)
  const listing = db.sources[other + '/revision/' + a]
  for (const siblings of [
    [one], [two], [one, one], [one, two, two], [one, { ...two, lfs: one.lfs, size: one.size }],
    [one, { ...two, lfs: null }], [one, { ...two, size: two.size + 1 }],
    [one, { ...two, rfilename: two.rfilename.replace('dir/', 'Dir/') }],
    [one, { ...two, rfilename: two.rfilename.replace('of-00002', 'of-00003') }],
    [one, part('00003', second)], [one, part('00000', second)], [part('1', first)],
    [{ ...one, rfilename: 'model-1-of-2.gguf' }], [{ ...one, rfilename: 'model-00001-OF-00002.gguf' }],
    [one, { ...two, rfilename: 'dir/model-Q4_K_M.gguf' }], [file(first), file(first)],
  ]) {
    listing.siblings = siblings
    const failed = await db.run()
    assert.deepEqual(failed.report.candidates, [])
    assert.deepEqual(failed.notice.state.seen, [])
    assert.deepEqual(failed.notice.state.pending, [])
    assert.match(failed.notice.body, /GGUF candidate pack\/other.*No GGUF/)
  }
  db.candidates[0] = { ...candidate, sha: b }
  db.sources[other + '/revision/' + b] = { ...metadata(other), sha: b, siblings: [two, one] }
  const complete = await db.run({ now: () => later })
  assert.deepEqual(complete.report.issues, [])
  assert.deepEqual(complete.notice.state.pending, [other])
  assert.deepEqual(complete.notice.state.seen, [other])
})

test('an incomplete precision does not hide a separate complete file in the same repository', async () => {
  const db = fixture()
  db.sources[other + '/revision/' + a].siblings = [
    file({ ...first, source: 'other-Q4_K_M-00001-of-00002.gguf' }), file(second),
  ]
  const result = await db.run()
  assert.deepEqual(result.report.candidates, [other])
  assert.deepEqual(result.report.issues, [])
})

test('conflicting middle shards cannot consume a review before an independent set arrives', async () => {
  // Same capture as native/src/index/hub/tests.rs. Simulate only the three
  // conflicting sets arriving first, then the complete 77-entry response.
  const capture = JSON.parse(readFileSync(new URL('../native/src/index/hub/tests/flash-next.json', import.meta.url)))
  const { id, sha, siblings } = capture
  const conflicts = siblings.filter(f => /^(Q8_0|UD-Q5_K_XL|UD-Q6_K_XL)\//.test(f.rfilename))
  assert.equal(conflicts.length, 18)
  const db = fixture()
  const source = 'unsloth/base'
  const catalog = { ...data, models: [{ ...entry, source }], families: [{ source, links: [link(card)] }] }
  db.sources[source] = { ...metadata(source), likes: 20 }
  db.candidates = [{ ...candidate, id: weights }]
  await db.run({ now: () => '2026-12-13T11:17:00Z' }, catalog)
  db.candidates = [{ ...candidate, id, sha: a, pipeline_tag: capture.pipeline_tag }, candidate]
  db.sources[id + '/revision/' + a] = { ...capture, sha: a, siblings: conflicts }
  const initial = await db.run({ now: () => '2026-12-14T11:17:00Z' }, catalog)
  assert.deepEqual(initial.report.candidates, [other])
  assert.deepEqual(initial.notice.state.seen, [other])
  assert.deepEqual(initial.notice.state.pendingRevisions, { [other]: a })
  assert.match(initial.notice.body, /GGUF candidate unsloth\/Qwen3\.8-Flash-Next-GGUF.*conflict/i)

  db.candidates[0].sha = sha
  db.sources[id + '/revision/' + sha] = capture
  const recovered = await db.run({ now: () => '2026-12-15T11:17:00Z' }, catalog)
  assert.deepEqual(recovered.report.issues, [])
  assert.deepEqual(recovered.report.candidateRevisions, { [id]: sha })
  assert.deepEqual(recovered.notice.state.pendingRevisions, { [other]: a, [id]: sha })
  assert.ok(db.issues[0].body.includes('/' + other + '/tree/' + a))
  assert.ok(db.issues[0].body.includes('/' + id + '/tree/' + sha))
  assert.doesNotMatch(db.issues[0].body, /conflict/i)
  assert.equal(db.calls.filter(c => c.url.startsWith(hub + '/' + id + '/revision/')).length, 2)
  assert.equal(recovered.activity.days.length, 3)
})

test('complete sets may share only an identical tail starting at the same later position', async () => {
  const db = fixture()
  const listing = db.sources[other + '/revision/' + a]
  const parts = (stem, hashes) => [...hashes].map((hash, i) => file({ ...first, sha256: hash.repeat(64),
    source: stem + '-0000' + (i + 1) + '-of-0000' + hashes.length + '.gguf' }))
  const left = parts('Model-Q4_K_M', 'abc')
  const right = parts('Model-Q8_0', 'dbc')
  const local = file({ ...first, source: 'dir/model-Q4_K_M.gguf' })
  for (const siblings of [
    [...left, ...parts('Model-Q8_0', 'ade')],
    [...left, ...parts('Model-Q8_0', 'db')],
    [...left, ...parts('Model-Q8_0', 'dc')],
    [...left, ...right, ...parts('Model-Q6_K', 'ebf')],
    [...left, ...right.slice(0, 2), { ...right[2], size: 130, lfs: { ...right[2].lfs, size: 130 } }],
    [local, file({ ...first, source: 'alias-Q8_0.gguf' })],
    [local, file({ ...second, bytes: first.bytes, source: 'other/MODEL-q4_k_m.gguf' })],
  ]) {
    listing.siblings = siblings
    const result = await db.run()
    assert.deepEqual(result.report.candidates, [])
    assert.deepEqual(result.notice.state.seen, [])
    assert.match(result.notice.body, /conflict/i)
  }
  listing.siblings = [...left, ...right].reverse()
  const result = await db.run()
  assert.deepEqual(result.report.issues, [])
  assert.deepEqual(result.report.candidates, [other])
})

test('a projector-only upload stays eligible when its model follows', async () => {
  const db = fixture()
  db.candidates = [{ ...candidate, pipeline_tag: 'image-text-to-text' },
    { ...candidate, id: 'pack/model-MMPROJ-GGUF' }]
  const extras = ['mmproj-F16.gguf', 'vision/MMProjQwen-Q8_0.gguf', 'projectors/image.gguf',
    'adapter/model.gguf', 'model-LoRA.gguf'].map(source => file({ ...first, source }))
  db.sources[other + '/revision/' + a].siblings = extras
  const baseline = await db.run()
  assert.deepEqual(baseline.report.candidates, [])
  assert.deepEqual(baseline.notice.state.seen, [])
  assert.match(baseline.notice.body, /GGUF candidate pack\/other.*No GGUF/)
  assert.ok(!db.calls.some(c => c.url.includes('model-MMPROJ-GGUF')))

  db.candidates[0].sha = b
  db.sources[other + '/revision/' + b] = { ...metadata(other), sha: b,
    siblings: [...extras, file({ ...second, source: 'model-Vision-Instruct-Q4_K_M.gguf' })] }
  const next = await db.run({ now: () => later })
  assert.deepEqual(next.report.candidates, [other])
  assert.deepEqual(next.notice.state.pending, [other])
  assert.deepEqual(next.report.issues, [])
})

test('a conflicting pinned identity or task leaves the next GGUF revision eligible', async () => {
  const db = fixture()
  const pin = other + '/revision/'
  const listing = { ...db.sources[pin + a], modelId: other, pipeline_tag: 'text-generation',
    tags: ['gguf', 'text-generation'], siblings: [file({ ...first, source: 'Name-Q4_K_M.gguf' })] }
  for (const conflict of [{ modelId: 'different/repo' }, { pipeline_tag: 'text-to-image' }]) {
    db.sources[pin + a] = { ...listing, ...conflict }
    const failed = await db.run()
    assert.deepEqual(failed.report.candidates, [])
    assert.deepEqual(failed.notice.state.seen, [])
    assert.deepEqual(failed.notice.state.pending, [])
    assert.match(failed.notice.body, /GGUF candidate pack\/other/)
    assert.equal(failed.report.stats.verified, 2)
  }
  db.candidates = [{ ...candidate, sha: b }]
  db.sources[pin + b] = { ...listing, sha: b, pipeline_tag: 'image-text-to-text' }
  const next = await db.run({ now: () => later })
  assert.deepEqual(next.report.issues, [])
  assert.deepEqual(next.notice.state.pendingRevisions, { [other]: b })
  assert.deepEqual(next.notice.state.seen, [other])
})

test('adapter tags on either Hub response leave a later standalone revision eligible', async () => {
  const tags = ['adapter', 'lora', 'peft', 'base_model:adapter:studio/Name']
  for (const fromSearch of [true, false]) {
    const db = fixture()
    const listing = db.sources[other + '/revision/' + a]
    listing.siblings = [file({ ...first, source: 'Name-Q4_K_M.gguf' })]
    for (const tag of tags) {
      db.calls.length = 0
      const tagged = ['gguf', tag]
      db.candidates = [{ ...candidate, tags: fromSearch ? tagged : ['gguf'] }]
      listing.tags = fromSearch ? ['gguf'] : tagged
      const skipped = await db.run()
      assert.deepEqual(skipped.report.candidates, [])
      assert.deepEqual(skipped.report.issues, [])
      assert.deepEqual(skipped.notice.state.seen, [])
      assert.deepEqual(skipped.notice.state.pending, [])
      assert.equal(db.calls.filter(c => c.url.includes('/' + other + '/revision/')).length, fromSearch ? 0 : 1)
    }
    const allowed = ['gguf', 'adapters', 'lora-style', 'peft-model', 'base_model:quantized:studio/Name']
    db.candidates = [{ ...candidate, sha: b, tags: allowed }]
    db.sources[other + '/revision/' + b] = { ...listing, sha: b, tags: allowed }
    const next = await db.run({ now: () => later })
    assert.deepEqual(next.report.issues, [])
    assert.deepEqual(next.report.candidates, [other])
    assert.deepEqual(next.notice.state.pending, [other])
    assert.deepEqual(next.notice.state.seen, [other])
  }
})

test('declared adapters do not displace valid reviews within the five revision requests', async () => {
  const db = fixture()
  const ids = [...'ABCDEF'].map(letter => 'pack/' + letter)
  db.candidates = [{ ...candidate, tags: ['gguf', 'lora'] }, ...ids.map(id => ({ ...candidate, id }))]
  for (const [i, id] of ids.entries()) {
    const tags = i < 2 ? ['gguf', 'peft'] : ['gguf']
    db.sources[id + '/revision/' + a] = { ...metadata(id), tags, siblings: [file({ ...first, bytes: 24 })] }
  }
  const result = await db.run()
  const probes = db.calls.filter(c => c.url.startsWith(hub + '/pack/') &&
    c.url.includes('/revision/') && !c.url.includes(weights))
  assert.deepEqual(probes.map(c => c.url), ids.slice(0, 5).map(id => hub + '/' + id + '/revision/' + a + '?blobs=true'))
  assert.deepEqual(result.report.issues, [])
  assert.deepEqual(result.report.candidates, ids.slice(2, 5))
  assert.deepEqual(result.notice.state.seen, ids.slice(2, 5))
})

test('auxiliary files and implausible part sizes cannot consume a repository review', async () => {
  const db = fixture()
  const listing = db.sources[other + '/revision/' + a]
  const extras = ['tokenizer.gguf', 'Ngram/Name-Q8_0.gguf', 'model-MTP.gguf', 'model.VOCAB.gguf',
    'vision/Name-Q4_0.gguf', 'encoder-Q4_0.gguf', 'imatrix-Q4_0.gguf', 'clip-Q4_0.gguf',
    'controlnet.gguf', 'vae.gguf', 'aux/Name-Q4_0.gguf', 'audio.gguf', 'vocoder.gguf']
    .map(source => file({ ...first, source }))
  const split = [first, second].map((part, i) =>
    file({ ...part, source: 'Name-Q4_0-0000' + (i + 1) + '-of-00002.gguf' }))
  for (const tags of [null, 'peft', ['gguf', 0]]) {
    listing.tags = tags
    const failed = await db.run()
    assert.match(failed.notice.body, /Invalid GGUF tags/)
    assert.deepEqual(failed.notice.state.seen, [])
  }
  listing.tags = ['gguf']
  for (const bytes of [1, 23, 2_000_000_000_001]) {
    const bad = { ...split[1], size: bytes, lfs: { ...split[1].lfs, size: bytes } }
    listing.siblings = [...extras, split[0], bad, file({ ...first, bytes })]
    const failed = await db.run()
    assert.deepEqual(failed.report.candidates, [])
    assert.deepEqual(failed.notice.state.seen, [])
    assert.deepEqual(failed.notice.state.pending, [])
    assert.match(failed.notice.body, /GGUF candidate pack\/other.*No GGUF/)
  }
  db.candidates = [{ ...candidate, sha: b }]
  db.sources[other + '/revision/' + b] = { ...metadata(other), sha: b, siblings: [...extras,
    file({ ...second, source: 'Audiobook-TokenizerPlus-Q8_0.gguf', bytes: 2_000_000_000_000 })] }
  const next = await db.run({ now: () => later })
  assert.deepEqual(next.report.issues, [])
  assert.deepEqual(next.report.candidates, [other])
  assert.deepEqual(next.notice.state.pending, [other])
})

test('a newly indexed family leaves the pending list even if its case changed', async () => {
  const db = fixture()
  const alias = family.toUpperCase()
  const prior = { schema: 1, last: {}, changes: {}, seen: [alias, other], pending: [alias, other] }
  db.candidates = [{ ...candidate, id: alias }]
  const report = await collect(data, transport({ send: db.send }), { start: now, state: prior })
  assert.deepEqual(report.candidates, [])
  assert.deepEqual(report.issues, [])
  const notice = review(prior, report, true)
  assert.deepEqual(notice.state.pending, [other])
  assert.ok(!notice.body.includes(alias))
})

test('missing, duplicate, substituted or damaged pin metadata cannot verify both files', async () => {
  for (const edit of [
    info => info.siblings.pop(),
    info => info.siblings.push(file(first)),
    info => { info.siblings[0].rfilename = second.name },
    info => { info.siblings[0].size++ },
    info => { info.siblings[0].lfs.size++ },
    info => { info.siblings[0].lfs.sha256 = first.sha256 },
    info => { info.sha = b },
    info => { info.id = other },
    info => { info.modelId = other },
    info => { info.gated = true },
    info => { info.private = true },
  ]) {
    const db = fixture()
    edit(db.sources[weights + '/revision/' + a])
    const { report, notice } = await db.run({ mode: '--dry' })
    assert.ok(report.stats.verified < 2)
    assert.match(notice.body, /Pin pack\/model-GGUF/)
    assert.equal(report.likes[family], 0)
  }
})

test('invalid catalog inputs fail before visiting public sources', async () => {
  for (const edit of [
    data => { data.models[0].repo = 'host/../../secrets' },
    data => { data.models[0].source = 'absent/family' },
    data => { data.models[0].revision = '../main' },
    data => { data.models[0].files[0].source = '../file.gguf' },
    data => { data.tools[0].repo = 'owner/repo?malformed' },
    data => { data.tools[0].links[0].url = 'http://localhost/' },
    data => { data.families[0].links[0].url = 'https://github.com/repo/resolve/main/weights' },
  ]) {
    const input = structuredClone(data)
    edit(input)
    const db = fixture()
    await assert.rejects(collect(input, transport({ send: db.send })))
    assert.equal(db.calls.length, 0)
  }
})

test('untrusted URLs, redirects, large payloads, invalid JSON and timeouts fail closed', async () => {
  for (const url of [
    'file:///tmp/file', 'http://github.com/', 'https://github.com.evil.invalid/path',
    'https://github.com:444/path', 'https://user:pw@github.com/path', 'https://github.com/path?token=123',
    'https://github.com/../x', 'https://github.com/%2e%2e', 'https://github.com/weights.gguf',
    'https://github.com/x/releases/download/v1/asset', 'https://127.0.0.1/',
  ]) assert.throws(() => pageURL(url))
  const seen = []
  const net = transport({ token: 'fixture', send: async url => {
    seen.push(url)
    return response(302, { location: 'https://github.com/different' })
  } })
  await assert.rejects(net.page(doc), /redirect/)
  await assert.rejects(net.request(github + tool), /HTTP 302/)
  await assert.rejects(net.request(github + project + '/issues', 'POST', {}), /Write refused/)
  assert.deepEqual(seen, [doc, github + tool])
  for (const body of [
    new Response('{}', { headers: { 'content-length': '99999999' } }),
    new Response(' '.repeat(2 * 1024 * 1024 + 1)),
    new Response('<html>'), new Response(Uint8Array.of(0xff)),
  ]) await assert.rejects(transport({ send: async () => body }).request(github + tool), /response/)
  const slow = transport({ timeout: 1, send: (_, { signal }) => delay(500, null, { signal }) })
  await assert.rejects(slow.request(github + tool), /Timed out/)
})

test('same-day retries merge genuine counts, retain gaps and evict the oldest of 36 observed dates', () => {
  let current = sample(null, { likes: { [family]: 25 }, stars: {} }, now)
  current = sample(current, { likes: {}, stars: { [tool]: 0 } }, now)
  assert.deepEqual(current.days, [{ day: now.slice(0, 10), likes: { [family]: 25 }, stars: { [tool]: 0 } }])
  assert.equal(sample(current, { likes: {}, stars: {} }, later), current)
  const next = sample(current, { likes: {}, stars: { [tool]: 10 } }, later)
  assert.deepEqual(next.days[1].likes, {})
  assert.throws(() => sample(next, { likes: {}, stars: { [tool]: 15 } }, now), /backdate/)
  for (let day = 1; day <= 35; day++) {
    current = sample(current, { likes: { [family]: day }, stars: {} },
      new Date(Date.parse(now) + day * 2 * 86_400_000).toISOString())
  }
  assert.equal(current.days.length, 35)
  assert.equal(current.days[0].day, '2026-04-21')
  assert.equal(current.days.at(-1).likes[family], 35)
})

test('corrupt history, impossible dates, unsafe counts and injected state are rejected', () => {
  const row = { day: '2026-04-19', likes: { [family]: 5 }, stars: {} }
  const history = { schema: 1, asOf: now, days: [row] }
  validateActivity(history)
  for (const bad of [
    { ...history, schema: 2 }, { ...history, private: 'extra' }, { ...history, asOf: later },
    { ...history, days: [row, row] }, { ...history, days: [{ ...row, day: '2026-02-31' }, row] },
    { ...history, days: [{ ...row, day: '2026-04-20' }, row] },
    { ...history, days: [{ ...row, day: '1999-12-31' }, row] },
    ...['-org/name', 'org./name', 'org/-name', 'org/name.'].map(id =>
      ({ ...history, days: [{ ...row, likes: { [id]: 1 } }] })),
    ...[-1, 3.2, 2 ** 32, 1e30, null, '0'].map(value => ({ ...history, days: [{ ...row, stars: { [tool]: value } }] })),
  ]) assert.throws(() => validateActivity(bad))
  const state = { schema: 1, seen: [], pending: [], changes: {}, last: {} }
  validateState(state)
  for (const bad of [
    { ...state, pending: ['attacker/name\n@team'] },
    { ...state, last: { ['release/' + tool]: '<img src="unsafe">' } },
    { ...state, last: { ['family/' + family]: 'not-a-revision' } },
  ]) assert.throws(() => validateState(bad))
})

test('publishing is bound to the main workflow on the exact repository and fixed API', async () => {
  for (const override of [
    { GITHUB_ACTIONS: undefined }, { GITHUB_REPOSITORY_OWNER: 'fork' }, { GITHUB_REPOSITORY: 'fork/gauge' },
    { GITHUB_EVENT_NAME: 'pull_request_target' }, { GITHUB_REF: 'refs/heads/dev' },
    { GITHUB_WORKFLOW_REF: 'other.yml' }, { GITHUB_API_URL: 'https://example.invalid' },
    { GITHUB_SERVER_URL: 'https://example.invalid' }, { GITHUB_TOKEN: '' }, { GITHUB_SHA: 'main' },
  ]) {
    const db = fixture()
    await assert.rejects(db.run({ env: { ...environment, ...override } }), /main catalog workflow/)
    assert.equal(db.calls.length, 0)
  }
  const net = transport({ token: 'fixture', publish: true, send: async () => response(500) })
  await assert.rejects(net.request(github + tool + '/issues', 'POST', {}), /Write refused/)
  await assert.rejects(net.own('git/refs/heads/main', 'PATCH', {}), /Write refused/)
  await assert.rejects(net.own('contents/anything', 'PUT', {}), /Write refused/)
  await assert.rejects(net.own('git/refs', 'POST', { ref: 'refs/heads/main' }), /Write refused/)
  await assert.rejects(net.own('git/refs/heads/gauge-activity', 'PATCH', { force: true }), /Write refused/)
})

test('initial publication is an orphaned two-file tree and another day fast-forwards that branch only', async () => {
  const db = fixture()
  await db.run()
  const parent = db.head
  assert.equal(db.issues.length, 0)
  assert.deepEqual(db.writes().map(c => c.url.slice(own.length)),
    ['git/blobs', 'git/blobs', 'git/trees', 'git/commits', 'git/refs'])
  assert.deepEqual(db.writes().at(-2).body.parents, [])
  assert.deepEqual(db.writes().at(-1).body, { ref: 'refs/heads/gauge-activity', sha: parent })
  assert.deepEqual(db.tree.map(item => item.path), ['activity.json', 'state.json'])
  assert.equal(db.writes()[2].body.base_tree, undefined)
  const activity = JSON.parse(db.writes()[0].body.content)
  assert.deepEqual(Object.keys(activity), ['schema', 'asOf', 'days'])
  assert.doesNotMatch(JSON.stringify(activity), /candidate|token|error|release|message|path/)
  assert.equal(db.writes().length, 5)
  await db.run()
  assert.equal(db.writes().length, 5, 'A no-op rerun does not create a commit')
  db.tool.stargazers_count++
  const { activity: next } = await db.run({ now: () => later })
  assert.deepEqual(db.writes().at(-2).body.parents, [parent])
  assert.deepEqual(db.writes().at(-1).body, { sha: db.head, force: false })
  assert.equal(db.writes().at(-1).url, own + 'git/refs/heads/gauge-activity')
  assert.equal(next.days[0].stars[tool], 123)
  assert.equal(next.days[1].stars[tool], 124)
  assert.equal(db.issues.length, 0)
  for (const call of db.calls) {
    if (call.url.startsWith(github)) assert.equal(call.headers.Authorization, 'Bearer test-only-token')
    else assert.equal(call.headers.Authorization, undefined)
  }
  assert.ok(db.writes().every(c => c.url.startsWith(own)))
  assert.doesNotMatch(JSON.stringify(db.writes().map(c => c.body)) + db.log.join(), /test-only-token/)
})

test('changed family and weight revisions, edited release tag and new GGUF share one durable issue', async () => {
  const db = fixture()
  await db.run()
  db.sources[family].sha = b
  db.sources[weights].sha = b
  db.release.tag_name = 'v1.1'
  db.candidates = [{ ...candidate, id: 'pack/new' }]
  db.sources['pack/new/revision/' + a] = { ...metadata('pack/new'), siblings: [file(first)] }
  const { notice } = await db.run({ now: () => later })
  assert.equal(db.issues.length, 1)
  assert.equal(notice.changed.length, 3)
  assert.match(notice.body, /v1\.0 \(23\) to v1\.1 \(23\)/)
  assert.match(notice.body, /pack\/new/)
  const before = db.writes().length
  await db.run({ now: () => later })
  assert.equal(db.writes().length, before, 'No daily rewrite when the findings have not changed')
  db.override = url => url === github + tool + '/releases/latest' && response(503)
  const failed = await db.run({ now: () => later })
  assert.match(failed.notice.body, /HTTP 503/)
  assert.match(failed.notice.body, /v1\.0 \(23\) to v1\.1 \(23\)/)
  db.override = undefined
  db.issues[0].state = 'closed'
  const reviewed = await db.run({ now: () => later })
  assert.equal(reviewed.notice.active, false)
  assert.equal(db.issues[0].state, 'closed')
  db.release.tag_name = 'v1.2'
  await db.run({ now: () => later })
  assert.equal(db.issues.length, 1)
  assert.equal(db.issues[0].state, 'open')
  assert.match(db.issues[0].body, /v1\.1 \(23\) to v1\.2 \(23\)/)
  assert.equal(db.writes().filter(c => c.url === own + 'issues').length, 1)
})

test('release absence requires an accessible repository, and an outage cannot supply a count', async () => {
  const db = fixture()
  db.override = url => url.endsWith('/releases/latest') && response(404)
  const initial = await db.run()
  assert.equal(initial.notice.active, false)
  assert.equal(initial.notice.state.last['release/' + tool], 'No stable release')
  db.override = url => url.startsWith(github + tool) && response(404)
  const failure = await db.run({ now: () => later })
  assert.deepEqual(failure.report.issues, ['Tool ' + tool + ' — HTTP 404'])
  assert.equal(failure.report.watches['release/' + tool].value, null)
  assert.equal(failure.notice.state.last['release/' + tool], 'No stable release')
  assert.deepEqual(failure.activity.days[1].stars, {})
  db.override = undefined
  const retry = await db.run({ now: () => later })
  assert.match(retry.notice.body, /No stable release to v1\.0/)
  assert.equal(retry.activity.days[1].stars[tool], 123)
})

const cliRepo = 'QwenLM/qwen-code'
const cliKey = 'release/' + cliRepo
const cliPage = github + cliRepo + '/releases?per_page=12'
const cliRelease = (id, tag_name, day = '09') => ({
  id, tag_name, url: github + cliRepo + '/releases/' + id,
  draft: false, prerelease: false, published_at: '2025-03-' + day + 'T14:52:00Z',
})

function cliSource(db, page) {
  const input = structuredClone(data)
  input.tools.unshift({ id: 'qwen-code', repo: cliRepo, links: [link(doc)] })
  db.override = url => {
    if (url === github + cliRepo) return ok({ ...db.tool, full_name: cliRepo })
    if (url === cliPage) return Array.isArray(page) ? ok(page) : page
  }
  return input
}

async function cliCheck(page) {
  const db = fixture()
  const input = cliSource(db, page)
  const report = await collect(input, transport({ send: db.send }))
  assert.deepEqual(db.calls.filter(c => c.url.startsWith(github + cliRepo + '/')).map(c => c.url), [cliPage])
  assert.equal(report.watches['release/' + tool].value, 'v1.0 (23)')
  return report
}

test('Qwen Code checks the newest CLI publication, independently of repository release order', async () => {
  const rows = [
    cliRelease(9, 'v2.0.0', '07'),
    cliRelease(8, 'sdk-typescript-v1.0.0'),
    cliRelease(5, 'v0.19.3', '08'),
    cliRelease(7, 'desktop-v1.0.1'),
    cliRelease(6, 'v1.2.3-nightly.20250309'),
    cliRelease(4, 'v1.2.3-preview.1'),
    { ...cliRelease(3, 'v1.0.0'), prerelease: true },
    { ...cliRelease(2, 'v2.0.1'), draft: true, published_at: null },
    cliRelease(1, 'v0.19.2', '03'),
  ]
  for (const page of [rows, rows.toReversed()]) {
    const result = await cliCheck(page)
    assert.deepEqual(result.issues, [])
    assert.equal(result.watches[cliKey].value, 'v0.19.3 (5)')
  }
})

test('a delayed Qwen Code page cannot roll back an open review, even within one second', async () => {
  const db = fixture()
  let day = Date.parse(now)
  const check = async rows => {
    const result = await db.run({ now: () => new Date(day).toISOString() }, cliSource(db, rows))
    day += 86_400_000
    return result
  }
  const first = cliRelease(17, 'v1.0.0', '07')
  const current = cliRelease(18, 'v1.0.1', '07')
  await check([first])
  const open = await check([first, current])
  assert.equal(db.issues[0].state, 'open')
  assert.equal(open.notice.state.last[cliKey], 'v1.0.1 (18)')
  for (const row of [first, cliRelease(19, 'v1.1.0', '06'), first]) {
    const delayed = await check([row])
    assert.equal(db.issues[0].state, 'open')
    assert.deepEqual(delayed.notice.state, open.notice.state)
    assert.deepEqual(delayed.notice.changed, open.notice.changed)
    assert.match(delayed.report.issues[0], /older Qwen Code CLI release/)
    assert.equal(delayed.activity.days.at(-1).stars[cliRepo], 123)
  }
  // A later publication wins even if both its version and its ID are lower.
  // On the ordinary /latest route GitHub can also designate an earlier release.
  Object.assign(db.release, { id: 20, tag_name: 'v0.9', published_at: '2025-02-28T00:00:00Z' })
  const rollback = await check([current, cliRelease(16, 'v0.9.9', '08')])
  assert.deepEqual(rollback.report.issues, [])
  assert.equal(rollback.notice.state.last['release/' + tool], 'v0.9 (20)')
  assert.equal(rollback.notice.state.last[cliKey], 'v0.9.9 (16)')
  assert.match(rollback.notice.body, /v1\.0\.0 \(17\) to v0\.9\.9 \(16\)/)
  assert.equal(rollback.activity.days.length, 6)
})

test('legacy CLI state gains a publication date only from a verified release', async () => {
  const row = cliRelease(2, 'v1.0.2')
  const legacy = { schema: 1, last: { [cliKey]: 'v1.0.2 (2)' }, changes: {}, seen: [], pending: [] }
  validateState(legacy)
  const offline = review(legacy, await cliCheck(response(503)), false)
  assert.equal(offline.state.releaseDates, undefined)
  const current = review(offline.state, await cliCheck([row]), false)
  assert.deepEqual(current.changed, [])
  assert.deepEqual(current.state.releaseDates, { [cliKey]: row.published_at })
  for (const releaseDates of [null, [], { [cliKey]: '2025-02-30T01:00:00Z' },
    { [cliKey]: '9999-12-31T00:00:00Z' }, { ['release/' + tool]: row.published_at }])
    assert.throws(() => validateState({ ...current.state, releaseDates }))
  assert.throws(() => validateState({ ...current.state, last: {} }))
})

test('old SDK observations never become a CLI baseline, including when GitHub is down', async () => {
  const previous = review(undefined, await cliCheck([cliRelease(1, 'v1.0.0')]), false).state
  delete previous.releaseDates
  previous.last[cliKey] = 'sdk-typescript-v0.1.53 (482742252)'
  previous.changes[cliKey] = 'desktop-v0.1.52 (482742250)'
  validateState(previous)
  const outage = review(previous, await cliCheck(response(503)), true)
  assert.equal(outage.state.last[cliKey], undefined)
  assert.equal(outage.state.last['release/' + tool], 'v1.0 (23)')
  assert.match(outage.body, /HTTP 503/)
  const pending = structuredClone(previous)
  pending.changes[cliKey] = 'v1.0.0 (1)'
  assert.deepEqual(review(pending, await cliCheck(response(503)), true).changed, [])
  const migrated = review(previous, await cliCheck([cliRelease(2, 'v1.0.2')]), true)
  assert.equal(migrated.state.last[cliKey], 'v1.0.2 (2)')
  assert.deepEqual(migrated.changed, [])
  const next = review(migrated.state, await cliCheck([cliRelease(3, 'v1.1.0')]), false)
  assert.match(next.body, /CLI release QwenLM\/qwen-code changed from v1.0.2 \(2\) to v1.1.0 \(3\)/)
  assert.doesNotMatch(next.body, /sdk-typescript|desktop-v/)
})

test('invalid Qwen pages retain the last CLI observation without loosening ordinary release checks', async () => {
  const good = cliRelease(1, 'v1.0.0')
  const prior = review(undefined, await cliCheck([good]), false).state
  const atLimit = JSON.stringify([good]).padEnd(1024 * 1024)
  assert.deepEqual((await cliCheck(new Response(atLimit))).issues, [])
  const bad = [
    [], [good, good], response(404), ok(good), new Response(atLimit + ' '),
    Array.from({ length: 13 }, (_, i) => cliRelease(i + 1, 'v1.0.' + i)),
    ...['v1.0', 'v1.02.3', 'v3.1.0-beta', 'v1.2.3+foo', 'sdk-typescript-v1.0.1', 'desktop-v1.2.3']
      .map(tag => [cliRelease(3, tag)]),
    ...[
      { published_at: '2025-02-30T00:00:00Z' }, { published_at: '9999-02-26T00:00:00Z' },
      { published_at: '2025-02-26T00:00:00+01:00' }, { published_at: null }, { prerelease: null },
      { url: github + 'other/qwen-code/releases/2' }, { url: github + cliRepo + '/releases/3' },
    ].map(change => [good, { ...cliRelease(2, 'v2.0.0'), ...change }]),
  ]
  for (const page of bad) {
    const result = await cliCheck(page)
    assert.equal(result.watches[cliKey].value, null)
    assert.equal(result.issues.length, 1)
    assert.equal(review(prior, result, false).state.last[cliKey], prior.last[cliKey])
  }
  for (const change of [{ url: github + 'other/project/releases/23' }, { published_at: 'not a date' }]) {
    const db = fixture()
    Object.assign(db.release, change)
    const { report } = await db.run()
    assert.equal(report.watches['release/' + tool].value, null)
    assert.match(report.issues[0], /Invalid release metadata/)
  }
})

test('a Hub limit stops only that host, keeps old days intact and recovers without fake zeroes', async () => {
  const db = fixture()
  const initial = await db.run()
  db.override = url => {
    if (url.startsWith(hub)) return response(429)
    if (url.startsWith(github + tool)) return response(503)
  }
  db.calls.length = 0
  const failed = await db.run({ now: () => later })
  assert.deepEqual(failed.activity, initial.activity)
  assert.match(failed.notice.body, /Rate limited/)
  assert.equal(db.calls.filter(c => c.url.startsWith(hub)).length, 1)
  assert.equal(db.calls.filter(c => c.url.startsWith(github + tool)).length, 1)
  assert.equal(db.issues.length, 1)
  assert.equal(db.writes().length, 1)
  db.override = undefined
  const result = await db.run({ now: () => later })
  assert.equal(result.activity.days.length, 2)
  assert.equal(db.issues.length, 1)
  assert.equal(db.issues[0].state, 'closed')
})

test('a GitHub limit stops the entire refresh from contacting its API again until the next run', async () => {
  const db = fixture()
  const initial = await db.run()
  const head = db.head
  const privateText = 'private-value\n::warning::' + environment.GITHUB_TOKEN
  for (const options of [{ mode: '--dry', env: {} }, { mode: '--dry' }, { mode: '--publish' }]) {
    for (const limited of [
      response(429, { 'retry-after': '60' }),
      response(403, { 'x-ratelimit-remaining': '0' }),
      response(403, { 'retry-after': '30', 'x-ratelimit-remaining': '99' }),
      response(503, { 'retry-after': 'Tue, 15 Dec 2026 11:00:22 GMT' }),
      new Response('You have exceeded a secondary rate limit. ' + privateText, { status: 403 }),
      Response.json({ message: 'You have exceeded a secondary rate limit. ' + privateText }, { status: 403 }),
      Response.json({ message: 'API rate limit exceeded for ' + privateText }, { status: 403 }),
      Response.json({ message: 'You have exceeded a secondary rate limit.' },
        { status: 403, headers: { 'x-ratelimit-remaining': '24' } }),
      Response.json(db.tool, { headers: { 'x-ratelimit-remaining': '0' } }),
    ]) {
      db.calls.length = 0
      db.log.length = 0
      db.override = url => url === github + tool && limited
      await assert.rejects(db.run({ ...options, now: () => later }), { message: 'Rate limited' })
      const api = db.calls.filter(c => c.url.startsWith(github))
      assert.equal(api.at(-1).url, github + tool)
      assert.equal(api.filter(c => c.url === github + tool).length, 1)
      assert.ok(db.calls.some(c => c.url.startsWith(hub + '?')))
      assert.deepEqual(db.writes(), [])
      assert.equal(db.head, head)
      assert.deepEqual(db.issues, [])
      assert.doesNotMatch(db.log.join(), /private-value|::warning::|test-only-token/)
    }
  }
  db.override = undefined
  const recovered = await db.run({ now: () => later })
  assert.deepEqual(recovered.activity.days, [...initial.activity.days,
    { day: later.slice(0, 10), likes: { [family]: 0 }, stars: { [tool]: 123 } }])
})

test('a final history read that uses the last GitHub request also stops the scan', async () => {
  const db = fixture()
  const refURL = own + 'git/ref/heads/gauge-activity'
  db.override = url => url === refURL && response(404, { 'x-ratelimit-remaining': '0' })
  await assert.rejects(db.run(), /Rate limited/)
  assert.deepEqual(db.calls.filter(c => c.url.startsWith(github)).map(c => c.url), [refURL])
  assert.deepEqual(db.writes(), [])
})

test('a low GitHub balance during history reads keeps the last requests for publication', async () => {
  const db = fixture()
  const baseline = await db.run()
  const parent = db.head
  db.calls.length = 0
  // Five history reads, three review calls, one main check and four writes for a new daily sample.
  let remaining = 13
  const send = async (url, options) => {
    const reply = await db.send(url, options)
    if (url.startsWith(github)) reply.headers.set('x-ratelimit-remaining', String(--remaining))
    return reply
  }
  const next = await db.run({ now: () => later, send })
  assert.equal(remaining, 0)
  assert.equal(db.calls.filter(c => c.url === own + 'git/ref/heads/main').length, 1)
  assert.equal(db.calls.some(c => c.url.startsWith(github + tool)), false)
  assert.match(db.issues[0].body, /Tool vendor\/tool.*reserved for publication/)
  assert.deepEqual(next.notice.state, baseline.notice.state)
  assert.deepEqual(next.activity.days[1], { day: later.slice(0, 10), likes: { [family]: 0 }, stars: {} })
  assert.notEqual(db.head, parent)
  assert.equal(db.writes().at(-1).url, own + 'git/refs/heads/gauge-activity')
})

test('a denied tool and a low positive scan allowance both leave GitHub publication available', async () => {
  for (const [reply, reason] of [
    [Response.json({ message: 'Resource not accessible by integration' }, { status: 403 }), /HTTP 403/],
    [Response.json({ message: 'Repository access denied. private-value' }, { status: 403 }), /HTTP 403/],
    [Response.json(fixture().tool, { headers: { 'x-ratelimit-remaining': '24' } }), /reserv/i],
  ]) {
    const db = fixture()
    db.override = url => url === github + tool && reply
    const { report, notice } = await db.run()
    assert.equal(report.issues.length, 1)
    assert.match(notice.body, reason)
    assert.doesNotMatch(db.log.join() + notice.body, /private-value/)
    assert.equal(db.calls.some(c => c.url.endsWith('/releases/latest')), false)
    assert.equal(db.issues.length, 1)
    assert.ok(db.head)
  }
})

test('midnight, legacy failures and malformed counts generate a review without an empty branch', async () => {
  const db = fixture()
  const times = [now, later]
  const result = await db.run({ now: () => times.shift(), env: {
    ...environment, GAUGE_PROVIDER_CHECK: 'failure', GITHUB_EVENT_NAME: 'workflow_dispatch',
  } })
  assert.match(result.notice.body, /crossed UTC midnight/)
  assert.match(result.notice.body, /dashboard provider/)
  assert.equal(db.head, undefined)
  db.sources[family].likes = -1
  db.tool.stargazers_count = '7'
  const empty = await db.run()
  assert.equal(empty.activity, undefined)
  assert.equal(db.issues.length, 1)
  assert.match(db.issues[0].body, /missing or invalid like count/)
  assert.match(db.issues[0].body, /missing or invalid star count/)
  assert.equal(db.head, undefined)
})

test('malicious tags, candidate names and network errors cannot appear in public writes or logs', async () => {
  const db = fixture()
  const bad = 'attacker\n::warning::@everyone'
  db.release.tag_name = bad
  db.sources[family].likes = bad
  db.candidates = [
    { ...candidate, id: 'pack/' + bad }, { ...candidate, id: 'unreviewed/other' },
    { ...candidate, gated: true }, { ...candidate, likes: 0 }, { ...candidate, downloads: -1 },
    { ...candidate, pipeline_tag: 'image-generation' }, { ...candidate, id: weights },
  ]
  db.override = url => { if (url === doc) throw new Error(bad) }
  const { report, notice } = await db.run()
  assert.deepEqual(report.candidates, [])
  assert.match(notice.body, /Invalid release metadata/)
  assert.match(notice.body, /Connection failed/)
  assert.doesNotMatch(JSON.stringify(db.writes()) + db.log.join(), /attacker|::warning|@everyone/)
})

test('issue detection ignores spoofed authors and pull requests and stops on ambiguous matches', async () => {
  const valid = {
    title: 'Review catalog sources', body: marker, state: 'closed', number: 5,
    repository_url: github + project, user: { login: 'github-actions[bot]', type: 'Bot' },
  }
  const impostor = { ...valid, user: { type: 'User', login: 'stranger' } }
  const found = await findIssue(async path => path.endsWith('page=1')
    ? Array(20).fill(impostor) : [{ ...valid, pull_request: {} }, valid])
  assert.equal(found.number, 5)
  for (const list of [
    [valid, valid], [{ ...valid, number: -3 }], [{ ...valid, repository_url: github + 'fork/gauge' }],
    [{ ...valid, body: 'manually replaced' }], Array(20).fill(impostor),
  ]) await assert.rejects(findIssue(async () => list))
})

test('a missing issue is not an acknowledgement of a saved change or a pinned candidate', async () => {
  for (const kind of ['change', 'candidate']) {
    const db = fixture()
    await db.run()
    if (kind === 'change') db.release.tag_name = 'v2'
    else {
      db.candidates = [{ ...candidate, id: 'pack/new' }]
      db.sources['pack/new/revision/' + a] = { ...metadata('pack/new'), siblings: [file(first)] }
    }
    const pending = await db.run({ now: () => later })
    assert.equal(pending.notice.active, true)
    const saved = structuredClone(db.issues)
    const parent = db.head
    db.calls.length = 0
    db.override = url => url.startsWith(own + 'issues?') && ok([])
    await assert.rejects(db.run({ now: () => '2026-07-20T10:00:00Z' }), /Missing catalog review issue/)
    assert.deepEqual(db.writes(), [])
    assert.equal(db.head, parent)
    db.override = undefined
    const resumed = await db.run({ now: () => '2027-04-22T10:00:00Z' })
    assert.deepEqual(resumed.notice, pending.notice)
    assert.deepEqual(db.issues, saved)
    assert.deepEqual(resumed.activity.days.map(row => row.day), ['2026-04-19', '2026-04-20', '2027-04-22'])
  }
})

const candidateId = 'pack/arrived'
function listing(db, revision, id = candidateId) {
  db.candidates = revision ? [{ ...candidate, id, sha: revision }] : []
  if (revision) db.sources[id + '/revision/' + revision] = {
    ...metadata(id), sha: revision, siblings: [file({ ...first, source: 'arrived-Q4_K_M.gguf' })],
  }
}
const third = () => '2026-04-21T10:00:00.000Z'

test('a delivered pin survives a lost response or branch write and a different Trending page', async () => {
  for (const failure of ['blob', 'status', 'partial', 'disconnect']) for (const next of [undefined, b]) {
    const db = fixture()
    await db.run()
    listing(db, a)
    const send = async (url, options) => {
      if (failure === 'blob' && url === own + 'git/blobs') return response(503)
      const reply = await db.send(url, options)
      if (url !== own + 'issues' || failure === 'blob') return reply
      if (failure === 'status') return response(503)
      if (failure === 'partial') return new Response('{"number":5', { status: 201 })
      throw Error('disconnected')
    }
    await assert.rejects(db.run({ now: () => later, send }), /HTTP 503|Invalid JSON response|Connection failed/)
    assert.equal(db.issues.length, 1)
    assert.ok(db.issues[0].body.includes('/tree/' + a))
    listing(db, next)
    const resumed = await db.run({ now: third })
    assert.deepEqual(resumed.notice.state.pending, [candidateId])
    assert.deepEqual(resumed.notice.state.pendingRevisions, { [candidateId]: a })
    assert.equal(db.issues[0].state, 'open')
    assert.ok(db.issues[0].body.includes('/tree/' + a))
    assert.ok(!db.issues[0].body.includes('/tree/' + b))
    assert.equal(db.writes().filter(c => c.url === own + 'issues').length, 1)
  }
})

test('recovery carries the original pins through another lost write and a revision hint', async () => {
  const db = fixture()
  await db.run()
  listing(db, a)
  await db.run({ now: () => later })
  const parent = db.head
  db.override = url => url === own + 'git/blobs' && response(503)
  for (const id of ['pack/another', 'pack/one-more']) {
    listing(db, b, id)
    db.candidates.push({ ...candidate, id: candidateId, sha: b })
    await assert.rejects(db.run({ now: third }), /HTTP 503/)
    assert.match(db.issues[0].body, /Hub also lists/)
    assert.equal(db.head, parent)
  }
  db.override = undefined
  listing(db)
  db.issues[0].body = db.issues[0].body.replaceAll('\n', '\r\n')
  const result = await db.run({ now: third })
  assert.deepEqual(result.notice.state.pendingRevisions, {
    [candidateId]: a, 'pack/another': b, 'pack/one-more': b,
  })
  assert.doesNotMatch(db.issues[0].body, /Hub also lists/)
})

test('a repeated release change cannot be settled by the first acknowledgement', async () => {
  const db = fixture()
  await db.run()
  const update = async tag => {
    db.release.tag_name = tag
    return db.run({ now: () => later })
  }
  const firstNotice = await update('v2')
  db.issues[0].state = 'closed'
  const firstClosure = structuredClone(db.issues[0])
  await update('v2')
  await update('v1.0')
  db.issues[0].state = 'closed'
  await update('v1.0')
  const repeat = await update('v2')
  assert.deepEqual(firstNotice.notice.changed, repeat.notice.changed)
  assert.equal(repeat.notice.active, true)
  assert.notEqual(db.issues[0].body, firstClosure.body)
  db.calls.length = 0
  db.override = url => url === own + 'issues/5' && ok(firstClosure)
  await assert.rejects(update('v2'), /does not match/)
  assert.deepEqual(db.writes(), [])
  db.override = undefined
  assert.deepEqual((await update('v2')).notice.changed, firstNotice.notice.changed)
})

test('a saved publication identifies one issue and one exact body', () => {
  const state = { schema: 1, last: {}, changes: {}, seen: [], pending: [] }
  const receipt = { issue: 6, digest: 'a'.repeat(64) }
  validateState({ ...state, delivery: receipt })
  for (const delivery of [
    null, [], { ...receipt, issue: 0 }, { ...receipt, issue: 1.1 }, { ...receipt, issue: 2 ** 53 },
    { ...receipt, digest: 'A'.repeat(64) }, { ...receipt, digest: [receipt.digest] },
    { ...receipt, digest: 'a'.repeat(65) }, { ...receipt, other: true },
  ]) assert.throws(() => validateState({ ...state, delivery }), /Invalid review delivery/)
})

test('only complete, unique pins in the pending section can be restored', () => {
  const previous = { state: { schema: 1, last: {}, changes: {}, seen: [], pending: [] },
    files: { 'state.json': { sha: a } } }
  const notice = review(previous.state, { watches: {}, issues: [], indexed: [], candidates: [candidateId],
    candidateRevisions: { [candidateId]: a } }, false)
  const body = message(previous, null, notice)
  const unchanged = { state: 'open', body }
  assert.deepEqual(reconcile(previous, unchanged).state, notice.state)
  assert.deepEqual(reconcile(previous, unchanged).state.pendingRevisions, { [candidateId]: a })
  assert.throws(() => reconcile(previous, { ...unchanged, body: body + 'x' }), /Unconfirmed/)
  for (const appended of [' · Hub also lists unverified', '\n' + body.split('\n').at(-1), '\n- other']) {
    const bad = message(previous, null, { ...notice, body: notice.body + appended })
    assert.throws(() => reconcile(previous, { ...unchanged, body: bad }), /pending/)
  }
})

test('a missing activity branch cannot reset or close a known issue', async () => {
  const db = fixture()
  await db.run()
  listing(db, a)
  await db.run({ now: () => later })
  const saved = structuredClone(db.issues)
  listing(db)
  db.calls.length = 0
  db.override = url => url === own + 'git/ref/heads/gauge-activity' && response(404)
  await assert.rejects(db.run({ now: third }), /Missing source history|does not match/)
  assert.deepEqual(db.writes(), [])
  assert.deepEqual(db.issues, saved)
  db.override = undefined
  const recovered = await db.run({ now: third })
  assert.deepEqual(recovered.notice.state.pendingRevisions, { [candidateId]: a })
})

const lostWrite = db => (url, opts) => url === own + 'git/blobs' ? response(503) : db.send(url, opts)

test('a delivered CLI change survives the previous release or an unavailable source on retry', async () => {
  const old = cliRelease(17, 'v1.0.0', '07')
  const current = cliRelease(18, 'v1.0.1', '08')
  for (const delayed of [[old], response(503)]) {
    const db = fixture()
    await db.run({}, cliSource(db, [old]))
    const parent = db.head
    const run = db.run({ now: () => later, send: lostWrite(db) }, cliSource(db, [current]))
    await assert.rejects(run, /HTTP 503/)
    assert.equal(db.head, parent)
    const next = await db.run({ now: third }, cliSource(db, delayed))
    assert.match(next.report.issues.join(), /older Qwen Code CLI release|HTTP 503/)
    assert.equal(next.notice.state.last[cliKey], 'v1.0.1 (18)')
    assert.equal(next.notice.state.releaseDates[cliKey], current.published_at)
    assert.equal(db.issues[0].state, 'open')
    assert.match(db.issues[0].body, /v1\.0\.0 \(17\) to v1\.0\.1 \(18\)/)
  }
})

function listingPage(db, ids) {
  db.candidates = ids.map(id => {
    db.sources[id + '/revision/' + a] = { ...metadata(id), siblings: [file(first)] }
    return { ...candidate, id }
  })
}

test('recovery reserves daily discovery slots for the next new files', async () => {
  const db = fixture()
  await db.run()
  const delivered = ['pack/one', 'pack/two', 'pack/three']
  listingPage(db, delivered)
  await assert.rejects(db.run({ now: () => later, send: lostWrite(db) }), /HTTP 503/)
  const fresh = ['pack/four', 'pack/five']
  listingPage(db, [...delivered, ...fresh])
  db.calls.length = 0
  const retry = await db.run({ now: third })
  assert.deepEqual(retry.report.candidates, fresh)
  for (const id of delivered) assert(!db.calls.some(c => c.url.startsWith(hub + '/' + id + '/')))
  db.candidates = []
  const after = await db.run({ now: third })
  assert.deepEqual(after.notice.state.pending, [...delivered, ...fresh])
})

test('a failed write after reopening an acknowledged full queue cannot resurrect its 100 entries', async () => {
  const db = fixture()
  let day = Date.parse(now)
  const tick = (send = db.send) => {
    const at = new Date(day).toISOString()
    day += 86_400_000
    return db.run({ now: () => at, send })
  }
  await tick()
  const ids = Array.from({ length: 100 }, (_, i) => 'pack/P' + i)
  for (let i = 0; i < ids.length; i += 3) {
    listingPage(db, ids.slice(i, i + 3))
    const result = await tick()
    assert.deepEqual(result.notice.state.pending, ids.slice(0, i + 3))
  }
  db.issues[0].state = 'closed'
  listing(db, b)
  await assert.rejects(tick(lostWrite(db)), /HTTP 503/)
  assert.equal(db.issues[0].state, 'open')
  assert.doesNotMatch(db.issues[0].body, /pack\/P0/)
  listingPage(db, ids.slice(-3))
  for (let i = 0; i < 3; i++) {
    const result = await tick()
    assert.deepEqual(result.notice.state.pending, [candidateId])
    assert.deepEqual(result.notice.state.pendingRevisions, { [candidateId]: b })
    assert.equal(result.activity.days.length, 35)
  }
})

test('a stale issue read cannot replace a delivery already visible on the issue list', async () => {
  const db = fixture()
  await db.run()
  listing(db, a, 'pack/initial')
  await db.run({ now: () => later })
  const previous = structuredClone(db.issues[0])
  listing(db, a, 'pack/following')
  await assert.rejects(db.run({ now: third, send: lostWrite(db) }), /HTTP 503/)
  listing(db, b, 'pack/next')
  db.calls.length = 0
  db.override = (url, opts) => url === own + 'issues/5' && opts.method === 'GET' && ok(previous)
  await assert.rejects(db.run({ now: third }), /Inconsistent catalog review/)
  assert.deepEqual(db.writes(), [])
  db.override = undefined
  const retry = await db.run({ now: third })
  assert.deepEqual(retry.notice.state.pending, ['pack/initial', 'pack/following', 'pack/next'])
})

test('one stale list after the first delivery cannot create a duplicate review', async () => {
  const db = fixture()
  await db.run()
  listing(db, a)
  await assert.rejects(db.run({ now: () => later, send: lostWrite(db) }), /HTTP 503/)
  listing(db, b, 'pack/next')
  db.calls.length = 0
  db.override = url => url.startsWith(own + 'issues?') && !url.includes('direction=asc') && ok([])
  await assert.rejects(db.run({ now: third }), /appeared during this check/)
  assert.deepEqual(db.writes(), [])
  assert.equal(db.issues.length, 1)
  db.override = undefined
  const retry = await db.run({ now: third })
  assert.deepEqual(retry.notice.state.pending, [candidateId, 'pack/next'])
})

test('a new page date alone cannot overwrite the base of an unconfirmed first delivery', async () => {
  const db = fixture()
  db.override = url => url === doc && response(200)
  await db.run()
  listing(db, a)
  await assert.rejects(db.run({ now: () => later, send: lostWrite(db) }), /HTTP 503/)
  const parent = db.head
  listing(db)
  db.calls.length = 0
  db.override = url => url.startsWith(own + 'issues?') && !url.includes('direction=asc') && ok([])
  await assert.rejects(db.run({ now: third }), /appeared during this check/)
  assert.deepEqual(db.writes(), [])
  assert.equal(db.head, parent)
  db.override = undefined
  const resumed = await db.run({ now: third })
  assert.deepEqual(resumed.notice.state.pendingRevisions, { [candidateId]: a })
  assert.equal(db.issues.length, 1)
})

test('a full review stays recoverable through a broad outage and hundreds of changed page dates', () => {
  const ids = Array.from({ length: 100 }, (_, i) => 'owner/' + hash('name' + i) + hash('file' + i))
  const keys = Array.from({ length: 220 }, (_, i) => 'page/' + createHash('sha256').update('url' + i).digest('hex'))
  const last = Object.fromEntries(keys.map(k => [k, later]))
  const changes = Object.fromEntries(keys.map(k => [k, now]))
  const pendingRevisions = Object.fromEntries(ids.map(id => [id, hash(id)]))
  const state = { schema: 1, seen: ids, pending: ids, last, changes, pendingRevisions }
  const watches = Object.fromEntries(keys.map((key, i) =>
    [key, { value: null, label: 'Official page ' + i }]))
  const issues = keys.map((_, i) => 'Official project page ' + i + ' — HTTP 503')
  const notice = review(state, { watches, indexed: [], candidates: [], issues }, true)
  const previous = { state, files: { 'state.json': { sha: a } } }
  const body = message(previous, null, notice)
  assert(body.length <= 65_536)
  assert.equal(body.match(/https:\/\/huggingface\.co\/owner\//g).length, ids.length)
  assert.deepEqual(reconcile(previous, { state: 'open', body }).state, state)
})

test('documentation rotates into spare requests even when every guaranteed slot belongs to a listing', async () => {
  const db = fixture()
  const models = Array.from({ length: 88 }, (_, i) => {
    const repo = 'pack/model-' + i
    db.sources[repo] = metadata(repo)
    db.sources[repo + '/revision/' + a] = { ...metadata(repo), siblings: entry.files.map(file) }
    return { ...entry, repo }
  })
  const tools = Array.from({ length: 12 }, (_, i) => ({ id: 'site' + i, repo: i === 0 ? tool : null,
    links: Array.from({ length: 16 }, (_, j) => link(doc + '/' + i + '/' + j)) }))
  const requested = new Set()
  for (const day of [0, 16]) {
    db.calls.length = 0
    const start = new Date(Date.parse(now) + day * 86_400_000).toISOString()
    const run = await collect({ ...data, models, tools }, transport({ send: db.send }), { start })
    assert.equal(run.stats.links, 282)
    assert.equal(run.stats.verified, 176)
    assert.equal(run.stats.skippedLinks, 16)
    assert(db.calls.length <= scanBudget)
    for (const c of db.calls) if (c.method === 'HEAD') requested.add(c.url)
  }
  assert.equal(requested.size, 282)
})

test('an old closure and an empty list cannot acknowledge a newer pin or create a duplicate issue', async () => {
  const db = fixture()
  await db.run()
  db.override = url => url === doc && response(502)
  await db.run({ now: () => later })
  db.override = undefined
  await db.run({ now: () => later })
  const closed = structuredClone(db.issues)
  assert.equal(closed[0].state, 'closed')
  db.override = url => url.startsWith(own + 'issues?') && ok([])
  listing(db, a)
  await db.run({ now: third })
  assert.equal(db.issues.length, 1)
  assert.equal(db.issues[0].state, 'open')
  db.override = url => url.startsWith(own + 'issues?') && ok(closed)
  listing(db, b)
  const pending = await db.run({ now: third })
  assert.deepEqual(pending.notice.state.pendingRevisions, { [candidateId]: a })
  db.calls.length = 0
  db.override = url => url.startsWith(own + 'issues?') ? ok(closed) : url === own + 'issues/5' && ok(closed[0])
  await assert.rejects(db.run({ now: third }), /does not match/)
  assert.deepEqual(db.writes(), [])
  assert.equal(db.issues[0].state, 'open')
  db.override = undefined
  for (let day = 1; day <= 40; day++) {
    const resumed = await db.run({ now: () => new Date(Date.parse(third()) + day * 86_400_000).toISOString() })
    assert.deepEqual(resumed.notice.state.pendingRevisions, { [candidateId]: a })
    assert.equal(resumed.activity.days.length, Math.min(35, day + 3))
  }
  assert.equal(db.issues.length, 1)
  db.issues[0].state = 'closed'
  const confirmed = await db.run({ now: () => '2026-06-01T10:00:00Z' })
  assert.deepEqual(confirmed.notice.state.pending, [])
  assert.ok(confirmed.notice.state.seen.includes(candidateId))
})

test('closing a full review remembers the oldest outstanding candidate', () => {
  const ids = Array.from({ length: 100 }, (_, i) => 'pack/P' + i)
  const state = { schema: 1, last: {}, changes: {}, seen: ids, pending: ids,
    pendingRevisions: Object.fromEntries(ids.map(id => [id, a])) }
  const report = { watches: {}, indexed: [ids.at(-1)], issues: [], candidates: ['pack/P100'],
    candidateRevisions: { 'pack/P100': b } }
  const full = review(state, report, true).state
  assert.equal(full.pending.length, 100)
  const closed = review(full, { ...report, candidates: [], candidateRevisions: {} }, false).state
  assert.deepEqual(closed.pending, [])
  assert.ok(closed.seen.includes(ids[0]))
  assert.ok(!closed.seen.includes(ids.at(-1)))
  const again = review(closed, { ...report, candidates: [ids[0]], candidateRevisions: { [ids[0]]: a } }, false)
  assert.equal(again.active, false)
})

test('a new index frees a slot for an earlier delivery before considering today’s candidates', () => {
  const ids = Array.from({ length: 100 }, (_, i) => 'pack/P' + i)
  const state = { schema: 1, last: {}, changes: {}, seen: ids, pending: ids }
  const previous = { state, files: { 'state.json': { sha: a } } }
  const report = { watches: {}, indexed: [ids[0]], issues: [], candidates: [candidateId],
    candidateRevisions: { [candidateId]: b } }
  const first = review(state, report, true)
  const recovered = reconcile(previous, { state: 'open', body: message(previous, null, first) })
  const next = review(recovered.state, { ...report, candidates: [other], candidateRevisions: { [other]: a } }, true)
  assert.deepEqual(next.state.pending, [...ids.slice(1), candidateId])
  assert.deepEqual(next.state.pendingRevisions, { [candidateId]: b })
  assert.ok(!next.state.seen.includes(other))
  assert.match(next.body, /queue full/)
})

test('either missing history file blocks writes and preserves the open review', async () => {
  for (const path of ['state.json', 'activity.json']) {
    const db = fixture()
    await db.run()
    db.release.tag_name = 'v2'
    await db.run({ now: () => later })
    assert.equal(db.issues[0].state, 'open')
    const saved = structuredClone(db.issues)
    db.tree = db.tree.filter(entry => entry.path !== path)
    db.calls.length = 0
    await assert.rejects(db.run({ now: () => later }), /Missing (source|activity) history/)
    assert.deepEqual(db.writes(), [])
    assert.deepEqual(db.issues, saved)
  }
})

test('only 32-bit popularity totals enter the feed, without restricting release IDs or file sizes', async () => {
  const db = fixture()
  const max = 0xffff_ffff
  db.release.id = max + 1
  db.tool.stargazers_count = max
  db.sources[family].likes = max
  const original = await db.run()
  assert.deepEqual(original.report.issues, [])
  assert.equal(original.activity.days[0].likes[family], max)
  assert.equal(original.activity.days[0].stars[tool], max)
  db.sources[family].likes++
  db.tool.stargazers_count = 5
  const retry = await db.run()
  assert.deepEqual(retry.report.likes, {})
  assert.match(retry.notice.body, /like count/)
  assert.equal(retry.activity.days[0].likes[family], max)
  assert.equal(retry.activity.days[0].stars[tool], 5)
  db.tool.stargazers_count = max + 1
  const failed = await db.run({ now: () => later })
  assert.deepEqual(failed.activity, retry.activity)
  assert.match(failed.notice.body, /star count/)
  db.sources[family].likes = 42
  const partial = await db.run({ now: () => later })
  assert.deepEqual(partial.activity.days[1], { day: '2026-04-20', likes: { [family]: 42 }, stars: {} })
  assert.throws(() => sample(null, { likes: { [family]: max + 1 }, stars: {} }, now), /Invalid sample/)
  const oversized = structuredClone(original.activity)
  oversized.days[0].likes[family]++
  assert.throws(() => validateActivity(oversized), /Invalid daily observations/)

  const input = structuredClone(data)
  input.models[0].files[0].bytes = max + 1
  db.sources[weights + '/revision/' + a].siblings[1] = file(input.models[0].files[0])
  const report = await collect(input, transport({ send: db.send }))
  assert.equal(report.stats.verified, 2)
})

test('a rejected repository cannot supply a release or overwrite the last verified tag', async () => {
  for (const bad of [{ full_name: 'other/tool' }, { private: true }, { archived: true }, { disabled: true }]) {
    const db = fixture()
    const baseline = await db.run()
    db.calls.length = 0
    Object.assign(db.tool, bad)
    db.release.tag_name = 'v9'
    const result = await db.run({ now: () => later })
    const key = 'release/' + tool
    assert.equal(db.calls.some(row => row.url.endsWith('/releases/latest')), false)
    assert.equal(result.report.watches[key].value, null)
    assert.equal(result.notice.state.last[key], baseline.notice.state.last[key])
    assert.equal(result.report.issues.length, 1)
    assert.doesNotMatch(result.notice.body, /v9/)
    assert.deepEqual(result.activity.days[1].stars, {})
  }
})

test('a malformed Last-Modified value leaves page history and healthy observations intact', async () => {
  const db = fixture()
  const baseline = await db.run()
  for (const value of ['Mon, 01 Jan 12345 00:00:00 GMT', 'not a date', 'Fri, 31 Feb 2026 00:00:00 GMT']) {
    db.override = url => url === doc && response(200, { 'last-modified': value })
    const result = await db.run({ now: () => later })
    assert.equal(result.report.issues.length, 1)
    assert.match(result.notice.body, /Invalid Last-Modified/)
    assert.deepEqual(result.notice.state.last, baseline.notice.state.last)
    assert.equal(result.activity.days[1].stars[tool], 123)
    assert.equal(result.activity.days[1].likes[family], 0)
  }
})

test('a foreign tree or corrupt stored blob never resets the history', async () => {
  for (const alter of [
    db => db.tree.push({ type: 'blob', path: 'README.md' }),
    db => { db.tree[0].mode = '120000' },
    db => { db.blobs.get(db.tree[0].sha).content = 'e30=' },
    db => { db.tree[0].size = 1024 * 1024 },
  ]) {
    const db = fixture()
    await db.run()
    alter(db)
    db.calls.length = 0
    await assert.rejects(db.run({ now: () => later }))
    assert.equal(db.writes().length, 0)
  }
})

test('a stale main checkout cannot erase a newer review or publish counts during an issue outage', async () => {
  const db = fixture()
  const current = structuredClone(data)
  const guide = doc + '/current'
  current.tools[0].links.push(link(guide))
  await db.run({}, current)
  const moved = url => url === guide && response(200, { 'last-modified': 'Mon, 20 Apr 2026 00:00:00 GMT' })
  db.override = moved
  const pending = await db.run({ now: () => later }, current)
  assert.equal(pending.notice.changed.length, 1)
  assert.equal(db.issues[0].state, 'open')
  const saved = structuredClone(db.issues)
  const parent = db.head
  const tomorrow = () => '2026-04-21T10:00:00.000Z'
  for (const outage of [false, true]) {
    db.calls.length = 0
    db.override = url => outage && url.startsWith(own + 'issues?') && response(503)
    const env = { ...environment, GITHUB_SHA: b, GITHUB_RUN_ATTEMPT: '2' }
    await assert.rejects(db.run({ now: tomorrow, env }), /no longer matches main/)
    assert.deepEqual(db.writes(), [])
    assert.deepEqual(db.issues, saved)
    assert.equal(db.head, parent)
  }
  db.override = moved
  const resumed = await db.run({ now: tomorrow }, current)
  assert.deepEqual(resumed.notice.changed, pending.notice.changed)
  assert.deepEqual(db.issues, saved)
  assert.notEqual(db.head, parent)
})

test('publication requires the exact main ref and a commit even if the SHA matches', async () => {
  for (const reply of [response(404), ok(ref(a)), ok({ ref: 'refs/heads/main', object: { type: 'tag', sha: a } })]) {
    const db = fixture()
    db.tool.archived = true
    db.override = url => url === own + 'git/ref/heads/main' && reply
    await assert.rejects(db.run(), /HTTP 404|Unexpected Git reference/)
    assert.deepEqual(db.writes(), [])
  }
})

test('a counts-only retry checks main again if an issue write failed during a new push', async () => {
  const db = fixture()
  await db.run()
  const parent = db.head
  db.release.tag_name = 'v2'
  db.calls.length = 0
  db.override = url => {
    if (url === own + 'issues') {
      db.main = b
      return response(503)
    }
  }
  await assert.rejects(db.run({ now: () => later }), /no longer matches main/)
  assert.deepEqual(db.writes().map(c => c.url), [own + 'issues'])
  assert.equal(db.head, parent)
})

test('a concurrent ref change, non-fast-forward or issue failure stops publication without a forced retry', async () => {
  const db = fixture()
  await db.run()
  const saved = db.head
  db.calls.length = 0
  let checked = 0
  db.override = url => url.endsWith('/git/ref/heads/gauge-activity') && ++checked > 1 && ok(ref(b))
  await assert.rejects(db.run({ now: () => later }), /changed during/)
  assert.equal(db.writes().length, 0)
  db.override = url => url.endsWith('/git/refs/heads/gauge-activity') && response(422)
  await assert.rejects(db.run({ now: () => later }), /HTTP 422/)
  assert.equal(db.writes().filter(c => c.method === 'PATCH').length, 1)
  assert.equal(db.writes().at(-1).body.force, false)
  assert.equal(db.head, saved)

  const denied = fixture()
  denied.tool.archived = true
  denied.override = url => url.endsWith('/issues') && response(403)
  await assert.rejects(denied.run(), /HTTP 403/)
  assert.equal(denied.head, undefined)
})

test('an issue outage keeps verified observations and retries unreported changes from the original state', async () => {
  for (const [step, status] of [['lookup', 503], ['create', 403], ['update', 502]]) {
    const db = fixture()
    const baseline = await db.run(step === 'update'
      ? { env: { ...environment, GAUGE_PROVIDER_CHECK: 'failure' } } : {})
    const parent = db.head
    // A valid but differently formatted state must survive byte for byte.
    const state = db.tree.find(row => row.path === 'state.json')
    const content = JSON.stringify(baseline.notice.state, null, 2)
    state.size = Buffer.byteLength(content)
    state.sha = hash('blob ' + state.size + '\0' + content)
    db.blobs.set(state.sha, {
      sha: state.sha, encoding: 'base64', size: state.size, content: Buffer.from(content).toString('base64'),
    })
    db.release.tag_name = 'v2'
    db.sources[family].likes = 7
    db.calls.length = 0
    const path = { lookup: 'issues?', create: 'issues', update: 'issues/5' }[step]
    db.override = url => {
      if (step === 'lookup' ? !url.startsWith(own + path) : url !== own + path) return
      return status === 403 ? Response.json({ message: 'Resource not accessible by integration' }, { status })
        : response(status)
    }
    await assert.rejects(db.run({ now: () => later }), new RegExp('HTTP ' + status))
    assert.notEqual(db.head, parent)
    assert.deepEqual(db.tree.find(row => row.path === 'state.json'), state)
    const writes = db.writes().filter(c => c.url.startsWith(own + 'git/'))
    assert.deepEqual(writes.map(c => c.url.slice(own.length)),
      ['git/blobs', 'git/trees', 'git/commits', 'git/refs/heads/gauge-activity'])
    const observed = JSON.parse(writes[0].body.content)
    assert.deepEqual(observed.days, [...baseline.activity.days,
      { day: later.slice(0, 10), likes: { [family]: 7 }, stars: { [tool]: 123 } }])
    assert.deepEqual(writes.at(-2).body.parents, [parent])
    assert.deepEqual(writes.at(-1).body, { sha: db.head, force: false })
    assert.ok(db.log.some(line => line.includes(db.head)))
    db.override = undefined
    const recovered = await db.run({ now: () => later })
    assert.equal(db.issues.length, 1)
    assert.match(db.issues[0].body, /v1\.0 \(23\) to v2 \(23\)/)
    assert.deepEqual(recovered.activity, observed)
    assert.equal(recovered.notice.state.last['release/' + tool], 'v2 (23)')
  }
})

test('issue fallback requires an explicit outage, a valid sample and the unchanged published head', async () => {
  const db = fixture()
  db.override = url => url.startsWith(own + 'issues?') && response(503)
  await assert.rejects(db.run(), /HTTP 503/)
  assert.deepEqual(db.writes(), [])
  db.override = undefined
  await db.run()
  const parent = db.head
  db.release.tag_name = 'v2'
  for (const failure of [
    () => response(401), () => response(404), () => response(422), () => response(429),
    () => response(403, { 'x-ratelimit-remaining': '0' }), () => response(403, { 'retry-after': '30' }),
    () => Response.json({ message: 'You have exceeded a secondary rate limit.' }, { status: 403 }),
    () => new Response('Resource not accessible by integration', { status: 403 }),
    () => response(503, { 'retry-after': '30' }), () => ok({}), () => { throw new Error('offline') },
  ]) {
    db.calls.length = 0
    db.override = url => url === own + 'issues' && failure()
    await assert.rejects(db.run({ now: () => later }))
    assert.deepEqual(db.writes().map(c => c.url), [own + 'issues'])
    assert.equal(db.head, parent)
  }
  db.calls.length = 0
  db.override = url => url.startsWith(own + 'issues?') && response(503)
  await assert.rejects(db.run({ mode: '--dry', now: () => later }), /HTTP 503/)
  const times = [now, later]
  await assert.rejects(db.run({ now: () => times.shift() }), /HTTP 503/)
  db.override = url => url.startsWith(own + 'issues?') && ok([{
    title: 'Review catalog sources', user: { login: 'github-actions[bot]', type: 'Bot' }, body: 'edited',
  }])
  await assert.rejects(db.run({ now: () => later }), /Ambiguous catalog review issue/)
  assert.deepEqual(db.writes(), [])
  let heads = 0
  db.override = url => {
    if (url.endsWith('git/ref/heads/gauge-activity') && ++heads === 3) return ok(ref(b))
    if (url === own + 'issues') return response(403)
  }
  await assert.rejects(db.run({ now: () => later }), /changed during/)
  assert.deepEqual(db.writes().map(c => c.url), [own + 'issues'])
  assert.equal(db.head, parent)
})

test('a changed official page date prompts review and redirect chains cannot escape the approved origin', async () => {
  const db = fixture()
  await db.run()
  db.override = url => url === doc && response(200, { 'last-modified': 'Wed, 15 Apr 2026 12:00:00 GMT' })
  const result = await db.run({ now: () => later })
  assert.equal(result.notice.changed.length, 1)
  assert.match(result.notice.body, /aider\.chat.*2026-04-15/)
  const calls = []
  const net = transport({ send: async url => {
    calls.push(url)
    if (url === doc) return response(301, { location: '/manual' })
    return response(302, { location: '//example.invalid/weights' })
  } })
  await assert.rejects(net.page(doc), /Cross-site redirect/)
  assert.deepEqual(calls, [doc, 'https://aider.chat/manual'])
  const loop = transport({ send: async () => response(302, { location: '/loop' }) })
  await assert.rejects(loop.page(doc), /Too many redirects/)
})

test('the scan leaves request capacity for publication and stops at a hard budget', async () => {
  const calls = []
  const net = transport({ token: 'fixture', reserve: 25, budget: 3, send: async url => {
    calls.push(url)
    return Response.json({}, { headers: { 'x-ratelimit-remaining': calls.length === 1 ? '25' : '24' } })
  } })
  await net.request(github + tool)
  await net.request(github + tool + '/releases/latest')
  await assert.rejects(net.request(github + tool), /reserved for publication/)
  await net.request(hub + '/' + family)
  await assert.rejects(net.request(hub + '/' + family), /budget exhausted/)
  assert.deepEqual(calls, [github + tool, github + tool + '/releases/latest', hub + '/' + family])
})

test('the activity file remains bounded even when every individual map is valid', () => {
  const likes = Object.fromEntries(Array.from({ length: 250 }, (_, n) => ['publisher/' + 'x'.repeat(90) + n, n]))
  const days = Array.from({ length: 35 }, (_, i) => ({
    day: new Date(Date.parse(now) - (34 - i) * 86_400_000).toISOString().slice(0, 10), likes, stars: {},
  }))
  assert.throws(() => validateActivity({ schema: 1, asOf: now, days }), /768 KiB/)
})

const vllm = 'https://docs.vllm.ai/en/stable/'
const guides = ['getting_started/quickstart/', 'getting_started/installation/gpu/',
  'features/quantization/gguf/'].map(path => vllm + path)
const withGuides = { ...data, tools: [{ id: 'vllm', repo: null, links: guides.map(link) }] }

test('release pages use anonymous HEAD and cancel any unexpected body', async () => {
  const article = 'https://github.com/microsoft/PhiCookBook/commit/' + a
  for (const status of [200, 206, 302, 429]) {
    let cancelled = false
    const net = transport({ token: 'fixture', send: async (url, options) => {
      assert.equal(url, article)
      assert.equal(options.method, 'HEAD')
      assert.equal(options.headers.Range, undefined)
      assert.equal(options.headers.Authorization, undefined)
      assert.equal(options.credentials, 'omit')
      assert.equal(options.redirect, 'manual')
      return new Response(new ReadableStream({ cancel() { cancelled = true } }), {
        status, headers: { location: 'https://example.org/' },
      })
    } })
    if (status === 302) await assert.rejects(net.page(article), /Cross-site redirect/)
    else if (status === 429) await assert.rejects(net.page(article), /Rate limited/)
    else await net.page(article)
    assert.equal(cancelled, true)
  }
})

test('slow documentation has its own deadline without extending the API or scan',async t=>{
  const timer = t.mock.method(AbortSignal,'timeout')
  const net = transport({ send: async () => new Response('{}') })
  await net.page(doc)
  await net.request(hub+'/'+family)
  assert.deepEqual(timer.mock.calls.map(c=>c.arguments[0]),[300_000,20_000,10_000])
})

test('a timed-out documentation HEAD can retry the current hop with a fresh anonymous request', async () => {
  const guide = 'https://aider.chat/guide/'
  const calls = []
  const date = 'Wed, 01 Apr 2026 12:00:00 GMT'
  const net = transport({ token: 'fixture', timeout: 1, budget: 3, send: async (url, options) => {
    calls.push({ url, ...options })
    if (calls.length === 1) return response(302, { location: 'article/' })
    if (calls.length === 2) return delay(500, null, { signal: options.signal })
    return response(200, { 'last-modified': date })
  } })
  const headers = await net.page(guide)
  assert.equal(headers.get('last-modified'), date)
  assert.deepEqual(calls.map(call => call.url), [guide, guide + 'article/', guide + 'article/'])
  assert.equal(calls[1].signal.aborted, true)
  assert.notEqual(calls[1].signal, calls[2].signal)
  for (const call of calls) {
    assert.equal(call.method, 'HEAD')
    assert.equal(call.credentials, 'omit')
    assert.equal(call.redirect, 'manual')
    assert.equal(call.headers.Authorization, undefined)
  }
  await assert.rejects(net.page(doc), /budget exhausted/)
})

test('concurrent page timeouts spend one extra request per scan and still report every failure', async () => {
  const db = fixture()
  db.override = (_, { method, signal }) => method === 'HEAD' && delay(500, null, { signal })
  const report = await collect(data, transport({ send: db.send, timeout: 1 }))
  assert.equal(db.calls.filter(call => call.method === 'HEAD').length, 4)
  assert.equal(report.stats.links, 3)
  assert.equal(report.stats.verified, 2)
  assert.equal(report.issues.length, 3)
  for (const issue of report.issues) assert.match(issue, /Timed out$/)
  const pages = Object.entries(report.watches).filter(([key]) => key.startsWith('page/'))
  assert.deepEqual(pages.map(([, row]) => row.value), [null, null, null])
})

test('timeouts cannot repeat API calls, stack with vLLM retries or exceed scan limits', async () => {
  for (const [url, method, limits] of [
    [github + tool, 'GET'], [hub + '/' + family, 'GET'],
    [own + 'issues', 'POST'], [own + 'issues/1', 'PATCH'],
    [guides[0], 'HEAD'], [doc, 'HEAD', { budget: 1 }], [doc, 'HEAD', { deadline: 1, timeout: 500 }],
  ]) {
    const calls = []
    const net = transport({ token: 'fixture', publish: true, pause: async () => {}, timeout: 1,
      ...limits, send: (url, { signal }) => {
        calls.push(url)
        return delay(500, null, { signal })
      },
    })
    await assert.rejects(net.request(url, method), /Timed out/)
    assert.deepEqual(calls, [url])
  }
})

test('a page gateway error gets one shared retry after a short pause', async () => {
  const calls = []
  const waits = []
  const net = transport({ pause: async ms => { waits.push(ms) }, send: url => {
    calls.push(url)
    return calls.length === 1 ? response(504) : response(calls.length === 2 ? 200 : 502)
  } })
  assert.ok(await net.page(doc))
  assert.deepEqual(waits, [2000])
  // The retry is spent: a second gateway error fails without another request.
  await assert.rejects(net.page(doc + '/other'), /HTTP 502/)
  assert.deepEqual(calls, [doc, doc, doc + '/other'])
})

test('a gateway error with Retry-After or on vLLM is not retried', async () => {
  for (const [url, headers] of [[doc, { 'retry-after': '30' }], ['https://docs.vllm.ai/en/latest/', {}]]) {
    const calls = []
    const net = transport({ pause: async () => {}, send: u => { calls.push(u); return response(503, headers) } })
    await assert.rejects(net.page(url), /HTTP 503|Rate limited/)
    assert.equal(calls.length, 1)
  }
})

test('a concurrent rate limit blocks a pending timeout retry on the same host', async () => {
  const calls = []
  const net = transport({ timeout: 1, send: (url, { signal }) => {
    calls.push(url)
    return url === doc ? delay(500, null, { signal }) : response(429)
  } })
  const pending = net.page(doc)
  await assert.rejects(net.page(doc + '/other'), /Rate limited/)
  await assert.rejects(pending, /Timed out/)
  assert.deepEqual(calls, [doc, doc + '/other'])
})

test('a response after a timeout still enforces origin checks, errors and rate limits', async () => {
  for (const [reply, reason] of [
    [response(302, { location: 'https://127.0.0.1/' }), /Cross-site redirect/],
    [response(503), /HTTP 503/], [response(429), /Rate limited/],
  ]) {
    const calls = []
    const net = transport({ timeout: 1, send: (url, { signal }) => {
      calls.push(url)
      return calls.length === 1 ? delay(500, null, { signal }) : reply
    } })
    await assert.rejects(net.page(doc), reason)
    assert.deepEqual(calls, [doc, doc])
  }
})

test('a short vLLM limit pauses one link worker and retries the same anonymous HEAD', async () => {
  const db = fixture()
  const gate = Promise.withResolvers()
  const waits = []
  const heads = () => db.calls.filter(call => call.url.startsWith(vllm))
  db.override = url => url === guides[0] && heads().length === 1 && response(429, { 'retry-after': '12' })
  const scan = collect(withGuides, transport({
    token: 'fixture', send: db.send, pause: ms => {
      waits.push(ms)
      return gate.promise
    },
  }))
  await new Promise(setImmediate)
  assert.deepEqual(waits, [12_000])
  assert.deepEqual(heads().map(call => call.url), [guides[0]])
  assert.ok(db.calls.some(call => call.url === doc))
  gate.resolve()
  const report = await scan
  assert.deepEqual(report.issues, [])
  assert.equal(report.stats.links, 6)
  assert.deepEqual(heads().map(call => call.url), [guides[0], ...guides])
  for (const call of heads()) {
    assert.equal(call.method, 'HEAD')
    assert.equal(call.credentials, 'omit')
    assert.equal(call.redirect, 'manual')
    assert.equal(call.headers.Authorization, undefined)
    assert.equal(call.headers['User-Agent'], 'Gauge-catalog')
  }
})

test('a persistent vLLM limit stops the host after one wait and leaves all three pages unverified', async () => {
  const db = fixture()
  const waits = []
  db.override = url => url.startsWith(vllm) && response(429)
  const report = await collect(withGuides, transport({ send: db.send, pause: ms => waits.push(ms) }))
  assert.deepEqual(waits, [60_000])
  assert.deepEqual(db.calls.filter(c => c.url.startsWith(vllm)).map(c => c.url), [guides[0], guides[0]])
  assert.equal(report.stats.verified, 2)
  assert.deepEqual(report.issues, [
    'vllm link 1 (docs.vllm.ai) — Rate limited (HTTP 429, retry used)',
    'vllm link 2 (docs.vllm.ai) — Rate limited (skipped)',
    'vllm link 3 (docs.vllm.ai) — Rate limited (skipped)',
  ])
  const pages = Object.values(report.watches).filter(row => row.label.startsWith('vllm link '))
  assert.deepEqual(pages.map(row => row.value), [null, null, null])
})

test('Retry-After dates use the site clock and a successful retry spends the only extra request', async () => {
  const waits = []
  const calls = []
  const net = transport({ pause: ms => waits.push(ms), send: async url => {
    calls.push(url)
    return calls.length === 2 ? response(200) : response(429, {
      date: 'Tue, 15 Dec 2026 11:00:00 GMT', 'retry-after': 'Tue, 15 Dec 2026 11:00:22 GMT',
    })
  } })
  await net.page(guides[0])
  await assert.rejects(net.page(guides[1]), /Rate limited/)
  await assert.rejects(net.page(guides[2]), /Rate limited/)
  assert.deepEqual(waits, [22_000])
  assert.deepEqual(calls, [guides[0], guides[0], guides[1]])
})

test('vLLM backoff never overrides hard stops, other sites, the scan budget or the deadline', async () => {
  const retry = { 'retry-after': '10' }
  for (const [url, status, headers, limits] of [
    [guides[0], 429, { 'retry-after': '61' }],
    [guides[0], 429, { 'retry-after': '1.5' }],
    [guides[0], 429, { 'retry-after': 'Fri, 31 Feb 2026 00:00:00 GMT' }],
    [guides[0], 429, { ...retry, 'x-ratelimit-remaining': '0' }],
    [guides[0], 429, retry, { budget: 1 }],
    [guides[0], 429, retry, { deadline: 5000 }],
    [guides[0], 403, retry],
    [doc, 429, retry], [card, 429, retry], [hub + '/' + family, 429, retry], [github + tool, 429, retry],
  ]) {
    const calls = []
    const net = transport({ ...limits, pause: ms => calls.push(ms), send: async url => {
      calls.push(url)
      return response(status, headers)
    } })
    const read = () => url.startsWith(hub) || url.startsWith(github) ? net.request(url) : net.page(url)
    const detail = url.startsWith(vllm)
    await assert.rejects(read(), { message: detail ? 'Rate limited (HTTP ' + status + ')' : 'Rate limited' })
    await assert.rejects(read(), { message: detail ? 'Rate limited (skipped)' : 'Rate limited' })
    assert.deepEqual(calls, [url])
  }
})

test('the scan budgets for both retries and skips only excess documentation', async () => {
  // Three model calls, six discovery calls and 147 pages with redirects leave no retry.
  const tools = Array.from({ length: 9 }, (_, i) => ({
    id: 'site' + i, repo: null, links: Array.from({ length: 16 }, (_, j) => link(doc + '/' + i + '/' + j)),
  }))
  const db = fixture()
  // A caller with no live request accounting must stick to the guaranteed plan.
  const { page, request } = transport({ send: db.send })
  const planned = await collect({ ...data, tools }, { page, request }, { start: now })
  assert.equal(planned.stats.maxRequests, 448)
  assert.equal(planned.stats.skippedLinks, 1)
  assert.equal(db.calls.filter(c => c.method === 'HEAD').length, 146)
  assert.equal(planned.stats.verified, 2)
  assert.equal(planned.issues.length, 1)
  assert.match(planned.issues[0], /skipped.*450-request limit/)

  db.calls.length = 0
  const scan = () => collect({ ...data, tools }, transport({ send: db.send, pause: async () => {} }), { start: now })
  const direct = await scan()
  assert.equal(direct.stats.maxRequests, scanBudget)
  assert.equal(direct.stats.skippedLinks, 0)
  assert.equal(direct.stats.verified, 2)
  assert.equal(db.calls.filter(c => c.method === 'HEAD').length, 147)
  assert.equal(db.calls.length, 152)
  assert.deepEqual(direct.issues, [])

  // Spend all five candidate lookups and both redirects on every page.
  db.calls.length = 0
  db.candidates = Array.from({ length: 5 }, (_, i) => ({ ...candidate, id: other + i }))
  for (const item of db.candidates)
    db.sources[item.id + '/revision/' + a] = { ...item, tags: ['adapter'] }
  db.override = (url, { method }) => {
    if (method !== 'HEAD') return
    if (url === guides[0] && db.calls.filter(c => c.url === url).length === 1)
      return response(429, { 'retry-after': '1' })
    if (!url.endsWith('/hop/hop')) return response(302, { location: url + '/hop' })
  }
  const full = await scan()
  assert.equal(full.stats.maxRequests, 448)
  assert.equal(full.stats.skippedLinks, 1)
  assert.equal(db.calls.filter(c => c.method === 'HEAD').length, 146 * 3)
  assert.equal(db.calls.length, 447) // Three calls remain, but a timeout could need a fourth.
  assert.equal(full.stats.verified, 2)
  assert.equal(full.issues.length, 1)
  assert.match(full.issues[0], /skipped.*450-request limit/)

  // Trade one page for two API calls. Exactly one extra request fits.
  tools[0].links.pop()
  tools[0].repo = tool
  db.calls.length = 0
  const report = await scan()
  assert.deepEqual(report.issues, [])
  assert.equal(db.calls.length, 449)
  assert.equal(report.stats.maxRequests, 450)
  assert.equal(report.stats.skippedLinks, 0)
  tools[0].links[0] = link(guides[0])
  db.calls.length = 0
  const withRetry = await scan()
  assert.equal(withRetry.stats.skippedLinks, 1)
  assert.equal(withRetry.stats.maxRequests, 448)
  assert.equal(db.calls.filter(c => c.method === 'HEAD').length, 145 * 3 + 1)
  assert.equal(db.calls.length, 447)
  assert.equal(withRetry.issues.length, 1)
  assert.match(withRetry.issues[0], /skipped.*450-request limit/)

  // Required metadata and pinned listings must still fit before making any request.
  db.calls.length = 0
  const models = Array.from({ length: 100 }, (_, n) => ({ ...entry, repo: weights + n }))
  await assert.rejects(collect({ ...data, models }, transport({ send: db.send })), /request budget/)
  assert.equal(db.calls.length, 0)
})

const extraPages = [doc + '/late', guides[0], doc + '/last']
const pageKey = url => 'page/' + createHash('sha256').update(url).digest('hex')

function overflowScan(db, options = {}) {
  // One listing and 145 guaranteed docs, then the three extra pages in this order.
  const urls = Array.from({ length: 143 }, (_, i) => 'https://github.com/example/docs/' + i).concat(extraPages)
  const tools = Array.from({ length: 10 }, (_, i) => ({
    id: 'site' + i, repo: null, links: urls.slice(i * 16, (i + 1) * 16).map(link),
  }))
  const start = new Date(148 * 140 * 86_400_000).toISOString() // Start of a 148-document rotation.
  return collect({ ...data, tools }, transport({ send: db.send, token: 'fixture', ...options }), { start })
}

test('extra pages wait for discovery, use anonymous HEAD and keep failed comparisons for a retry', async () => {
  const db = fixture()
  const gate = Promise.withResolvers()
  const revision = other + '/revision/' + a
  db.override = url => {
    if (url === hub + '/' + revision + '?blobs=true') return gate.promise
    if (url === extraPages[0]) return response(302, { location: card })
  }
  const checking = overflowScan(db)
  await new Promise(setImmediate)
  assert.equal(db.calls.filter(c => c.method === 'HEAD').length, 146)
  assert.ok(db.calls.every(c => !extraPages.includes(c.url)))
  gate.resolve(ok(db.sources[revision]))
  const failed = await checking
  assert.deepEqual(failed.candidates, [other])
  assert.equal(failed.stats.verified, 2)
  assert.equal(failed.stats.skippedLinks, 0)
  assert.deepEqual(failed.issues, ['site8 link 16 (aider.chat) — Cross-site redirect'])
  const tail = db.calls.slice(-3)
  assert.deepEqual(tail.map(c => c.url), extraPages)
  for (const call of tail) {
    assert.equal(call.method, 'HEAD')
    assert.equal(call.headers.Authorization, undefined)
    assert.equal(call.credentials, 'omit')
    assert.equal(call.redirect, 'manual')
  }
  const key = pageKey(extraPages[0])
  const prior = { schema: 1, last: { [key]: now }, changes: { [key]: '2026-04-01T00:00:00Z' }, seen: [], pending: [] }
  const pending = review(prior, failed, true).state
  assert.equal(failed.watches[key].value, null)
  assert.equal(pending.last[key], now)
  assert.equal(pending.changes[key], prior.changes[key])
  db.override = undefined
  const retry = await overflowScan(db)
  assert.deepEqual(retry.issues, [])
  assert.equal(review(pending, retry, true).state.last[key], '2026-04-01T12:00:00.000Z')
})

test('a retry on an extra page leaves exactly three calls for the next eligible origin', async () => {
  const db = fixture()
  let stalled = false
  db.override = (url, { method, signal }) => {
    if (method !== 'HEAD') return
    if (url === extraPages[0] && !stalled) {
      stalled = true
      return delay(500, null, { signal })
    }
    if (!url.endsWith('/hop/hop')) return response(302, { location: url + '/hop' })
  }
  const report = await overflowScan(db, { timeout: 5 })
  // The independent vLLM retry would need a fourth request. Ordinary pages used theirs.
  assert.equal(db.calls.length, scanBudget)
  assert.equal(report.stats.maxRequests, scanBudget)
  assert.equal(report.stats.skippedLinks, 1)
  assert.deepEqual(report.issues, ['site9 link 1 (docs.vllm.ai) — skipped for the 450-request limit'])
  assert.deepEqual(db.calls.slice(-7).map(c => c.url), [
    extraPages[0], extraPages[0], extraPages[0] + '/hop', extraPages[0] + '/hop/hop',
    extraPages[2], extraPages[2] + '/hop', extraPages[2] + '/hop/hop',
  ])
  assert.equal(report.watches[pageKey(extraPages[1])].value, null)
})

test('extra pages respect an earlier host limit and the original deadline, then recover on a fresh scan', async t => {
  const db = fixture()
  db.override = url => url === doc && response(429)
  const limited = await overflowScan(db)
  assert.equal(limited.stats.skippedLinks, 2)
  assert.equal(limited.issues.length, 3)
  assert.equal(limited.issues.filter(s => s.endsWith('Rate limited (skipped)')).length, 2)
  assert.deepEqual(db.calls.filter(c => extraPages.includes(c.url)).map(c => c.url), [guides[0]])
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  db.calls.length = 0
  db.override = url => { if (url.startsWith(hub + '/' + other + '/revision/')) clock += 300_000 }
  const late = await overflowScan(db)
  assert.equal(late.stats.skippedLinks, 3)
  assert.equal(late.issues.length, 3)
  for (const issue of late.issues) assert.match(issue, /scan deadline/)
  assert.ok(db.calls.every(c => !extraPages.includes(c.url)))
  for (const url of extraPages) assert.equal(late.watches[pageKey(url)].value, null)
  db.override = undefined
  const fresh = await overflowScan(db)
  assert.deepEqual(fresh.issues, [])
  assert.equal(fresh.stats.skippedLinks, 0)
  assert.deepEqual(db.calls.slice(-3).map(c => c.url), extraPages)
})

test('a vLLM retry repeats only the current hop and spends its own request without resetting redirects', async () => {
  const calls = []
  const replies = [
    response(302, { location: guides[1] }), response(429, { 'retry-after': '1' }),
    response(302, { location: guides[2] }), response(302, { location: guides[0] }),
  ]
  const net = transport({ budget: 4, pause: async () => {}, send: async url => {
    calls.push(url)
    return replies.shift()
  } })
  await assert.rejects(net.page(guides[0]), /Too many redirects/)
  await assert.rejects(net.page(doc), /budget exhausted/)
  assert.deepEqual(calls, [guides[0], guides[1], guides[1], guides[2]])
})
