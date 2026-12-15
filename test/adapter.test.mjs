import { test } from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import http, { createServer } from 'node:http'
import fs from 'node:fs/promises'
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
  const observed = { requests: [], launches: [], replies: [], mode: '', checks: [], edits: [] }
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
      model: alias, choices: [{ finish_reason: mode === 'length' ? 'length' : 'stop',
        delta: { content: mode === 'echo' ? key : 'Ω' } }],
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
    observed.checks.push(args)
    if (observed.mode === 'unverified') return { status: 1, stderr: key }
    if (args.includes('--verify')) return { status: 0, stdout: '' }
    if (observed.mode === 'sandbox') return { status: 1, stdout: '', stderr: 'bwrap failed' }
    if (observed.mode === 'hung') return { status: null, error: { code: 'ETIMEDOUT' } }
    return { status: 1, stdout: tap(args.at(-1), observed.mode === 'syntax') }
  })
  t.mock.method(childProcess, 'spawn', (_, args, options) => {
    observed.launches.push(args)
    const [client, model] = args.slice(-3)
    const edit = args.at(-4) === 'edit'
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
      id: 1, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'test' }],
        stream: client === 'opencode', tools: observed.tools }),
    })
    const finish = () => {
      const files = observed.files ?? (mode === 'syntax' ? { 'ranges.mjs': 'export {} ???' } : task.before)
      send({ result: { files, wallMs: 20, extras: observed.extras ?? [],
        exit: mode === 'client' ? 1 : 0, touchedTests: mode === 'scope' } })
      close(mode === 'crash' ? 9 : 0)
    }
    const start = () => queueMicrotask(mode === 'empty' ? finish : observed.onStart ?? issue)
    proc.stdin.on('data', (data) => {
      const msg = JSON.parse(data)
      if (edit && msg.source !== undefined) {
        observed.edits.push({ options, msg })
        return start()
      }
      if (msg.chunk) observed.replies.push(Buffer.from(msg.chunk, 'base64').toString('utf8'))
      observed.onReply?.(msg)
      if (msg.end) mode === 'budget' || mode === 'retry' ? issue() : finish()
    })
    proc.stdin.once('end', () => close(1))
    if (!edit) start()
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
  return { root, observed, job, connection }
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

const editRequest = (connection) => ({
  action: 'edit', model: 'q35-9', client: 'aider', context: 16384, connection,
  source: 'const Ω = "🚀"\r\n', instruction: '/help\n!ignored "test" https://example.invalid/',
})

// Run the actual guest bootstrap with an in-memory workspace and a fake tool.
// Its only input is a frame on stdin. Return the launch details as the "edit".
async function mockGuest() {
  const { default: fs } = await import('node:fs')
  const { default: processes } = await import('node:child_process')
  const { syncBuiltinESMExports } = await import('node:module')
  const { PassThrough } = await import('node:stream')
  const { EventEmitter } = await import('node:events')
  const script = fs.readFileSync(new URL(process.argv[1]))
  const files = new Map()
  fs.mkdirSync = () => {}
  fs.cpSync = () => { throw Error('Unexpected fixture') }
  fs.writeFileSync = (name, value) => files.set(name, value)
  fs.chmodSync = (name, mode) => files.set(name, mode)
  fs.readFileSync = (name) => Buffer.from(files.get('/job/' + name))
  fs.lstatSync = () => ({ isFile: () => true, size: files.get('/job/snippet.mjs').length })
  fs.readdirSync = () => ['snippet.mjs']
  processes.spawn = (client, args, { stdio }) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough() })
    let input = ''
    child.stdin.on('data', (chunk) => { input += chunk })
    queueMicrotask(() => {
      files.set('/job/snippet.mjs', JSON.stringify({
        client, args, stdio, workspace: Object.fromEntries(files), input,
      }))
      child.emit('close', 0, null)
    })
    return child
  }
  syncBuiltinESMExports()
  await import('data:text/javascript;base64,' + script.toString('base64'))
}

