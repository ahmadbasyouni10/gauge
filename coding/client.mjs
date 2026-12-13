import { createServer } from 'node:http'
import { cpSync, readFileSync, writeFileSync, mkdirSync, lstatSync, readdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'

const [client, model, context = '16384'] = process.argv.slice(2)
const task = JSON.parse(readFileSync('/task.json', 'utf8'))
mkdirSync('/tmp/user', { recursive: true })
cpSync('/fixture', '/job', { recursive: true })
const send = (data) => process.stdout.write(JSON.stringify(data) + '\n')
let serial = 0
const waiting = new Map()
const input = createInterface({ input: process.stdin })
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
input.on('close', () => process.exit(1))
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
  writeFileSync('/tmp/config.json', JSON.stringify(config))
  Object.assign(env, {
    OPENCODE_CONFIG: '/tmp/config.json',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
  })
  args = ['run', '--pure', '--title', 'Gauge', '--format', 'json', '--model', 'local/' + model, prompt]
} else if (client === 'aider') {
  Object.assign(env, { OPENAI_API_BASE: baseURL, OPENAI_API_KEY: 'local' })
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
    ...(task.suggestion ? [] : ['--read', 'public.mjs']),
    '--message',
    prompt,
    ...task.editable,
  ]
} else throw Error('Unknown client')
const start = performance.now()
const child = spawn(client, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
for (const stream of [child.stdout, child.stderr]) stream.pipe(process.stderr, { end: false })
const [exit, signal] = await once(child, 'close')
const files = {}
for (const name of task.editable) {
  try {
    const info = lstatSync(name)
    if (info.isFile() && info.size <= 65536) files[name] = readFileSync(name, 'utf8')
  } catch {}
}
let touchedTests = !task.suggestion
if (!task.suggestion)
  try {
    touchedTests =
      readFileSync('/fixture/public.mjs', 'utf8') !== readFileSync('/job/public.mjs', 'utf8')
  } catch {}
const extras = readdirSync('/job').filter(
  (n) => !task.editable.includes(n) && n !== 'public.mjs' && !n.startsWith('.aider'),
)
send({
  result: { exit, signal, files, wallMs: Math.round(performance.now() - start), touchedTests, extras },
})
proxy.close()
process.stdout.write('', () => process.exit(0))
