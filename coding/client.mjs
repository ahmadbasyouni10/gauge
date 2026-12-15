import { createServer } from 'node:http'
import { chmodSync, cpSync, readFileSync, writeFileSync, mkdirSync, lstatSync, readdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'

const [client, model, context = '16384', mode] = process.argv.slice(2)
const edit = mode === 'edit'
const input = createInterface({ input: process.stdin })
input.on('close', () => process.exit(1))
mkdirSync('/tmp/user', { recursive: true })
let task
if (edit) {
  // The first frame is the entire workspace. No host paths or private server credentials.
  const [line] = await once(input, 'line')
  const { source, instruction } = JSON.parse(line)
  task = { editable: ['snippet.mjs'], suggestion: true, prompt: instruction }
  writeFileSync('/job/snippet.mjs', source, { flag: 'wx', mode: 0o600 })
  chmodSync('/job', 0o555)
} else {
  task = JSON.parse(readFileSync('/task.json', 'utf8'))
  cpSync('/fixture', '/job', { recursive: true })
}
const send = (data) => process.stdout.write(JSON.stringify(data) + '\n')
let serial = 0
const waiting = new Map()
input.on('line', (line) => {
  const { id, chunk, end, status, type } = JSON.parse(line)
  const response = waiting.get(id)
  if (!response) return
  if (status) response.writeHead(status, { 'Content-Type': type })
  if (chunk) response.write(Buffer.from(chunk, 'base64'))
  if (end) {
    response.end()
    waiting.delete(id)
  }
})
const proxy = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model' }] }))
    return
  }
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404)
    res.end('Unsupported request')
    return
  }
  let body = ''
  req.setEncoding('utf8')
  for await (const part of req) {
    body += part
    if (body.length > 2e6) {
      res.writeHead(413)
      res.end()
      return
    }
  }
  const id = ++serial
  waiting.set(id, res)
  send({ id, body })
})
proxy.listen(0, '127.0.0.1')
await once(proxy, 'listening')
const baseURL = 'http://127.0.0.1:' + proxy.address().port + '/v1'
const prompt =
  (task.suggestion ? 'Suggest a repair. ' : '') +
  task.prompt +
  ' Edit only ' +
  task.editable.join(' and ') +
  '. Make the edits in place. Do not run commands or change tests. Use no external dependencies. Stop after writing the solution.'
const env = {
  ...process.env,
  NO_COLOR: '1',
  DO_NOT_TRACK: '1',
  CI: '1',
  TIKTOKEN_CACHE_DIR: '/tokens',
  LITELLM_LOCAL_MODEL_COST_MAP: 'True',
  PYTHONDONTWRITEBYTECODE: '1',
  PYTHONUTF8: '1',
}
let args
if (client === 'opencode') {
  const config = {
    provider: {
      local: {
        npm: '@ai-sdk/openai-compatible',
        name: 'Gauge',
        options: { baseURL, apiKey: 'local' },
        models: { [model]: { name: model, limit: { context: Number(context), output: 2048 } } },
      },
    },
    model: 'local/' + model,
    small_model: 'local/' + model,
    autoupdate: false,
    share: 'disabled',
    permission: {
      '*': 'deny',
      read: 'allow',
      glob: 'allow',
      grep: 'allow',
      edit: 'allow',
      external_directory: 'deny',
    },
    agent: { build: { steps: 8 } },
  }
  if (edit) {
    // OpenCode uses paths relative to its worktree, "/" in a directory without git.
    const snippet = { '*': 'deny', 'job/snippet.mjs': 'allow' }
    config.permission = { '*': 'deny', read: snippet, edit: snippet, external_directory: 'deny' }
    config.lsp = false
    config.formatter = false
  }
  writeFileSync('/tmp/config.json', JSON.stringify(config))
  Object.assign(env, {
    OPENCODE_CONFIG: '/tmp/config.json',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
  })
  args = ['run', '--pure', '--title', 'Gauge', '--format', 'json', '--model', 'local/' + model]
  if (!edit) args.push(prompt)
} else if (client === 'aider') {
  Object.assign(env, { OPENAI_API_BASE: baseURL, OPENAI_API_KEY: 'local' })
  if (edit) writeFileSync('/tmp/prompt', prompt, { flag: 'wx', mode: 0o600 })
  args = [
    '--model',
    'openai/' + model,
    '--edit-format',
    'whole',
    '--no-check-update',
    '--no-git',
    '--no-auto-lint',
    '--no-auto-test',
    '--no-suggest-shell-commands',
    '--no-stream',
    '--no-analytics',
    '--no-pretty',
    '--no-show-model-warnings',
    '--no-show-release-notes',
    '--no-fancy-input',
    '--map-tokens',
    '0',
    ...(task.suggestion ? ['--no-detect-urls'] : ['--read', 'public.mjs']),
    ...(edit
      ? ['--input-history-file', '/dev/null', '--chat-history-file', '/dev/null', '--message-file', '/tmp/prompt']
      : ['--message', prompt]),
    ...task.editable,
  ]
} else throw Error('Unknown client')
const start = performance.now()
const child = spawn(client, args, {
  env, stdio: edit ? ['pipe', 'ignore', 'ignore'] : ['ignore', 'pipe', 'pipe'],
})
if (edit) {
  child.stdin.on('error', () => {})
  if (client === 'opencode') child.stdin.end(prompt)
  // Aider treats EOF as accepting a default. Decline confirmations and leave
  // the pipe open so even an excess of questions cannot enable another file.
  else child.stdin.write('n\n'.repeat(4096))
} else {
  for (const stream of [child.stdout, child.stderr]) stream.pipe(process.stderr, { end: false })
}
const [exit, signal] = await once(child, 'close')
const files = {}
for (const name of task.editable) {
  try {
    const info = lstatSync(name)
    if (!info.isFile() || info.size > (edit ? 16384 : 65536)) continue
    files[name] = edit
      ? new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(readFileSync(name))
      : readFileSync(name, 'utf8')
  } catch {}
}
let touchedTests = !task.suggestion
if (!task.suggestion)
  try {
    touchedTests =
      readFileSync('/fixture/public.mjs', 'utf8') !== readFileSync('/job/public.mjs', 'utf8')
  } catch {}
const extras = readdirSync('/job').filter(
  (n) => !task.editable.includes(n) && (edit || (n !== 'public.mjs' && !n.startsWith('.aider'))),
)
send({
  result: {
    exit, signal, files, wallMs: Math.round(performance.now() - start), touchedTests,
    extras: edit && extras.length ? ['unexpected'] : extras,
  },
})
proxy.close()
process.stdout.write('', () => process.exit(0))
