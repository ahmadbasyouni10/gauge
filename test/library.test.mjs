import assert from 'node:assert/strict'
import test from 'node:test'
import {
  changeSince,
  fromLink,
  keyFor,
  mergeLibrary,
  parseLibrary,
  repository,
} from '../web/library.mjs'

const revision = 'abcd'.repeat(10)
const updated = '2026-12-12T18:05:09.000Z'
const model = repository('models', { id: 'Lab/Model-GGUF', revision, updated, downloads: 123 })
const encode = (items) => JSON.stringify({ schema: 'gauge.library.v1', items })

test('deep links retain the repository identity without tracking parameters or paths', () => {
  const link = fromLink('HTTPS://GitHub.com/Org/Agent/issues/4?ref=share#comment')
  assert.deepEqual(link, repository('harnesses', { id: 'Org/Agent' }))
  assert.equal(link.url, 'https://github.com/Org/Agent')
  const runtime = fromLink('https://github.com/ggml-org/llama.cpp.git', 'runtimes')
  assert.equal(runtime.kind, 'runtimes')
  assert.equal(runtime.url, 'https://github.com/ggml-org/llama.cpp')
  const hub = fromLink('https://huggingface.co/Lab/Model-GGUF/blob/main/README.md?ref=x')
  assert.deepEqual(hub, repository('models', { id: model.id }))
  assert.equal(hub.revision, null)
})

test('only HTTPS links to repositories on the two public hosts are candidates', () => {
  for (const input of [
    null,
    'org/project',
    'http://github.com/org/project',
    'https://github.com.example.com/org/project',
    'https://github.com@other.example/org/project',
    'https://user@github.com/org/project',
    'https://github.com:8888/org/project',
    'https://github.com/topics/llm',
    'https://github.com/orgs/example/repositories',
    'https://huggingface.co/datasets/lab/data',
    'https://huggingface.co/SPACES/lab/demo',
    'https://huggingface.co/collections/lab/list',
    'https://github.com/org',
    'https://github.com/org//project',
    'https://github.com/org/project\\suffix',
    'https://github.com/org/project\n',
    'https://github.com/org/../other/project',
    'https://github.com/org/project/%2e.?ref=share',
    'https://github.com/org/project%2fother',
    'https://github.com/org/project?ref=' + 'x'.repeat(2048),
  ]) {
    assert.throws(() => fromLink(input))
  }
  assert.throws(() => fromLink('https://github.com/lab/agent', 'models'))
})

test('imports rebuild public URLs and keep only bounded provider metadata', () => {
  const row = {
    ...model,
    revision: revision.toUpperCase(),
    updated: '2026-12-12T13:05:09-05:00',
    url: 'https://untrusted.invalid/',
    description: '\u202eA  model\ncard',
    tags: ['\u0000', null, '  gguf  ', 'a'.repeat(100)],
    stars: 456,
    extra: { settings: true },
  }
  assert.deepEqual(parseLibrary('\uFEFF' + encode([row])), [
    { ...model, description: 'A model card', tags: ['gguf', 'a'.repeat(64)] },
  ])
  const agent = repository('harnesses', {
    ...row,
    stars: 0,
    description: 'x'.repeat(219) + '🚀',
    tags: Array(13).fill('accepted'),
  })
  assert.equal(agent.stars, 0)
  assert.equal(agent.revision, null)
  assert.equal(agent.downloads, null)
  assert.equal(agent.description.length, 220)
  assert.ok(agent.description.isWellFormed())
  assert.equal(agent.tags.length, 12)
  assert.equal(agent.url, 'https://github.com/' + model.id)
})

test('invalid optional data cannot fabricate dates, counters or revision changes', () => {
  for (const date of ['0', '2026-02-30T00:00:00Z', '2026-12-01T04:05:06', 'not a date']) {
    assert.equal(repository('models', { ...model, updated: date }).updated, null)
  }
  for (const n of [-1, 4.5, '120', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(repository('models', { ...model, downloads: n }).downloads, null)
    assert.equal(repository('runtimes', { ...model, stars: n }).stars, null)
  }
  assert.equal(repository('models', { ...model, revision: 'main' }).revision, null)
})

test('invalid item or list structure rejects the whole import without echoing input', () => {
  for (const bad of [
    null,
    { kind: 'constructor', id: 'lab/model' },
    { ...model, id: ['lab/model'] },
    { ...model, id: 'lab/model?query' },
    { ...model, id: 'lab/../model' },
    { ...model, id: 'datasets/lab' },
    { ...model, id: 'lab/' + 'x'.repeat(97) },
  ]) {
    assert.throws(() => parseLibrary(encode([model, bad])), /owner\/repository/)
  }
  for (const value of [null, '{}', 'null', 'invalid', '{"schema":"gauge.library.v2"}']) {
    assert.throws(() => parseLibrary(value), { message: 'Choose an exported Gauge list.' })
  }
  assert.throws(() => parseLibrary(encode({})), /list of up to 100/)
  const large = encode([{ ...model, description: '界'.repeat(180_000) }])
  assert.throws(() => parseLibrary(large), /512 KB/)
})

test('case and GitHub category duplicates share a slot, distinct providers do not', () => {
  const agent = repository('harnesses', { id: model.id.toLowerCase() })
  const runtime = repository('runtimes', { id: model.id, updated, stars: 7 })
  assert.equal(keyFor(agent), keyFor(runtime))
  assert.notEqual(keyFor(model), keyFor(runtime))
  const saved = Object.freeze([agent, model])
  assert.deepEqual(mergeLibrary(saved, [runtime]), [runtime, model])
  assert.deepEqual(saved, [agent, model])
})

test('older exports and bare links cannot overwrite newer observations', () => {
  const old = { ...model, updated: '2026-12-10T10:00:00.000Z', revision: '0'.repeat(40) }
  const link = fromLink(model.url)
  assert.deepEqual(mergeLibrary([model], [old, link]), [model])
  assert.deepEqual(mergeLibrary([link], [old, model]), [model])
  assert.equal(changeSince(model, old), '')
  assert.equal(changeSince(old, model), 'Revision changed')
  assert.equal(changeSince({ ...old, revision: revision.toUpperCase() }, model), '')
  assert.equal(changeSince(undefined, model), 'New to list')
  assert.equal(changeSince({ updated: old.updated }, { updated }), 'Updated')
  assert.equal(changeSince({ updated }, { updated }), '')
})

test('a full list still allows refreshes and round trips', () => {
  const rows = Array.from({ length: 100 }, (_, i) =>
    repository('models', { ...model, id: 'lab/model-' + i }),
  )
  assert.deepEqual(parseLibrary(encode(rows)), rows)
  assert.deepEqual(mergeLibrary(rows, rows), rows)
  assert.throws(() => mergeLibrary(rows, [model]), /Saved list full/)
  assert.throws(() => parseLibrary(encode([...rows, rows[0]])), /up to 100/)
  assert.throws(() => mergeLibrary(null, []), /up to 100/)
})
