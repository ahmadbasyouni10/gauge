import { test } from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import http, { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

// Mock both sandbox commands. No real clients, runtimes or installed tools.
const tools = process.env.GAUGE_TOOLS
process.env.GAUGE_TOOLS = '/unused'
const { adapter, describe } = await import('../coding/adapter.mjs')
const { constrain, runTrial, validateConnection } = await import('../coding/runner.mjs')
const { manifest, readAttempt } = await import('../coding/pack.mjs')
const { summarize, validateTrials, workload } = await import('../web/coding-data.mjs')
const { plan } = await import('../coding/study.mjs')
if (tools === undefined) delete process.env.GAUGE_TOOLS
else process.env.GAUGE_TOOLS = tools

const spawnSync = childProcess.spawnSync
const cli = (input) =>
  spawnSync(process.execPath, [join(import.meta.dirname, '../coding/adapter.mjs')], {
    input, encoding: 'utf8', timeout: 5000, windowsHide: true,
  })
const key = '1'.repeat(32)
const alias = 'gauge-' + '2'.repeat(32)
const model = { id: 'q35-9', title: 'Local', variant: 'Q4', sha256: ['a'.repeat(64)], gpuLayers: 33 }
const config = {
  hardware: 'GPU · 12 GiB', engine: 'llama.cpp b13171', environment: 'Windows + WSL2',
  arguments: ['--offline', '--ctx-size', '16384'], models: [model],
  clients: ['opencode', 'aider'], rounds: 1, context: 16384, tasks: ['intervals'],
}
const task = await manifest('intervals')

test('native and legacy plans agree without adding files or private flags to the report', () => {
  const second = { ...model, id: 'other', cpuExperts: 29, sha256: ['b'.repeat(64), 'c'.repeat(64)] }
  const input = { ...config, rounds: 2, tasks: ['pool', 'csv', 'lru'], models: [model, second] }
  const legacy = plan({ ...input, models: input.models.map((m) => ({ ...m, files: ['a.gguf'] })) })
  const { study, schedule } = describe(input)
  assert.deepEqual(schedule.blocks.map((b) => b.attempts), legacy.blocks.map((b) => b.attempts))
  assert.deepEqual(study.clients, legacy.clients)
  assert.deepEqual(study.models[1].sha256, second.sha256)
  assert.deepEqual(study.models[1].extra, ['-ngl', '33', '--n-cpu-moe', '29'])
  assert.deepEqual(study.models[0].extra, ['-ngl', '33'])
  assert.throws(() => plan(input))
  for (const patch of [
    { arguments: ['--api-key', key] }, { arguments: ['-c', '8192'] }, { hardware: 'a\nb' },
    { models: [{ ...model, files: ['private.gguf'] }] }, { models: [{ ...model, sha256: ['?'] }] },
  ]) assert.throws(() => describe({ ...input, ...patch }))
})

test('accept only native endpoint fields and text or tool history', () => {
  for (const patch of [
    { port: 0 }, { port: 65536 }, { port: '80' }, { alias: 'gauge-q35-9' },
    { host: 'localhost' }, { key: 'bad' }, { key: alias.slice(6) },
  ]) assert.throws(() => validateConnection({ alias, key, port: 3000, ...patch }))
  const input = (msg) => constrain({ model: 'local', messages: [msg] }, 'local', 30, true)
  input({ role: 'assistant', content: null, tool_calls: [] })
  input({ role: 'tool', content: [{ type: 'text', text: 'local' }] })
  for (const type of ['image_url', 'input_audio', 'file', 'video_url', 'text'])
    assert.throws(() => input({ role: 'user', content: [{ type, text: 'x', image_url: {} }] }))
  const run = cli('{"connection":"' + key + '","private prompt"')
  assert.equal(run.status, 1)
  assert.equal(run.stdout, '')
  assert.equal(run.stderr.trim(), 'Study step failed.')
})

test('legacy connection failures retain the startup hint without exposing private diagnostics', async (t) => {
  t.mock.method(http, 'request', () => {
    const req = new EventEmitter()
    const error = Object.assign(Error('private diagnostic'), { code: 'ECONNREFUSED' })
    req.end = () => req.emit('error', error)
    return req
  })
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  const args = { taskId: 'intervals', model: 'gauge-q35-9', client: 'aider' }
  await assert.rejects(runTrial(args), { cause: { code: 'ECONNREFUSED' } })
  const connection = { port: 3000, key, alias }
  await assert.rejects(runTrial({ ...args, connection }), (err) =>
    !err.cause && err.message === 'The local runtime is unavailable.')
})

function tap(suite, syntax) {
  const names = syntax ? [suite + '.mjs'] : task.tests[suite]
  const lines = names.map((name, i) => (i || syntax ? 'not ok ' : 'ok ') + (i + 1) + ' - ' + name)
  if (syntax) lines.push('  error: "Unexpected token"', "  name: 'SyntaxError'")
  return [
    'TAP version 13', ...lines, '1..' + names.length, '# tests ' + names.length,
    '# pass ' + (syntax ? 0 : 1), '# fail ' + (names.length - (syntax ? 0 : 1)), '# duration_ms 10', '',
  ].join('\n')
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'gauge adapter Ω-'))
  const observed = { requests: [], launches: [], replies: [], mode: '' }
  const server = createServer(async (req, res) => {
    const { mode } = observed
    let data = ''
    for await (const part of req) data += part
    const body = data && JSON.parse(data)
    observed.requests.push({ path: req.url, auth: req.headers.authorization, body })
    if (mode === 'redirect') return res.writeHead(302, { location: '/unexpected' }).end()
    res.setHeader('content-type', body.stream ? 'text/event-stream' : 'application/json')
    if (!body) return res.end(JSON.stringify({ data: [{ id: mode === 'wrong' ? 'other' : alias }] }))
    if (observed.onPost?.(body, res)) return
    const completion = {
      model: alias, choices: [{ finish_reason: 'stop', delta: { content: mode === 'echo' ? key : 'Ω' } }],
      usage: mode === 'missing' ? undefined : { prompt_tokens: 5, completion_tokens: mode === 'budget' ? 2048 : 4 },
      timings: { cache_n: mode === 'warm' ? 1 : 0, prompt_ms: 1, predicted_ms: 3 },
    }
    const text = JSON.stringify(completion)
    if (!body.stream) return res.end(text)
    res.write('data: ' + text.slice(0, 20))
    setImmediate(() => res.end(text.slice(20) + '\r\n\r\n' + (mode === 'cut' ? '' : 'data: [DONE]\n\n')))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    server.close()
    await rm(root, { recursive: true, force: true })
  })
  t.mock.method(console, 'error', () => {})
  t.mock.method(childProcess, 'spawnSync', (_, args) => {
    if (args.includes('--verify')) return { status: 0, stdout: '' }
    if (observed.mode === 'sandbox') return { status: 1, stdout: '', stderr: 'bwrap failed' }
    if (observed.mode === 'hung') return { status: null, error: { code: 'ETIMEDOUT' } }
    return { status: 1, stdout: tap(args.at(-1), observed.mode === 'syntax') }
  })
  t.mock.method(childProcess, 'spawn', (_, args) => {
    observed.launches.push(args)
    const [client, model] = args.slice(-3)
    const { mode } = observed
    const proc = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      kill() {},
    })
    const send = (obj) => proc.stdout.write(JSON.stringify(obj) + '\n')
    const close = (code) => {
      proc.stdout.end()
      proc.emit('close', code)
    }
    observed.crash = () => close(9)
    const issue = () => send({
      id: 1, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'test' }], stream: client === 'opencode' }),
    })
    const finish = () => {
      const files = mode === 'syntax' ? { 'ranges.mjs': 'export {} ???' } : task.before
      send({ result: { files, wallMs: 20, extras: [], exit: mode === 'client' ? 1 : 0, touchedTests: mode === 'scope' } })
      close(mode === 'crash' ? 9 : 0)
    }
    proc.stdin.on('data', (data) => {
      const msg = JSON.parse(data)
      if (msg.chunk) observed.replies.push(Buffer.from(msg.chunk, 'base64').toString('utf8'))
      observed.onReply?.(msg)
      if (msg.end) mode === 'budget' || mode === 'retry' ? issue() : finish()
    })
    proc.stdin.once('end', () => close(1))
    queueMicrotask(mode === 'empty' ? finish : observed.onStart ?? issue)
    return proc
  })
  syncBuiltinESMExports()
  const connection = { port: server.address().port, alias, key }
  const job = async (name, settings = config) => {
    const directory = join(root, name)
    await mkdir(directory)
    const base = { config: settings, directory }
    observed.mode = ''
    await adapter({ action: 'prepare', ...base })
    return {
      ...base,
      block: { ...base, action: 'block', round: 1, model: model.id, connection },
      pack: { ...base, action: 'pack' },
    }
  }
  return { root, observed, job }
}

