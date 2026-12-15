import assert from 'node:assert/strict'
import { constants } from 'node:fs'
import test from 'node:test'
import { toolInventory } from '../server/tools.mjs'

function filesystem(entries) {
  const reads = []
  const checks = []
  return {
    reads,
    checks,
    async inspect(file) {
      reads.push(file)
      if (!Object.hasOwn(entries, file)) throw Error('Missing ' + file)
      return { isFile: () => entries[file] !== 'directory' }
    },
    async check(file, mode) {
      checks.push([file, mode])
      if (entries[file] !== 'executable') throw Error('Permission denied ' + file)
    },
  }
}

test('Unix probes only absolute folders and requires executable regular files', async () => {
  const fs = filesystem({
    '/private/tools/aider': 'directory',
    '/private/tools/opencode': 'executable',
    '/private/tools/ollama': 'non-executable',
    '/opt/cli/vllm': 'executable',
    '/private/local/llama-cli': 'executable',
    '/opt/cli/llama-server': 'executable',
  })
  const rows = await toolInventory({
    platform: 'darwin',
    localAI: '/private/local',
    env: { PATH: '::.:bin:~/bin://remote/private:/private/tools:/opt/cli:/private/tools' },
    ...fs,
  })
  assert.deepEqual(
    rows.filter((r) => r.found).map((r) => [r.id, r.command, r.origin]),
    [
      ['anomalyco/opencode', 'opencode', 'PATH'],
      ['ggml-org/llama.cpp', 'llama-cli', 'LocalAI'],
      ['vllm-project/vllm', 'vllm', 'PATH'],
    ],
  )
  assert.equal(rows.length, 5)
  assert.equal(rows.find((r) => r.id === 'Aider-AI/aider').origin, null)
  assert.equal(rows.find((r) => r.id === 'ollama/ollama').found, false)
  assert.ok(fs.reads.every((path) => /^\/(private\/(local|tools)|opt\/cli)\//.test(path)))
  assert.equal(new Set(fs.reads).size, fs.reads.length)
  assert.equal(fs.checks.length, 4)
  assert.ok(fs.checks.every(([, mode]) => mode === constants.X_OK))
  assert.doesNotMatch(JSON.stringify(rows), /private|\/opt|Permission|Missing/)
})

test('Windows honors PATHEXT, accepts quoted drive roots and skips relative, UNC and device paths', async () => {
  const fs = filesystem({
    'C:\\Private Tools\\aider.cmd': 'file',
    'C:\\Private Tools\\opencode.ps1': 'file',
    'C:\\Private Tools\\vllm.exe': 'file',
    'D:\\LocalAI\\llama-bench.exe': 'file',
    'D:\\LocalAI\\ollama.bat': 'file',
  })
  const rows = await toolInventory({
    platform: 'win32',
    localAI: 'D:\\LocalAI',
    env: {
      Path: ';.;C:bin;\\tmp;\\\\remote\\bin;\\\\?\\C:\\bin;"C:\\Private Tools";c:\\private tools',
      PATHEXT: '.EXE;.CmD;.EXE;.PS1;.invalid\\file',
    },
    ...fs,
  })
  assert.deepEqual(
    rows.filter((r) => r.found).map((r) => [r.kind, r.command, r.origin]),
    [
      ['harnesses', 'aider', 'PATH'],
      ['runtimes', 'llama-bench', 'LocalAI'],
      ['runtimes', 'vllm', 'PATH'],
    ],
  )
  assert.ok(fs.reads.every((path) => /^(C:\\Private Tools|D:\\LocalAI)\\[\w-]+\.(cmd|exe)$/.test(path)))
  assert.equal(new Set(fs.reads).size, fs.reads.length)
  assert.equal(fs.checks.length, 0)
  assert.doesNotMatch(JSON.stringify(rows), /Private Tools|C:|D:/)
})

test('a stuck filesystem cannot hold the scan, trigger another pending lookup or change completed results', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stalled = Promise.withResolvers()
  const fs = filesystem({ '/bin/aider': 'executable' })
  let attempts = 0
  const options = {
    platform: 'linux',
    env: { PATH: '/bin' },
    localAI: '/stalled',
    directoryMs: 50,
    check: fs.check,
    inspect(file) {
      if (!file.startsWith('/stalled/')) return fs.inspect(file)
      attempts++
      return stalled.promise
    },
  }
  const pending = toolInventory(options)
  t.mock.timers.tick(50)
  const rows = await pending
  const before = structuredClone(rows)
  assert.equal(rows[0].origin, 'PATH')
  assert.deepEqual(await toolInventory(options), rows)
  assert.equal(attempts, 1)
  stalled.resolve({ isFile: () => true })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(rows, before)
  assert.equal(fs.checks.length, 2)
})

test('a long PATH has a finite budget and never expands arbitrary command names', async () => {
  const fs = filesystem({})
  const rows = await toolInventory({
    platform: 'linux',
    localAI: null,
    env: { PATH: Array.from({ length: 1000 }, (_, n) => '/folder/' + n).join(':') },
    ...fs,
  })
  assert.ok(rows.every((row) => !row.found && row.origin === null))
  assert.equal(fs.reads.length, 64 * 7)
  assert.ok(
    fs.reads.every((path) =>
      /^(\/folder\/\d+\/)(aider|opencode|llama-(server|bench|cli)|ollama|vllm)$/.test(path),
    ),
  )
})
