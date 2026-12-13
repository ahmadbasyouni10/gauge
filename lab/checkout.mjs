import { mkdir, writeFile, readFile, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { localClient } from './replay.mjs'

import { grade, initial, issue } from '../web/checkout.mjs'

export async function prepare(dir) {
  await mkdir(dir)
  for (const name of ['opencode', 'aider']) {
    const folder = join(dir, name)
    await mkdir(folder)
    await writeFile(join(folder, 'policy.json'), JSON.stringify(initial, null, 2) + '\n', {
      flag: 'wx',
    })
    await writeFile(join(folder, 'ISSUE.md'), issue + '\n', { flag: 'wx' })
  }
}

async function arm(port, send, model, review) {
  const calls = []
  const start = Date.now()
  const request = localClient(port, send, start + 120000)
  const run = async (role, extra, limit) => {
    const result = await request('/v1/chat/completions', {
      model,
      temperature: 0,
      seed: 42,
      stream: false,
      id_slot: 0,
      cache_prompt: false,
      max_tokens: limit,
      chat_template_kwargs: { enable_thinking: false },
      messages: [
        {
          role: 'system',
          content:
            role +
            '. Output only the complete corrected JSON object, without code fences or explanations.',
        },
        { role: 'user', content: issue + '\nCurrent file: ' + JSON.stringify(initial) + extra },
      ],
    })
    const output = result.choices?.[0]?.message?.content
    if (typeof output !== 'string') throw Error('Missing reply')
    calls.push({
      role,
      output,
      input: result.usage?.prompt_tokens ?? null,
      generated: result.usage?.completion_tokens ?? null,
    })
    return output
  }
  const mode = review ? 'reviewed' : 'solo'
  try {
    let text = await run('Implement the fix', '', review ? 96 : 192)
    if (review)
      text = await run('Review and correct the proposed fix', '\nDraft from implementer: ' + text, 96)
    return { mode, calls, wallMs: Date.now() - start, ...grade(text) }
  } catch (e) {
    return {
      mode,
      calls,
      wallMs: Date.now() - start,
      pass: false,
      error: e.name === 'TimeoutError' ? 'Timed out' : e.message,
    }
  }
}

export async function evaluate(port, send = fetch) {
  const info = await localClient(port, send)('/v1/models')
  const model = info.data?.[0]?.id
  if (!model || info.data.length !== 1) throw Error('Choose one local model')
  const results = []
  for (const review of [false, true, true, false]) {
    results.push(await arm(port, send, model, review))
  }
  return { schema: 'gauge.checkout.v1', model, maxOutputTokens: 192, deadlineMs: 120000, results }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { prepare: { type: 'boolean' }, grade: { type: 'string' }, port: { type: 'string' } },
  })
  const id = new Date().toISOString().replaceAll(':', '-')
  const parent = join(import.meta.dirname, '..', 'runs', 'checkout')
  if (values.grade) {
    const path = join(values.grade, 'policy.json')
    const file = await lstat(path)
    if (!file.isFile() || file.size > 8192) throw Error('Expected a small policy.json file')
    console.log(grade(await readFile(path, 'utf8')))
  } else if (values.prepare) {
    await mkdir(parent, { recursive: true })
    const dir = join(parent, id)
    await prepare(dir)
    console.log(dir)
  } else if (values.port) {
    const report = await evaluate(Number(values.port))
    await mkdir(parent, { recursive: true })
    const file = join(parent, id + '.json')
    await writeFile(file, JSON.stringify(report, null, 2), { flag: 'wx' })
    console.table(
      report.results.map(({ mode, passed, total, wallMs, error }) => ({
        mode,
        passed,
        total,
        wallMs,
        error,
      })),
    )
    console.log(file)
  } else console.log('Choose --prepare, --grade <folder> or --port <local server port>.')
}