function trialClock(t) {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  return (ms = 180000) => {
    now += ms
    t.mock.timers.tick(ms)
  }
}

test('the deadline interrupts a streamed reply and an unanswered JSON request without stopping the block', async (t) => {
  const { observed, job } = await fixture(t)
  const { directory, block, pack } = await job('timeout')
  const advance = trialClock(t)
  observed.onPost = (body, res) => {
    if (body.stream) res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')
    else advance()
    return true
  }
  observed.onReply = (msg) => {
    if (msg.chunk) advance()
  }
  await adapter(block)
  await adapter(pack)
  const report = JSON.parse(await readFile(join(directory, 'coding.json')))
  assert.deepEqual(report.attempts.map((r) => r.client), config.clients)
  assert.equal(observed.replies.length, 1)
  for (const row of report.attempts) {
    assert.equal(row.status, 'timeout')
    assert.equal(row.interruptedMs, 180000)
    assert.equal(row.wallMs, 180000)
    assert.deepEqual(row.calls, [])
    assert.deepEqual(row.edits, {})
    assert.deepEqual(row.public, Array(3).fill(null))
    assert.deepEqual(row.hidden, Array(5).fill(null))
  }
  for (const row of summarize(report)) {
    assert.equal(row.solved, 0)
    assert.equal(row.wall, 180000)
    assert.equal(workload(row).timed, null)
  }
  const dir = join(directory, 'q35-9-r1', 'intervals-aider')
  const file = join(dir, 'result.json')
  const raw = JSON.parse(await readFile(file))
  for (const change of [
    { interruptedMs: undefined }, { interruptedMs: 0 }, { interruptedMs: 180001 },
    { wallMs: 179999, elapsedMs: 179999 }, { status: 'complete' },
  ]) {
    await writeFile(file, JSON.stringify({ ...raw, ...change }))
    await assert.rejects(readAttempt(dir, task, 1, 'gauge-q35-9', 'aider', true))
    const copy = structuredClone(report)
    Object.assign(copy.attempts[0], change)
    assert.throws(() => validateTrials(copy))
  }
})

