import { spawn, spawnSync } from 'node:child_process'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { once } from 'node:events'
import { request } from 'node:http'
import { addAbortSignal } from 'node:stream'

const root = import.meta.dirname
const windows = process.platform === 'win32'
const hash = (data) => createHash('sha256').update(data).digest('hex')
const read = (file) => readFile(file, 'utf8')
const safeId = /^[a-z0-9][a-z0-9_-]{0,35}$/
export const policy = { tokens: 2048, calls: 8, seconds: 180, temperature: 0, seed: 42 }
// Only literal diagnostics from this class may reach the native controller.
export class StudyError extends Error {}
const tools = process.env.GAUGE_TOOLS
function linux(path) {
  if (!windows) return path
  if (!/^[A-Za-z]:\\/.test(path)) throw Error('Expected a local drive')
  return '/mnt/' + path[0].toLowerCase() + path.slice(2).replaceAll('\\', '/')
}
export function checkClients() {
  if (!tools?.startsWith('/')) throw Error('Set GAUGE_TOOLS to your installed Linux tools directory.')
  const args = ['python3', '-IB', linux(join(root, 'bootstrap.py')), '--verify', tools]
  const result = spawnSync(
    windows ? 'wsl.exe' : args[0],
    windows ? ['-d', process.env.GAUGE_DISTRO || 'Ubuntu', '--exec', ...args] : args.slice(1),
    { windowsHide: true, encoding: 'utf8', timeout: 240000, maxBuffer: 65536 },
  )
  if (result.status !== 0)
    throw Error(
      'Client verification failed. See coding/INSTALL.md. ' +
        String(result.error?.message || result.stderr || result.stdout || '')
          .trim()
          .slice(0, 600),
    )
  return result.stdout.trim()
}
// Native requests must never forward diagnostics from a tool or its environment.
export function verifyClients() {
  try {
    checkClients()
  } catch {
    throw new StudyError('Isolated client verification failed. Check GAUGE_TOOLS and the Linux environment.')
  }
}
function isolated(mode, path, ...args) {
  if (!tools?.startsWith('/')) throw Error('Set GAUGE_TOOLS to the absolute Linux tooling directory')
  const launch = ['bash', linux(join(root, 'isolate.sh')), tools, mode]
  if (mode !== 'edit') launch.push(linux(path))
  launch.push(...args)
  return windows
    ? ['wsl.exe', ['-d', process.env.GAUGE_DISTRO || 'Ubuntu', '--exec', ...launch]]
    : ['bash', launch.slice(1)]
}
export function constrain(input, model, remaining, first) {
  if (!Array.isArray(input.messages) || input.model !== model) throw Error('Unexpected request routing')
  // llama.cpp can fetch media URLs. Allow plain text and assistant tool
  // history, including OpenAI's null-content form, on this local bridge.
  for (const msg of input.messages) {
    const content = msg.content
    if (typeof content === 'string') continue
    if (content == null && msg.role === 'assistant' && Array.isArray(msg.tool_calls)) continue
    if (
      Array.isArray(content) &&
      content.every((p) => p.type === 'text' && typeof p.text === 'string' &&
        Object.keys(p).every((k) => k === 'type' || k === 'text'))
    )
      continue
    throw Error('Expected text messages.')
  }
  const body = {
    model,
    messages: input.messages,
    stream: !!input.stream,
    temperature: policy.temperature,
    seed: policy.seed,
    top_p: 1,
    max_tokens: remaining,
    cache_prompt: !first,
    id_slot: 0,
    chat_template_kwargs: { enable_thinking: false },
  }
  for (const k of ['tools', 'tool_choice', 'parallel_tool_calls', 'stop'])
    if (input[k] !== undefined) body[k] = input[k]
  if (body.stream) body.stream_options = { include_usage: true }
  return body
}

export function validateConnection(connection) {
  if (
    !Number.isInteger(connection?.port) ||
    connection.port < 1 ||
    connection.port > 65535 ||
    typeof connection.alias !== 'string' ||
    !/^gauge-[a-f0-9]{32}$/.test(connection.alias) ||
    typeof connection.key !== 'string' ||
    !/^[a-f0-9]{32}$/.test(connection.key) ||
    connection.alias.includes(connection.key) ||
    Object.keys(connection).some((k) => !['port', 'alias', 'key'].includes(k))
  )
    throw new StudyError('Invalid private runtime connection.')
}

