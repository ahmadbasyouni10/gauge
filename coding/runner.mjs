import { spawn, spawnSync } from 'node:child_process'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { once } from 'node:events'

const root = import.meta.dirname
const windows = process.platform === 'win32'
const hash = (data) => createHash('sha256').update(data).digest('hex')
const read = (file) => readFile(file, 'utf8')
const safeId = /^[a-z0-9][a-z0-9_-]{0,35}$/
export const policy = { tokens: 2048, calls: 8, seconds: 180, temperature: 0, seed: 42 }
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
function isolated(mode, path, ...args) {
  if (!tools?.startsWith('/')) throw Error('Set GAUGE_TOOLS to the absolute Linux tooling directory')
  const launch = ['bash', linux(join(root, 'isolate.sh')), tools, mode, linux(path), ...args]
  return windows
    ? ['wsl.exe', ['-d', process.env.GAUGE_DISTRO || 'Ubuntu', '--exec', ...launch]]
    : ['bash', launch.slice(1)]
}
export function constrain(input, model, remaining, first) {
  if (!Array.isArray(input.messages) || input.model !== model) throw Error('Unexpected request routing')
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
    error: run.error?.code,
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
}) {
  if (!safeId.test(taskId) || !safeId.test(model) || !['opencode', 'aider'].includes(client))
    throw Error('Invalid identifiers')
  signal?.throwIfAborted()
  if (source ? ![8080, 8081].includes(port) : port !== 18444) throw Error('Invalid local service')
  const endpoint = 'http://127.0.0.1:' + port
  const taskDir = source || join(root, 'tasks', taskId)
  const task = JSON.parse(await read(join(taskDir, 'task.json')))
  if (
    task.id !== taskId ||
    Boolean(source) !== Boolean(task.suggestion) ||
    !task.editable.every((f) => /^[a-z0-9][a-z0-9_.-]*\.[a-z0-9]+$/i.test(f))
  )
    throw Error('Invalid manifest')
  const meta = await (
    await fetch(endpoint + '/v1/models', { redirect: 'error', signal: AbortSignal.timeout(5000) })
  ).json()
  if (meta.data.length !== 1 || meta.data[0]?.id !== model) throw Error('Wrong active model')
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
  const [bin, args] = isolated('client', clientDir, client, model, String(context))
  const start = performance.now()
  const ctrl = new AbortController()
  const proc = spawn(bin, args, { windowsHide: true, stdio: 'pipe' })
  let logs = '',
    result,
    left = budget.tokens,
    timeout = false,
    failed
  const cancel = () => {
    ctrl.abort()
    proc.stdin.end()
    proc.kill()
  }
  const timer = setTimeout(() => {
    timeout = true
    cancel()
  }, budget.ms)
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) cancel()
  proc.stderr.on('data', (b) => {
    if (logs.length < 500000) logs += b
  })
  proc.stdin.on('error', () => {})
  const send = (obj) => {
    if (proc.stdin.writable) proc.stdin.write(JSON.stringify(obj) + '\n')
  }
  const exit = once(proc, 'close')
  try {
    for await (const line of createInterface({ input: proc.stdout })) {
      if (!line.trim()) continue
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
      const id = msg.id
      const began = performance.now()
      const response = await fetch(endpoint + '/v1/chat/completions', {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        logs += '\n' + (await response.text()).slice(0, 500)
        throw Error('HTTP ' + response.status)
      }
      send({ id, status: response.status, type: response.headers.get('content-type') })
      const chunks = []
      for await (const chunk of response.body) {
        chunks.push(chunk)
        send({ id, chunk: Buffer.from(chunk).toString('base64') })
      }
      const stats = telemetry(Buffer.concat(chunks).toString('utf8'), body.stream)
      run.calls.push({ ...stats, ms: Math.round(performance.now() - began) })
      if (!Number.isSafeInteger(stats.output) || stats.output < 0 || stats.output > left)
        throw Error('Missing token accounting')
      left -= stats.output
      send({ id, end: true })
    }
  } catch (err) {
    failed = err.message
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
  run.wallMs = result?.wallMs ?? run.elapsedMs
  run.status = timeout
    ? 'timeout'
    : failed ||
      (!result || result.exit !== 0 || !run.calls.length
        ? 'client error'
        : result.touchedTests || result.extras.length
          ? 'out of scope'
          : 'complete')
  await writeFile(join(dir, 'client.log'), logs)
  run.changed = []
  for (const f of task.editable) {
    const src = result?.files?.[f]
    if (src === undefined && result) run.status = 'missing file'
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
