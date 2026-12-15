import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const directory = JSON.parse(readFileSync(new URL('../native/data/directory.json', import.meta.url), 'utf8'))

function checkFields(record, fields) {
  assert.deepEqual(Object.keys(record).sort(), fields.sort(), record.id ?? record.url)
}

function checkLine(value, max, label) {
  assert.equal(typeof value, 'string', label)
  assert.ok(value.length && value === value.trim() && [...value].length <= max, label)
  assert.doesNotMatch(value, /[\p{C}\p{Zl}\p{Zp}\p{Extended_Pictographic}<>\x60*\[\]]/u, label)
}

test('the directory dates a single published snapshot and leaves local status to the app', () => {
  checkFields(directory, ['schema', 'asOf', 'tools'])
  assert.equal(directory.schema, 1)
  assert.match(directory.asOf, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/)
  const timestamp = new Date(directory.asOf).toISOString()
  assert.equal(timestamp.replace('.000Z', 'Z'), directory.asOf.replace('.000Z', 'Z'))
  assert.ok(Array.isArray(directory.tools))
  const ids = new Set()
  for (const item of directory.tools) {
    checkFields(item, ['id', 'kind', 'name', 'repo', 'summary', 'local', 'caveat', 'links'])
    assert.match(item.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    assert.ok(!ids.has(item.id), item.id)
    ids.add(item.id)
    assert.ok(['harness', 'runtime', 'bundle', 'benchmark'].includes(item.kind), item.id)
    if (item.repo !== null) {
      assert.match(item.repo, /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/, item.id)
    }
    checkLine(item.name, 64, item.id)
    checkLine(item.summary, 130, item.id)
    checkLine(item.local, 210, item.id)
    checkLine(item.caveat, 210, item.id)
  }
})

test('each source is a distinct plain HTTPS link without credentials or query parameters', () => {
  for (const { id, links } of directory.tools) {
    assert.ok(Array.isArray(links) && links.length >= 1 && links.length <= 4, id)
    assert.equal(new Set(links.map(link => link.url)).size, links.length, id)
    for (const link of links) {
      checkFields(link, ['title', 'url'])
      checkLine(link.title, 64, id)
      assert.match(link.url, /^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}\/[A-Za-z0-9._~/-]*(?:#[A-Za-z0-9._~-]+)?$/, id)
      assert.equal(new URL(link.url).href, link.url, id)
    }
  }
})

test('Explore keeps coding clients, model engines, agent bundles and external tests distinct', () => {
  const kinds = {
    harness: ['opencode', 'aider', 'qwen-code', 'codex-cli', 'pi', 'goose', 'cline', 'openhands',
      'hermes-agent', 'openclaw', 'deepseek-harness'],
    runtime: ['llama-cpp', 'ollama', 'lm-studio', 'vllm', 'mlx'],
    bundle: ['nemoclaw'],
    benchmark: ['swe-bench-verified', 'terminal-bench', 'livebench', 'bfcl']
  }
  const byId = new Map(directory.tools.map(item => [item.id, item]))
  for (const [kind, ids] of Object.entries(kinds)) {
    for (const id of ids) assert.equal(byId.get(id)?.kind, kind, id)
  }
  assert.equal(byId.get('deepseek-harness').repo, 'deepseek-ai/deepseek-harness')
  assert.match(byId.get('nemoclaw').summary, /OpenShell/)
})