test('interrupting a JSON body retains only finished usage and counts the entire elapsed time', async (t) => {
  const { observed, job } = await fixture(t)
  const { directory, block, pack } = await job('partial', { ...config, clients: ['aider'] })
  const advance = trialClock(t)
  observed.mode = 'retry'
  observed.onPost = (body, res) => {
    if (!body.cache_prompt) {
      advance(100)
      return false
    }
    res.write('{"usage":{"completion_tokens":900},')
    return true
  }
  let responses = 0
  observed.onReply = (msg) => {
    if (msg.status && ++responses === 2) advance(179900)
  }
  await adapter(block)
  await adapter(pack)
  const report = JSON.parse(await readFile(join(directory, 'coding.json')))
  const [row] = summarize(report)
  assert.equal(row.attempts[0].interruptedMs, 179900)
  assert.equal(row.attempts[0].calls.length, 1)
  assert.equal(row.output, 4)
  assert.equal(row.wall, 180000)
  assert.equal(workload(row).timed, null)
})

test('cancellation, a crash or a broken stream still invalidates the block', async (t) => {
  const { observed, job } = await fixture(t)
  const advance = trialClock(t)
  for (const mode of ['cancel', 'reset', 'crash']) {
    const { block, pack } = await job(mode)
    const ctrl = new AbortController()
    let socket
    observed.onPost = (_, res) => {
      socket = res.socket
      res.write('data: {"choices":[]}\n\n')
      return true
    }
    observed.onReply = (msg) => {
      if (!msg.chunk) return
      if (mode === 'reset') socket.destroy()
      else if (mode === 'crash') observed.crash()
      else {
        advance()
        ctrl.abort()
      }
    }
    await assert.rejects(adapter(block, ctrl.signal),
      mode === 'cancel' ? { name: 'AbortError' } : /Invalid client or runtime reply/)
    await assert.rejects(adapter(pack))
  }
})

test('a timeout before the first request is not a measurement', async (t) => {
  const { observed, job } = await fixture(t)
  const { block, pack } = await job('stalled-client')
  observed.onStart = trialClock(t)
  await assert.rejects(adapter(block), /client sent no requests/)
  await assert.rejects(adapter(pack))
})