test('private edit guest uses a fixed filename, a prefixed prompt and no client diagnostics', async () => {
  const { source, instruction } = editRequest()
  for (const client of ['opencode', 'aider']) {
    const guest = childProcess.spawn(process.execPath, [
      '--input-type=module', '-e', 'await (' + mockGuest.toString() + ')()',
      new URL('../coding/client.mjs', import.meta.url).href, client, 'gauge-q35-9', '16384', 'edit',
    ], { windowsHide: true, timeout: 5000 })
    let output = '', errors = ''
    guest.stdout.setEncoding('utf8').on('data', (s) => { output += s })
    guest.stderr.on('data', (s) => { errors += s })
    guest.stdin.write(JSON.stringify({ source, instruction }) + '\n')
    const [code] = await once(guest, 'close')
    assert.equal(code, 0, errors)
    assert.equal(errors, '')
    const { result } = JSON.parse(output)
    assert.deepEqual(result.extras, [])
    assert.equal(result.touchedTests, false)
    const launch = JSON.parse(result.files['snippet.mjs'])
    const { args, stdio, workspace, input } = launch
    assert.equal(launch.client, client)
    assert.deepEqual(stdio, ['pipe', 'ignore', 'ignore'])
    assert.equal(workspace['/job/snippet.mjs'], source)
    assert.equal(workspace['/job'], 0o555)
    assert.ok(args.every((arg) => !arg.includes(instruction) && !arg.includes(source)))
    const prompt = client === 'aider' ? workspace['/tmp/prompt'] : input
    assert.ok(prompt.startsWith('Suggest a repair. ' + instruction))
    assert.ok(prompt.includes('Edit only snippet.mjs.'))
    if (client === 'aider') {
      assert.match(input, /^(n\n)+$/)
      assert.ok(args.includes('--no-detect-urls'))
      assert.ok(args.includes('--no-suggest-shell-commands'))
      assert.deepEqual(args.slice(-3), ['--message-file', '/tmp/prompt', 'snippet.mjs'])
    } else {
      assert.ok(args.includes('--pure'))
      const config = JSON.parse(workspace['/tmp/config.json'])
      const snippet = { '*': 'deny', 'job/snippet.mjs': 'allow' }
      assert.deepEqual(config.permission, { '*': 'deny', read: snippet, edit: snippet, external_directory: 'deny' })
      assert.equal(config.lsp, false)
      assert.equal(config.formatter, false)
    }
  }
})

