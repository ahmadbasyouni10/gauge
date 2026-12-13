import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { grade } from '../web/checkout.mjs'
import { evaluate, prepare } from '../lab/checkout.mjs'

const solution = { minimum: 4999, inclusive: false, basis: 'net', fee: 495, expressFree: false }

test('checkout accepts the documented rule and detects every individual regression', () => {
  assert.deepEqual(grade(JSON.stringify(solution)), { passed: 9, total: 9, pass: true })
  for (const edit of [
    { minimum: 5000 },
    { inclusive: true },
    { basis: 'billed' },
    { basis: 'subtotal' },
    { fee: 599 },
    { expressFree: true },
    { other: 0 },
  ]) {
    assert.equal(grade(JSON.stringify({ ...solution, ...edit })).pass, false)
  }
  for (const bad of ['null', '[]', 'true', '{"fee":0}', 'function(){}'])
    assert.equal(grade(bad).pass, false)
})

test('fixture copies match, initially fail, and cannot be overwritten', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'gauge-checkout-'))
  try {
    const path = join(tmp, 'trial')
    await prepare(path)
    await assert.rejects(prepare(path), { code: 'EEXIST' })
    for (const file of ['policy.json', 'ISSUE.md']) {
      const load = (name) => readFile(join(path, name, file), 'utf8')
      assert.equal(await load('aider'), await load('opencode'))
      if (file === 'policy.json') assert.equal(grade(await load('aider')).pass, false)
    }
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
})

test('paired harnesses use equal generation limits and grade the last response', async () => {
  const limits = []
  const send = async (url, opts) => {
    if (url.endsWith('/models')) return Response.json({ data: [{ id: 'fixture' }] })
    const body = JSON.parse(opts.body)
    limits.push(body.max_tokens)
    assert.equal(body.cache_prompt, false)
    const review = body.messages[0].content.startsWith('Review')
    if (review) assert.match(body.messages[1].content, /Draft from implementer: {}/)
    return Response.json({
      choices: [{ message: { content: review ? JSON.stringify(solution) : '{}' } }],
    })
  }
  const { results } = await evaluate(8081, send)
  assert.deepEqual(limits, [192, 96, 96, 96, 96, 192])
  assert.deepEqual(
    results.map((r) => r.pass),
    [false, true, true, false],
  )
})