test('authenticated streaming and JSON trials pack with stable client IDs and no credentials', async (t) => {
  const { observed, job } = await fixture(t)
  const { directory, block, pack } = await job('complete')
  const bad = cli(JSON.stringify({ ...block, connection: { ...block.connection, key: 'invalid' } }))
  assert.equal(bad.status, 1)
  assert.equal(bad.stderr.trim(), 'Invalid private runtime connection.')
  await assert.rejects(adapter({ ...block, round: 2 }))
  await assert.rejects(adapter({ ...block, config: { ...config, engine: 'changed' } }))
  await assert.rejects(adapter(pack))
  await adapter(block)
  await assert.rejects(adapter(block))
  const run = cli(JSON.stringify(pack))
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stdout, '')
  await assert.rejects(adapter(pack), { code: 'EEXIST' })
  const report = JSON.parse(await readFile(join(directory, 'coding.json')))
  assert.deepEqual(report.attempts.map((r) => r.client), config.clients)
  assert.ok(report.attempts.every((r) => !Object.keys(r.edits).length && r.hidden.length === 5))
  assert.deepEqual(observed.requests.map((r) => r.path),
    ['/v1/models', '/v1/chat/completions', '/v1/models', '/v1/chat/completions'])
  assert.ok(observed.requests.every((r) => r.auth === 'Bearer ' + key))
  assert.ok(observed.requests.filter((r) => r.body).every((r) => r.body.model === alias && !r.body.cache_prompt))
  assert.match(observed.replies.join(''), /gauge-q35-9/)
  let outputs = JSON.stringify([observed.launches, observed.replies])
  for (const path of await readdir(directory, { recursive: true, withFileTypes: true }))
    if (path.isFile()) outputs += await readFile(join(path.parentPath, path.name), 'utf8')
  for (const secret of [alias, key]) assert.ok(!outputs.includes(secret))
})

test('scope violations, syntax errors and exhausted generation budgets remain losses', async (t) => {
  const { observed, job } = await fixture(t)
  for (const [mode, status] of [['scope', 'out of scope'], ['syntax', 'complete'], ['budget', 'budget']]) {
    const { directory, block, pack } = await job(mode, { ...config, clients: ['opencode'] })
    observed.mode = mode
    await adapter(block)
    await adapter(pack)
    const [row] = JSON.parse(await readFile(join(directory, 'coding.json'))).attempts
    assert.equal(row.status, status)
    assert.deepEqual(row.hidden, Array(5).fill(null))
    assert.deepEqual(row.public, Array(3).fill(null))
    if (mode === 'syntax') assert.match(row.error, /Unexpected token/)
  }
})

test('incomplete or invalid measurements fail the block and cannot be packed', async (t) => {
  const { root, observed, job } = await fixture(t)
  observed.mode = 'sandbox'
  await assert.rejects(adapter({ action: 'prepare', config, directory: root }))
  assert.deepEqual(await readdir(root), [])
  for (const mode of [
    'redirect', 'wrong', 'echo', 'cut', 'warm', 'missing', 'empty', 'crash', 'client', 'sandbox', 'hung',
  ]) {
    const { block, pack } = await job(mode)
    observed.mode = mode
    await assert.rejects(adapter(block), undefined, mode)
    await assert.rejects(adapter(pack), undefined, mode)
  }
  assert.ok(!observed.requests.some((r) => r.path === '/unexpected'))
  assert.ok(!observed.replies.join('').includes(key))
  const changed = await job('changed')
  await adapter(changed.block)
  const result = join(changed.directory, 'q35-9-r1', 'intervals-opencode', 'result.json')
  const row = JSON.parse(await readFile(result))
  await writeFile(result, JSON.stringify({ ...row, wallMs: row.wallMs + 5 }))
  await assert.rejects(adapter(changed.pack), /changed study block/)
  await writeFile(join(changed.directory, 'q35-9-r1', 'intervals-opencode', 'public.tap'), '')
  await assert.rejects(adapter(changed.pack), /Incomplete grader transcript/)
  const { directory, block, pack } = await job('interrupted')
  await assert.rejects(adapter(block, AbortSignal.abort()))
  await assert.rejects(adapter(pack))
  await assert.rejects(readFile(join(directory, 'coding.json')), { code: 'ENOENT' })
})