// Direct numeric loopback only. Do not consult an environment proxy, follow
// redirects, or include a server error body in the client log.
async function localRequest(port, connection, signal, body) {
  const headers = {}
  if (connection) headers.Authorization = 'Bearer ' + connection.key
  if (body) headers['Content-Type'] = 'application/json'
  const req = request({
    hostname: '127.0.0.1',
    port,
    agent: false,
    method: body ? 'POST' : 'GET',
    path: body ? '/v1/chat/completions' : '/v1/models',
    headers,
    signal,
  })
  const response = new Promise((resolve, reject) => {
    req.once('response', resolve)
    req.on('error', reject)
  })
  req.end(body && JSON.stringify(body))
  const res = await response.catch((cause) => {
    // Only a request flushed to the runtime can count against a trial.
    if (
      body &&
      req.writableFinished &&
      signal.aborted &&
      cause.code === 'ABORT_ERR' &&
      cause.cause === signal.reason
    )
      throw cause
    // The legacy suggestion command uses ECONNREFUSED for its startup hint.
    if (!connection && cause.code === 'ECONNREFUSED')
      throw Error('The local runtime is unavailable.', { cause: { code: 'ECONNREFUSED' } })
    throw new StudyError('The local runtime is unavailable.')
  })
  if (res.statusCode !== 200) {
    res.destroy()
    if ([401, 403].includes(res.statusCode)) throw new StudyError('Runtime authentication failed.')
    throw new StudyError('The local runtime rejected the request.')
  }
  // Once headers arrive, aborting only the request can surface as a socket
  // reset. Preserve our reason on the response stream as well.
  return addAbortSignal(signal, res)
}

