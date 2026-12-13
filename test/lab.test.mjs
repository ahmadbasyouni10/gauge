import test from 'node:test'
import assert from 'node:assert/strict'
import { run } from '../lab/replay.mjs'

function fixture(edit = () => {}) {
  const chats = []
  async function send(url, request) {
    const endpoint = new URL(url)
    assert.equal(endpoint.hostname, '127.0.0.1')
    assert.equal(request.redirect, 'error')
    if (endpoint.pathname === '/v1/models') return Response.json({ data: [{ id: 'test' }] })
    const body = JSON.parse(request.body)
    if (endpoint.pathname === '/tokenize') return Response.json({ tokens: Array(4096).fill(42) })
    if (endpoint.pathname === '/detokenize')
      return Response.json({ content: 'x'.repeat(body.tokens.length) })
    assert.equal(endpoint.pathname, '/v1/chat/completions')
    chats.push(body)
    const hit = body.cache_prompt && body.messages[0].content.startsWith('Alpha')
    const result = {
      choices: [{ message: { content: '45\n' } }],
      timings: {
        cache_n: hit ? 60 : 0,
        prompt_n: hit ? 40 : 100,
        predicted_n: 1,
        prompt_ms: hit ? 34 : 90,
        predicted_ms: 10,
      },
    }
    edit(result, body)
    return Response.json(result)
  }
  return { chats, send }
}

test('dry run previews requests without making any calls', async () => {
  const preview = await run({ matrix: true, dryRun: true, repeats: 3 }, assert.fail)
  assert.equal(preview.chatRequests, 96)
  await assert.rejects(run({ port: 65536 }, assert.fail), /port/)
  await assert.rejects(run({ repeats: -4 }, assert.fail), /repeats/)
})

test('each replay has its own cold seed and identical paired text, with alternating order', async () => {
  const { chats, send } = fixture()
  const result = await run({ repeats: 2 }, send)
  assert.deepEqual(
    chats.map((c) => c.cache_prompt),
    [false, false, false, true, false, true, false, false],
  )
  for (let i = 0; i < chats.length; i += 2) {
    assert.equal(chats[i].max_tokens, 1)
    assert.equal(chats[i + 1].id_slot, 0)
    assert.deepEqual(chats[i].messages, chats[i + 1].messages.slice(0, 2))
  }
  assert.deepEqual(chats[1].messages, chats[3].messages)
  assert.ok(result.pairs.every((pair) => pair.passBoth && pair.hit && pair.prefillSavedMs === 56))
})

test('matrix changes only the intended prefix, payload and context factors', async () => {
  const { chats, send } = fixture()
  const { rows, pairs } = await run({ matrix: true }, send)
  assert.equal(rows.length, 16)
  assert.equal(pairs.length, 8)
  rows.forEach((row, i) => {
    const [seed, replay] = chats.slice(i * 2, i * 2 + 2)
    assert.equal(replay.messages[0].content === seed.messages[0].content, row.system === 'stable')
    assert.equal(replay.messages[1].content.startsWith('x'.repeat(4096)), row.depth === 4096)
    assert.equal(replay.messages[3].content.includes('x'.repeat(1024)), row.tool === 'long')
  })
  assert.ok(pairs.filter((p) => p.system === 'changed').every((p) => p.comparable && !p.hit))
})

test('incomplete, contaminated and inconsistent pairs never advertise savings', async () => {
  for (const edit of [
    (r) => delete r.timings.cache_n,
    (r) => {
      r.timings.cache_n = 3
    },
    (r, req) => {
      if (req.cache_prompt) r.timings.prompt_n++
    },
  ]) {
    const { pairs } = await run({}, fixture(edit).send)
    assert.equal(pairs[0].comparable, false)
    assert.equal(pairs[0].prefillSavedMs, null)
    assert.equal(pairs[0].wallSavedMs, null)
  }
})

test('strict grading rejects prose and failures are explicit', async () => {
  const { send } = fixture((r) => {
    r.choices[0].message.content = 'The value is 45'
  })
  assert.equal((await run({}, send)).pairs[0].passBoth, false)
  await assert.rejects(
    run({}, async () => new Response('Unsupported', { status: 404 })),
    /404/,
  )
})
test('rejects apparently fast replies that reuse more than the preceding seed', async () => {
  const { send } = fixture((r, req) => {
    if (req.max_tokens === 1) r.timings.prompt_n = 53
  })
  const report = await run({}, send)
  assert.equal(report.rows[1].status, 'contaminated')
  assert.equal(report.pairs[0].prefillSavedMs, null)
})
test('a changed first word cannot legitimately reuse the entire preceding turn', async () => {
  const { send } = fixture((r, req) => {
    if (req.cache_prompt) {
      r.timings.cache_n = 60
      r.timings.prompt_n = 40
    }
  })
  const { pairs } = await run({ matrix: true }, send)
  assert.ok(pairs.every((p) => p.comparable === (p.system === 'stable')))
})
