import { access, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { posix, win32, resolve } from 'node:path'

const known = [
  ['Aider-AI/aider', 'harnesses', 'Aider', ['aider']],
  ['anomalyco/opencode', 'harnesses', 'OpenCode', ['opencode']],
  ['ggml-org/llama.cpp', 'runtimes', 'llama.cpp', ['llama-server', 'llama-cli', 'llama-bench']],
  ['ollama/ollama', 'runtimes', 'Ollama', ['ollama']],
  ['vllm-project/vllm', 'runtimes', 'vLLM', ['vllm']],
]

function extensions(env) {
  const values = (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').toLowerCase().split(';')
  return [...new Set(values.map((x) => x.trim()).filter((x) => /^\.(exe|cmd|bat|com)$/.test(x)))]
}

function directories(env, localAI, path) {
  const folders = new Map()
  const search = env.PATH ?? (path === win32 ? env.Path : '') ?? ''
  for (const name of [localAI, ...search.split(path.delimiter, 128)]) {
    if (!name || name.length > 4096 || name.includes('\0')) continue
    const folder = path === win32 ? name.trim().replace(/^"(.*)"$/, '$1') : name
    // Require a drive on Windows and skip UNC and device namespaces.
    if (path === win32 ? !/^[a-z]:[\\/]/i.test(folder) : !/^\/(?!\/)/.test(folder)) continue
    const key = path === win32 ? folder.toLowerCase() : folder
    if (!folders.has(key)) folders.set(key, { folder, origin: name === localAI ? 'LocalAI' : 'PATH' })
    if (folders.size === 64) break
  }
  return folders.values()
}

// stat cannot be cancelled. Avoid stacking more requests behind a stalled mount.
const pending = new Set()
let active

export async function toolInventory(options) {
  if (options) return scan(options)
  active ??= scan({}).finally(() => {
    active = null
  })
  return structuredClone(await active)
}

async function scan({
  platform = process.platform,
  env = process.env,
  localAI = resolve(import.meta.dirname, '../../LocalAI'),
  inspect = stat,
  check = access,
  directoryMs = 100,
}) {
  const path = platform === 'win32' ? win32 : posix
  const suffixes = path === win32 ? extensions(env) : ['']
  const rows = []
  const candidates = []
  for (const [id, kind, title, commands] of known) {
    const row = { id, kind, title, command: commands[0], found: false, origin: null }
    rows.push(row)
    for (const command of commands)
      for (const suffix of suffixes) candidates.push({ row, command, name: command + suffix })
  }
  const deadline = performance.now() + 1000

  for (const { folder, origin } of directories(env, localAI, path)) {
    const remaining = deadline - performance.now()
    if (remaining <= 0 || pending.size >= 2 || rows.every((r) => r.found)) break
    if (pending.has(folder)) continue
    let expired = false
    async function probe() {
      for (const { row, command, name } of candidates) {
        if (expired) return
        if (row.found) continue
        const file = path.join(folder, name)
        try {
          if (!(await inspect(file)).isFile() || expired) continue
          if (path === posix) await check(file, constants.X_OK)
          if (!expired) Object.assign(row, { command, origin, found: true })
        } catch {
          // Missing files and inaccessible locations are ordinary negative results.
        }
      }
    }
    pending.add(folder)
    let timer
    const limit = new Promise((done) => {
      timer = setTimeout(
        () => {
          expired = true
          done()
        },
        Math.min(remaining, directoryMs),
      )
    })
    await Promise.race([probe().finally(() => pending.delete(folder)), limit])
    clearTimeout(timer)
  }
  return rows
}