async function readResponse(res) {
  const chunks = []
  let bytes = 0
  for await (const chunk of res) {
    bytes += chunk.length
    if (bytes > 8 * 1024 * 1024) throw Error('Runtime response too large.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

// Keep the public model ID stable even inside streamed response frames.
// No raw runtime headers, diagnostics or credentials cross the client pipe.
async function* privateReply(res, stream, connection, model) {
  const frame = (data) => {
    const value = JSON.parse(data)
    if (value.error || (value.model !== undefined && value.model !== connection.alias))
      throw Error('Invalid runtime response.')
    if (value.model !== undefined) value.model = model
    const text = JSON.stringify(value)
    if (text.includes(connection.key) || text.includes(connection.alias))
      throw Error('Invalid runtime response.')
    return text
  }
  if (!stream) {
    yield Buffer.from(frame(await readResponse(res)))
    return
  }
  let pending = '',
    size = 0,
    done = false
  res.setEncoding('utf8')
  for await (const chunk of res) {
    size += chunk.length
    if (size > 16 * 1024 * 1024) throw Error('Runtime event stream too large.')
    const lines = (pending + chunk).split('\n')
    pending = lines.pop()
    for (const line of lines) {
      if (!line.startsWith('data:')) continue
      if (done) throw Error('Unexpected event after completion.')
      const data = line.slice(5).trim()
      done = data === '[DONE]'
      yield Buffer.from('data: ' + (done ? data : frame(data)) + '\n\n')
    }
  }
  if (!done || pending.trim()) throw new StudyError('Incomplete runtime stream.')
}
export function telemetry(text, stream) {
  const records = stream
    ? text
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:') && l.slice(5).trim() !== '[DONE]')
        .map((l) => JSON.parse(l.slice(5)))
    : [JSON.parse(text)]
  const usage = records.findLast((r) => r.usage)?.usage
  const timing = records.findLast((r) => r.timings)?.timings
  const names = []
  for (const r of records) {
    const c = r.choices?.[0]
    for (const t of (c?.delta || c?.message)?.tool_calls || [])
      if (t.function?.name) names.push(t.function.name)
  }
  return {
    input: usage?.prompt_tokens ?? null,
    output: usage?.completion_tokens ?? timing?.predicted_n ?? null,
    cached: timing?.cache_n ?? usage?.prompt_tokens_details?.cached_tokens ?? null,
    readMs: timing?.prompt_ms ?? null,
    writeMs: timing?.predicted_ms ?? null,
    tools: names,
    finish: records.findLast((r) => r.choices?.[0]?.finish_reason)?.choices[0].finish_reason ?? null,
  }
}
export function grade(dir, suite, expected) {
  const [bin, args] = isolated('grade', dir, suite)
  const run = spawnSync(bin, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
    maxBuffer: 1e6,
  })
  const value = (key) => Number(run.stdout?.match(new RegExp('^# ' + key + ' (\\d+)$', 'm'))?.[1] ?? 0)
  return {
    passed: value('pass'),
    total: expected,
    observed: value('tests'),
    ok:
      !run.error &&
      run.status === 0 &&
      expected > 0 &&
      value('tests') === expected &&
      value('pass') === expected,
    log: (run.stdout ?? '') + (run.stderr ?? ''),
    error: run.error?.code ?? (![0, 1].includes(run.status) ? 'GRADER_EXIT' : undefined),
  }
}
export const reviewPrompt =
  'Review the existing draft from another client against the following original issue. Correct any defects you find. If it is already correct, leave the files unchanged. '

export function remainingBudget(draft) {
  const tokens = policy.tokens - (draft?.calls ?? []).reduce((s, c) => s + c.output, 0)
  const calls = policy.calls - (draft?.calls.length ?? 0)
  const ms = policy.seconds * 1000 - (draft?.wallMs ?? 0)
  if (
    ![tokens, calls, ms].every((n) => Number.isSafeInteger(n) && n > 0) ||
    tokens > policy.tokens ||
    ms > policy.seconds * 1000
  )
    throw Error('Draft leaves no usable review budget')
  return { tokens, calls, ms }
}

async function checkModel(port, connection, model, signal) {
  const deadline = AbortSignal.timeout(5000)
  const check = signal ? AbortSignal.any([signal, deadline]) : deadline
  const meta = JSON.parse(await readResponse(await localRequest(port, connection, check)))
  if (!Array.isArray(meta.data) || meta.data.length !== 1 || meta.data[0]?.id !== (connection?.alias ?? model))
    throw new StudyError('Wrong active model.')
  signal?.throwIfAborted()
}

export async function runTrial({
  taskId,
  model,
  client,
  out,
  signal,
  context = 16384,
  source,
  draft,
  port = 18444,
  connection,
}) {
  if (!safeId.test(taskId) || !safeId.test(model) || !['opencode', 'aider'].includes(client))
    throw Error('Invalid identifiers')
  signal?.throwIfAborted()
  if (connection !== undefined) {
    validateConnection(connection)
    if (source || draft) throw Error('Private sessions require a controlled task.')
    port = connection.port
  } else if (source ? ![8080, 8081].includes(port) : port !== 18444)
    throw Error('Invalid local service')
  const taskDir = source || join(root, 'tasks', taskId)
  const task = JSON.parse(await read(join(taskDir, 'task.json')))
  if (
    task.id !== taskId ||
    Boolean(source) !== Boolean(task.suggestion) ||
    !task.editable.every((f) => /^[a-z0-9][a-z0-9_.-]*\.[a-z0-9]+$/i.test(f))
  )
    throw Error('Invalid manifest')
  await checkModel(port, connection, model, signal)
  const dir = join(out, taskId + '-' + client)
  await mkdir(dir, { recursive: false })
  const gradeDir = join(dir, source ? 'proposal' : 'grade')
  await mkdir(gradeDir)
  const inputs = {}
  for (const f of source ? task.editable : [...task.editable, 'public.mjs'])
    inputs[f] = await read(join(taskDir, 'fixture', f))
  const hidden = source ? '' : await read(join(taskDir, 'hidden.mjs'))
  const run = {
    taskId,
    client,
    model,
    started: new Date().toISOString(),
    fingerprint: hash(JSON.stringify([task, inputs, hidden])),
    calls: [],
    status: 'error',
  }
  const budget = remainingBudget(draft)
  let clientDir = taskDir
  if (draft) {
    if (
      source ||
      draft.taskId !== taskId ||
      draft.model !== model ||
      draft.status !== 'complete' ||
      draft.fingerprint !== run.fingerprint
    )
      throw Error('Review draft and task do not match')
    clientDir = join(dir, 'review')
    await mkdir(join(clientDir, 'fixture'), { recursive: true })
    for (const file of Object.keys(inputs)) {
      const content = file === 'public.mjs' ? inputs[file] : (draft.edits[file] ?? inputs[file])
      await writeFile(join(clientDir, 'fixture', file), content, { flag: 'wx' })
    }
    await writeFile(
      join(clientDir, 'task.json'),
      JSON.stringify({ ...task, prompt: reviewPrompt + task.prompt }),
    )
  }
  const launch = isolated('client', clientDir, client, model, String(context))
  const { result, logs, fault } = await runClient({ launch, run, budget, port, connection, signal })
  await writeFile(join(dir, 'client.log'), logs)
  run.changed = []
  for (const f of task.editable) {
    const src = result?.files?.[f]
    if (src === undefined && result && run.status === 'complete') run.status = 'missing file'
    if (src !== undefined && src !== inputs[f]) run.changed.push(f)
    await writeFile(join(gradeDir, f), src ?? inputs[f])
  }
  if (source) {
    await writeFile(join(dir, 'result.json'), JSON.stringify(run, null, 2))
    return run
  }
  await writeFile(join(gradeDir, 'public.mjs'), inputs['public.mjs'])
  await writeFile(join(gradeDir, 'hidden.mjs'), hidden)
  for (const suite of ['public', 'hidden']) {
    const expected = ((suite === 'public' ? inputs['public.mjs'] : hidden).match(/^test\(/gm) ?? [])
      .length
    if (run.status !== 'complete') {
      run[suite] = { total: expected, passed: 0, ok: false, observed: 0 }
      continue
    }
    const { log, ...score } = grade(gradeDir, suite, expected)
    await writeFile(join(dir, suite + '.tap'), log)
    run[suite] = score
    if (score.error) run.status = score.error === 'ETIMEDOUT' ? 'grader timeout' : 'grader error'
  }
  run.pass = run.status === 'complete' && run.public.ok && run.hidden.ok && run.changed.length > 0
  await writeFile(join(dir, 'result.json'), JSON.stringify(run, null, 2))
  signal?.throwIfAborted()
  if (fault) throw fault
  if (connection) return run
  console.log(
    taskId,
    client,
    run.status,
    run.wallMs + 'ms',
    run.calls.length + ' calls',
    run.changed.join(','),
    run.public.passed + '/' + run.public.total,
    run.hidden.passed + '/' + run.hidden.total,
  )
  return run
}

const validText = (s, bytes) =>
  typeof s === 'string' && s.isWellFormed() && s.trim().length > 0 && !s.includes('\0') &&
  Buffer.byteLength(s) <= bytes

// A pasted snippet has no manifest, study directory, grader or host-side log.
export async function runEdit(request, signal) {
  const { action, client, context, connection, source, instruction } = request
  const fields = ['action', 'model', 'client', 'context', 'connection', 'source', 'instruction']
  if (
    action !== 'edit' ||
    Object.keys(request).some((k) => !fields.includes(k)) ||
    typeof request.model !== 'string' ||
    !/^[a-z0-9][a-z0-9_-]{0,29}$/.test(request.model) ||
    request.model.startsWith('gauge-') ||
    ['constructor', 'prototype'].includes(request.model) ||
    !['opencode', 'aider'].includes(client) ||
    ![8192, 16384, 32768].includes(context) ||
    !validText(source, 4096) ||
    !validText(instruction, 600)
  )
    throw new StudyError('Invalid JavaScript edit request.')
  validateConnection(connection)
  signal?.throwIfAborted()
  verifyClients()
  const model = 'gauge-' + request.model
  const port = connection.port
  await checkModel(port, connection, model, signal)
  const launch = isolated('edit', null, client, model, String(context))
  const run = { client, model, calls: [] }
  const { result, fault } = await runClient({
    launch, run, budget: remainingBudget(), port, connection, signal, edit: { source, instruction },
  })
  if (fault) throw fault
  let { status, wallMs } = run
  if (status === 'truncated') status = 'budget'
  if (status === 'client error' || !Number.isSafeInteger(wallMs) || wallMs < 0)
    throw new StudyError('The isolated coding client failed.')
  let text = null
  if (status === 'complete') {
    const candidate = result.files['snippet.mjs']
    if (Object.keys(result.files).length !== 1 || !validText(candidate, 16384))
      status = 'out of scope'
    else if (candidate.includes(connection.key) || candidate.includes(connection.alias))
      throw new StudyError('Invalid client reply.')
    else if (candidate === source) status = 'unchanged'
    else text = candidate
  }
  return { status, text, calls: run.calls.length, wallMs }
}

async function runClient({ launch, run, budget, port, connection, signal, edit }) {
  const [bin, args] = launch
  const { model } = run
  const runtimeModel = connection?.alias ?? model
  signal?.throwIfAborted()
  const start = performance.now()
  const ctrl = new AbortController()
  const expired = Error('Trial deadline reached.')
  const proc = spawn(bin, args, { windowsHide: true, stdio: edit ? ['pipe', 'pipe', 'ignore'] : 'pipe' })
  let logs = '',
    result,
    left = budget.tokens,
    timeout = false,
    began,
    timer,
    fault,
    failed
  const cancel = () => {
    ctrl.abort(timeout ? expired : undefined)
    proc.stdin.end()
    proc.kill()
  }
  const checkTime = () => {
    const remaining = budget.ms - (performance.now() - start)
    if (remaining > 0) {
      timer = setTimeout(checkTime, Math.ceil(remaining))
      return
    }
    timeout = true
    cancel()
  }
  proc.stderr?.on('data', (b) => {
    if (logs.length < 500000) logs += b
  })
  proc.stdin.on('error', () => {})
  const send = (obj) => {
    if (proc.stdin.writable) proc.stdin.write(JSON.stringify(obj) + '\n')
  }
  // A client that dies with a request outstanding must not be turned into
  // a timeout by waiting for the abandoned response.
  const exit = once(proc, 'close')
    .catch(() => [null])
    .then(([status]) => {
      if ((status !== 0 || began !== undefined) && !failed && !timeout) {
        failed = 'client error'
        ctrl.abort()
      }
    })
  checkTime()
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) cancel()
  try {
    if (edit) send(edit)
    for await (const line of createInterface({ input: proc.stdout })) {
      if (!line.trim()) continue
      if (result) throw Error('Unexpected client output')
      const msg = JSON.parse(line)
      if (msg.result) {
        result = msg.result
        continue
      }
      if (run.calls.length >= budget.calls || left <= 0) {
        failed = 'budget'
        proc.stdin.end()
        break
      }
      const body = constrain(JSON.parse(msg.body), model, left, !run.calls.length)
      if (edit && body.tools) {
        body.tools = body.tools.filter((tool) =>
          run.client === 'opencode' && tool.type === 'function' &&
          ['read', 'edit', 'write'].includes(tool.function?.name))
        if (!body.tools.length) delete body.tools
        delete body.tool_choice
      }
      const id = msg.id
      began = performance.now()
      body.model = runtimeModel
      const response = await localRequest(port, connection, ctrl.signal, body)
      const type = body.stream ? 'text/event-stream' : 'application/json'
      if (response.headers['content-type']?.split(';')[0].trim().toLowerCase() !== type) {
        response.destroy()
        throw Error('Unexpected response type.')
      }
      send({ id, status: response.statusCode, type })
      const chunks = []
      const reply = connection ? privateReply(response, body.stream, connection, model) : response
      for await (const chunk of reply) {
        chunks.push(chunk)
        send({ id, chunk: Buffer.from(chunk).toString('base64') })
      }
      const stats = telemetry(Buffer.concat(chunks).toString('utf8'), body.stream)
      run.calls.push({ ...stats, ms: Math.round(performance.now() - began) })
      if (connection && run.calls.length === 1 && stats.cached > 0)
        throw new StudyError('The first prompt was not cold.')
      if (!Number.isSafeInteger(stats.output) || stats.output < 0 || stats.output > left)
        throw new StudyError('Missing or inconsistent token accounting.')
      if (
        connection &&
        (!Number.isSafeInteger(stats.input) ||
          stats.input <= 0 ||
          !Number.isSafeInteger(stats.cached) ||
          stats.cached < 0 ||
          stats.cached > stats.input ||
          !['stop', 'length', 'tool_calls'].includes(stats.finish))
      )
        throw new StudyError('Missing or inconsistent token accounting.')
      left -= stats.output
      began = undefined
      send({ id, end: true })
    }
  } catch (err) {
    if (connection && err.code === 'ABORT_ERR' && err.cause === expired) {
      run.interruptedMs = Math.round(performance.now() - began)
    } else {
      if (connection)
        fault = err instanceof StudyError ? err : new StudyError('Invalid client or runtime reply.')
      failed = connection ? 'client error' : err.message
    }
    proc.stdin.end()
  } finally {
    try {
      await exit
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    }
    signal?.throwIfAborted()
  }
  run.elapsedMs = Math.round(performance.now() - start)
  run.wallMs = timeout ? run.elapsedMs : result?.wallMs ?? run.elapsedMs
  if (timeout && !fault) run.status = 'timeout'
  else if (failed) run.status = failed
  else if (
    !result ||
    result.exit !== 0 ||
    result.signal ||
    !run.calls.length ||
    !result.files ||
    !Array.isArray(result.extras) ||
    !Number.isSafeInteger(result.wallMs)
  )
    run.status = 'client error'
  else if (run.calls.at(-1).finish === 'length') run.status = 'truncated'
  else run.status = result.touchedTests || result.extras.length ? 'out of scope' : 'complete'
  return { result, logs, fault }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      model: { type: 'string' },
      tasks: { type: 'string' },
      clients: { type: 'string', default: 'opencode,aider' },
      output: { type: 'string' },
      reverse: { type: 'boolean' },
    },
  })
  const out = resolve(values.output ?? join(root, '../runs/coding', randomUUID()))
  await mkdir(out, { recursive: true })
  const clients = values.clients.split(',')
  for (const [i, taskId] of values.tasks.split(',').entries()) {
    const order = (i % 2 === 1) !== !!values.reverse ? clients.toReversed() : clients
    for (const client of order) await runTrial({ taskId, model: values.model, client, out })
  }
}
