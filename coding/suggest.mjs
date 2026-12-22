import { mkdir, writeFile, readFile, lstat } from 'node:fs/promises'
import { basename, resolve, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'

const home = resolve(import.meta.dirname, '..')
const profiles = {
  '9b': { model: 'local-qwen', port: 8080, context: 16384 },
  '35b': { model: 'local-qwen4', port: 8081, context: 16384 },
}
export async function readInputs(paths) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 6)
    throw Error('Select 1 to 6 small source files.')
  const files = new Map()
  let bytes = 0
  for (const file of paths) {
    const name = basename(file)
    if (
      !/^[a-z0-9][a-z0-9_.-]*\.(?:[cm]?js|jsx|tsx?|py|java|rs|c|cu|cpp|cc|h|hpp|go|css|html|md)$/i.test(
        name,
      ) ||
      /^(public|hidden)\.mjs$/i.test(name)
    )
      throw Error('Choose ordinary source files with simple filenames.')
    if ([...files.keys()].some((n) => n.toLowerCase() === name.toLowerCase()))
      throw Error('Use distinct filenames.')
    const info = await lstat(file)
    bytes += info.size
    if (!info.isFile() || bytes > 24000) throw Error('Select regular files up to 24 KB total.')
    const data = new TextDecoder('utf8', { fatal: true }).decode(await readFile(file))
    if (data.includes('\0')) throw Error('Expected a UTF-8 text file.')
    files.set(name, data)
  }
  return files
}
if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      interactive: { type: 'boolean' },
      model: { type: 'string', default: '35b' },
      client: { type: 'string', default: 'opencode' },
      file: { type: 'string', multiple: true },
      issue: { type: 'string' },
    },
  })
  if (values.interactive) {
    const ui = createInterface({ input: process.stdin, output: process.stdout })
    try {
      console.log(
        'Start 35B with qwen4/Qwen4.ps1 -Action Coding, or start 9B from Gauge. Keep the server open.',
      )
      console.log(
        'Only the chosen file and your issue enter the disposable workspace. A local copy and logs stay under runs/suggestions.',
      )
      const model = (await ui.question('Model [35b or 9b, default 35b] ')).trim()
      const client = (await ui.question('Client [opencode or aider, default opencode] ')).trim()
      const file = (await ui.question('Path to one source file ')).trim().replace(/^"|"$/g, '')
      const issue = (await ui.question('Change to propose ')).trim()
      Object.assign(values, {
        model: model || '35b',
        client: client || 'opencode',
        file: [file],
        issue,
      })
    } finally {
      ui.close()
    }
  }
  if (
    !Object.hasOwn(profiles, values.model) ||
    !['opencode', 'aider'].includes(values.client) ||
    !values.issue?.trim() ||
    values.issue.length > 3000
  )
    throw Error('Use --client opencode|aider --model 9b|35b --file path --issue "Describe the change"')
  const files = await readInputs(values.file)
  const profile = profiles[values.model]
  if (!process.env.GAUGE_TOOLS)
    process.env.GAUGE_TOOLS = (
      await readFile(join(home, 'runs/linux-tools.txt'), 'utf8').catch(() => '')
    ).trim()
  if (!process.env.GAUGE_TOOLS) throw Error('Install clients first. See coding/INSTALL.md.')
  const { runTrial } = await import('./runner.mjs')
  const out = join(home, 'runs', 'suggestions', randomUUID())
  const source = join(out, 'input')
  await mkdir(join(source, 'fixture'), { recursive: true })
  for (const [name, text] of files) await writeFile(join(source, 'fixture', name), text, { flag: 'wx' })
  await writeFile(
    join(source, 'task.json'),
    JSON.stringify({
      id: 'suggestion',
      editable: [...files.keys()],
      prompt: values.issue,
      suggestion: true,
    }),
  )
  console.log('Local workspace', out)
  const result = await runTrial({
    taskId: 'suggestion',
    out,
    client: values.client,
    ...profile,
    source,
  }).catch((err) => {
    if (err.cause?.code === 'ECONNREFUSED')
      throw Error('Start the selected local model on port ' + profile.port + ' first.')
    throw err
  })
  if (result.status !== 'complete' || !result.changed.length) {
    console.error('No complete edit. Status: ' + result.status + '. Check client.log.')
    process.exitCode = 1
  } else {
    console.log('Review the proposed files in ' + join(out, 'suggestion-' + values.client, 'proposal'))
    console.log('Original files untouched. No tests executed.')
  }
}
