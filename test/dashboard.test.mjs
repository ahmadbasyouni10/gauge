import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { dashboard } from '../server/app.mjs'

test('preview permits metadata but rejects runtime controls even with a valid session', async (t) => {
  const server = dashboard({ preview: true }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.address().port
  const token = (await (await fetch(origin)).text()).match(
    /<meta name="session" content="([0-9a-f]+)"/,
  )[1]
  const post = (name) =>
    fetch(origin + '/api/' + name, {
      method: 'POST',
      headers: { origin, 'X-Gauge': token },
      body: '{}',
    })
  assert.equal((await post('tools')).status, 200)
  for (const name of ['run', 'series', 'cancel', 'stop', 'start', 'ask', 'unknown']) {
    assert.equal((await post(name)).status, 403)
  }
})

test('live dashboard loads local assets and confines metadata actions to the browser session', async (t) => {
  const server = dashboard().listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.address().port
  const page = await (await fetch(origin)).text()
  const token = page.match(/<meta name="session" content="([0-9a-f]+)"/)?.[1]
  assert.ok(token)
  for (const name of ['catalog.css', 'catalog.mjs', 'library.mjs', 'tournament.mjs']) {
    const resource = await fetch(origin + '/' + name)
    assert.equal(resource.status, 200)
    assert.ok((await resource.text()).length)
  }
  const post = (name, data, headers = {}) =>
    fetch(origin + '/api/' + name, {
      method: 'POST',
      headers: { origin, 'X-Gauge': token, ...headers },
      body: JSON.stringify(data),
    })
  assert.equal((await post('tools', {}, { origin: 'https://example.org' })).status, 403)
  assert.equal((await post('tools', {}, { 'X-Gauge': '' })).status, 403)
  assert.equal((await post('discover', { kind: 'invalid' })).status, 400)
  assert.equal((await post('revisions', { items: [] })).status, 400)
  assert.equal((await post('cancel', { id: 'stale' })).status, 400)
  assert.equal((await post('series', { trials: [] })).status, 400)
  assert.equal((await post('series', { extra: '型'.repeat(8100) })).status, 413)
  const tools = await post('tools', {})
  assert.equal(tools.status, 200)
  const rows = await tools.json()
  assert.ok(rows.some((t) => t.kind === 'harnesses') && rows.some((t) => t.kind === 'runtimes'))
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ['command', 'found', 'id', 'kind', 'origin', 'title'])
    assert.ok([null, 'LocalAI', 'PATH'].includes(row.origin))
  }
})
