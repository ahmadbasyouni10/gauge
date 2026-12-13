import { parseArgs } from 'node:util'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const size = { compact: 0, long: 1024 }
const task = 'Inspect the test failure by requesting the fixture. Reply READ.'
const test = 'function price(n) { return n * 7 + 3 }\nassert.equal(price(6), 44)'
const noisyLine = 'PASS inventory.test.js | stock count unchanged after read\n'
const paddingLine = '// The catalog keeps an in-memory index of active products.\n'

export function conditions(matrix, repeats) {
  const cases = []
  for (let repeat = 1; repeat <= repeats; repeat++) {
    for (const depth of matrix ? [0, 4096] : [0]) {
      for (const system of matrix ? ['stable', 'changed'] : ['stable']) {
        for (const tool of matrix ? ['compact', 'long'] : ['compact']) {
          const order = repeat % 2 ? [false, true] : [true, false]
          for (const cache of order) cases.push({ repeat, depth, system, tool, cache })
        }
      }
    }
  }
  return cases
}

function localClient(port, send) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid loopback port.')
  return async (path, body) => {
    const response = await send('http://127.0.0.1:' + port + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(120_000),
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok) {
      const detail = await response.text()
      throw Error(path + ' returned HTTP ' + response.status + ' · ' + detail.slice(0, 240))
    }
    return response.json()
  }
}

async function filler(request, line, count) {
  const { tokens } = await request('/tokenize', { content: line.repeat(count), add_special: false })
  if (!Array.isArray(tokens) || tokens.length < count) throw Error('Missing tokenizer data.')
  const { content } = await request('/detokenize', { tokens: tokens.slice(0, count) })
  if (typeof content !== 'string') throw Error('Missing detokenized content.')
  return content
}

function messages(scenario, padding, log) {
  const system = (tag) => ({
    role: 'system',
    content: tag + ' session. You debug JavaScript. Return only the requested answer.',
  })
  const user = { role: 'user', content: padding + '\n' + task }
  const seed = [system('Alpha'), user]
  const replay = [
    scenario.system === 'stable' ? seed[0] : system('Beta'),
    user,
    { role: 'assistant', content: 'READ' },
    {
      role: 'user',
      content:
        'Test tool output:\n' +
        log +
        '\n' +
        test +
        '\nThe expected value is wrong. Reply with the actual return value as a single integer.',
    },
  ]
  return { seed, replay }
}

const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null)
const round = (value) => Math.round(value * 100) / 100
const ms = (value) => (Number.isFinite(value) && value >= 0 ? round(value) : null)

function observation(scenario, cold, measured, wallMs) {
  const timings = measured.timings ?? {}
  const seedCache = count(cold.timings?.cache_n)
  const cacheTokens = count(timings.cache_n)
  const promptTokens = count(timings.prompt_n)
  const decodeTokens = count(timings.predicted_n)
  const prefillMs = ms(timings.prompt_ms)
  const decodeMs = ms(timings.predicted_ms)
  const incomplete = [seedCache, cacheTokens, promptTokens, decodeTokens, prefillMs, decodeMs].includes(
    null,
  )
  const unexpectedHit = seedCache > 0 || (!scenario.cache && cacheTokens > 0)
  const status = unexpectedHit ? 'contaminated' : incomplete ? 'unverified' : 'measured'
  const answer = measured.choices?.[0]?.message?.content
  if (typeof answer !== 'string') throw Error('Missing assistant answer.')
  return {
    ...scenario,
    status,
    seedCache,
    cacheTokens,
    promptTokens,
    decodeTokens,
    prefillMs,
    decodeMs,
    wallMs: ms(wallMs),
    answer: answer.trim(),
    pass: answer.trim() === '45',
  }
}

function compare(pair) {
  const on = pair.find((r) => r.cache)
  const off = pair.find((r) => !r.cache)
  const comparable =
    pair.every((r) => r.status === 'measured') && on.cacheTokens + on.promptTokens === off.promptTokens
  const { repeat, depth, system, tool } = on
  return {
    repeat,
    depth,
    system,
    tool,
    comparable,
    passBoth: on.pass && off.pass,
    hit: comparable ? on.cacheTokens > 0 : null,
    prefillSavedMs: comparable ? round(off.prefillMs - on.prefillMs) : null,
    wallSavedMs: comparable ? round(off.wallMs - on.wallMs) : null,
  }
}

export async function run(
  { port = 8080, matrix = false, repeats = 1, dryRun = false } = {},
  send = fetch,
) {
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 10) throw Error('Choose 1–10 repeats.')
  const request = localClient(port, send)
  const mode = matrix ? 'matrix' : 'quick'
  const cases = conditions(matrix, repeats)
  if (dryRun) return { mode, port, chatRequests: cases.length * 2, cases }
  const models = await request('/v1/models')
  if (models.data?.length !== 1 || !models.data[0].id) throw Error('Use a single-model llama-server.')
  const model = models.data[0].id
  const padding = matrix ? await filler(request, paddingLine, 4096) : ''
  const log = matrix ? await filler(request, noisyLine, size.long) : ''

  const chat = (messages, cache, limit) =>
    request('/v1/chat/completions', {
      model,
      messages,
      temperature: 0,
      seed: 42,
      max_tokens: limit,
      stream: false,
      id_slot: 0,
      cache_prompt: cache,
      chat_template_kwargs: { enable_thinking: false },
    })

  const rows = []
  const started = new Date().toISOString()
  for (const scenario of cases) {
    const { seed, replay } = messages(
      scenario,
      scenario.depth ? padding : '',
      size[scenario.tool] ? log : '',
    )
    // Force a cold seed before every replay. The scripted reply keeps replay text identical across models.
    const cold = await chat(seed, false, 1)
    const start = performance.now()
    const result = await chat(replay, scenario.cache, 32)
    rows.push(observation(scenario, cold, result, performance.now() - start))
  }
  const pairs = []
  for (let i = 0; i < rows.length; i += 2) pairs.push(compare(rows.slice(i, i + 2)))
  return { schema: 'gauge.replay.v1', mode, started, model, port, rows, pairs }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({
      options: {
        port: { type: 'string', default: '8080' },
        matrix: { type: 'boolean' },
        repeats: { type: 'string', default: '1' },
        'dry-run': { type: 'boolean' },
        save: { type: 'boolean' },
      },
    })
    const report = await run({
      port: Number(values.port),
      matrix: values.matrix,
      repeats: Number(values.repeats),
      dryRun: values['dry-run'],
    })
    const json = JSON.stringify(report, null, 2)
    if (values.save && !values['dry-run']) {
      const folder = join(import.meta.dirname, '..', 'runs', 'replays')
      await mkdir(folder, { recursive: true })
      const file = join(folder, report.started.replaceAll(':', '-') + '.json')
      await writeFile(file, json, { flag: 'wx' })
      console.table(report.pairs)
      console.log('Saved ' + file)
    } else console.log(json)
  } catch (error) {
    console.error(
      'Replay failed. ' +
        error.message +
        (error.cause?.code === 'ECONNREFUSED' ? ' Start llama-server first.' : ''),
    )
    process.exitCode = 1
  }
}