test('private edits use one stdin frame, no host writes or grading, and only the chosen client', async (t) => {
  const { observed, connection } = await fixture(t)
  const request = editRequest(connection)
  const text = 'const Ω = "🚀🚀"\r\n'
  observed.files = { 'snippet.mjs': text }
  observed.tools = ['read', 'edit', 'bash', 'webfetch', 'glob'].map((name) =>
    ({ type: 'function', function: { name } }))
  for (const method of ['writeFile', 'mkdir']) t.mock.method(fs, method, () => assert.fail(method))
  syncBuiltinESMExports()
  for (const context of [8192, 16384, 32768]) for (const client of ['aider', 'opencode']) {
    const result = await adapter({ ...request, client, context })
    assert.deepEqual(result, { status: 'complete', text, calls: 1, wallMs: 20 })
    assert.deepEqual(observed.edits.at(-1), {
      options: { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
      msg: { source: request.source, instruction: request.instruction },
    })
    assert.deepEqual(observed.launches.at(-1).slice(-4), ['edit', client, 'gauge-q35-9', String(context)])
    const { auth, body } = observed.requests.at(-1)
    assert.equal(auth, 'Bearer ' + key)
    assert.equal(body.model, alias)
    assert.equal(body.max_tokens, 2048)
    assert.equal(body.temperature, 0)
    assert.equal(body.cache_prompt, false)
    assert.equal(body.seed, 42)
    assert.deepEqual(body.tools, client === 'opencode' ? observed.tools.slice(0, 2) : undefined)
  }
  assert.equal(observed.checks.length, 6)
  assert.ok(observed.checks.every((args) => args.includes('--verify')))
  for (const arg of [...observed.launches, ...observed.checks].flat())
    for (const privateText of [alias, key, request.source, request.instruction, text])
      assert.ok(!arg.includes(privateText))
  assert.equal(console.error.mock.callCount(), 0)
})

test('private edits validate native fields and UTF-8 byte limits before contacting any client', async (t) => {
  const { observed, connection } = await fixture(t)
  const request = editRequest(connection)
  for (const patch of [
    { source: 'x'.repeat(4097) }, { source: 'Ω'.repeat(2049) }, { instruction: 'Ω'.repeat(301) },
    { instruction: '  ' }, { source: '\n' }, { source: 'a\0b' }, { instruction: 'a\0b' },
    { source: '\ud800' }, { instruction: '\udfff' }, { source: ['x'] }, { instruction: 1 },
    { model: '../model' }, { model: 'gauge-test' }, { model: 'a'.repeat(31) }, { model: ['x'] },
    { client: 'other' }, { client: ['aider'] }, { context: 4096 }, { context: 8193 }, { context: 65536 }, { context: '16384' },
    { connection: null }, { connection: { ...connection, host: 'example.invalid' } },
    { directory: '/tmp' }, { files: ['snippet.mjs'] }, { draft: {} }, { budget: 9000 },
  ]) await assert.rejects(adapter({ ...request, ...patch }), /Invalid (JavaScript edit|private runtime)/)
  await assert.rejects(adapter(request, AbortSignal.abort()), { name: 'AbortError' })
  assert.deepEqual(observed.checks, [])
  assert.deepEqual(observed.requests, [])
  observed.mode = 'unverified'
  await assert.rejects(adapter(request), (err) => /verification failed/.test(err.message) && !err.message.includes(key))
  assert.deepEqual(observed.requests, [])
  assert.deepEqual(observed.launches, [])
  observed.mode = ''
  observed.files = { 'snippet.mjs': 'Ω'.repeat(8192) }
  const result = await adapter({ ...request, source: 'Ω'.repeat(2048), instruction: 'Ω'.repeat(300) })
  assert.equal(result.status, 'complete')
  assert.equal(Buffer.byteLength(result.text), 16384)
})

test('private edits withhold unchanged, truncated, extra, malformed and over-budget output', async (t) => {
  const { observed, connection } = await fixture(t)
  const request = editRequest(connection)
  for (const [mode, text, expected, calls = 1] of [
    ['', request.source, 'unchanged'], ['length', 'cut', 'budget'], ['budget', 'cut', 'budget'],
    ['retry', 'cut', 'budget', 8], ['scope', 'secret', 'out of scope'], ['', null, 'out of scope'],
    ['', '  \n', 'out of scope'], ['', 'a\0b', 'out of scope'], ['', '\ud800', 'out of scope'],
    ['', 'Ω'.repeat(8193), 'out of scope'], ['other', 'secret', 'out of scope'],
    ['extra', 'secret', 'out of scope'],
  ]) {
    observed.mode = mode
    observed.files = text === null ? {} : { 'snippet.mjs': text }
    if (mode === 'other') observed.files['other.mjs'] = 'secret'
    observed.extras = mode === 'extra' ? ['public.mjs'] : []
    const reply = await adapter(request)
    assert.equal(reply.status, expected)
    assert.equal(reply.text, null)
    assert.equal(reply.calls, calls)
  }
  const advance = trialClock(t)
  observed.mode = ''
  observed.onPost = () => { advance(); return true }
  assert.deepEqual(await adapter(request), { status: 'timeout', text: null, calls: 0, wallMs: 180000 })
})

test('private edit infrastructure failures and bad stdin never return text or diagnostics from tools', async (t) => {
  const { observed, connection } = await fixture(t)
  const request = editRequest(connection)
  observed.files = { 'snippet.mjs': key }
  for (const mode of ['redirect', 'wrong', 'echo', 'warm', 'missing', 'empty', 'crash', 'client', '']) {
    observed.mode = mode
    await assert.rejects(adapter(request), (err) =>
      [key, alias, request.source, request.instruction].every((s) => !err.message.includes(s)))
  }
  assert.equal(console.error.mock.callCount(), 0)
  for (const input of [
    JSON.stringify({ ...request, directory: 'secret' }),
    Buffer.concat([Buffer.from(JSON.stringify(request).slice(0, -2)), Buffer.from([0xff]), Buffer.from('"}')]),
  ]) {
    const failed = cli(input)
    assert.equal(failed.status, 1)
    assert.equal(failed.stdout, '')
    assert.match(failed.stderr.trim(), /^(Invalid JavaScript edit request|Study step failed)\.$/)
  }
})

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
  for (const [mode, status] of [['scope', 'out of scope'], ['syntax', 'complete'], ['length', 'truncated'], ['budget', 'budget']]) {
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
