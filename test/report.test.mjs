import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import regression from '../web/transfer-sample.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

test('embed a saved study as inert JSON, reject malformed inputs and preserve previous output', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gauge-study-'))
  try {
    const output = join(dir, 'result.html')
    const input = join(dir, 'coding.json')
    const report = structuredClone(regression)
    report.tasks[0].prompt = '</script><p>untrusted text</p>'
    const render = () =>
      promisify(execFile)(
        process.execPath,
        ['server/report.mjs', 'Baseline.json', output, '--study', input],
        { cwd: join(import.meta.dirname, '..') },
      )
    await writeFile(input, '\uFEFF' + JSON.stringify(report))
    await render()
    const html = await readFile(output, 'utf8')
    assert.match(html, /<body data-initial="coding">/)
    assert.ok(!html.includes(report.tasks[0].prompt))
    const match = html.match(/<script id="study" type="application\/json">(.+?)<\/script>/s)
    assert.deepEqual(JSON.parse(match[1]), report)
    await writeFile(input, '{}')
    await assert.rejects(render, /Choose a Gauge coding report/)
    assert.equal(await readFile(output, 'utf8'), html)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the offline guide carries both run snapshots and the full local module graph', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gauge-report-'))
  try {
    const output = join(dir, 'report.html')
    await promisify(execFile)(
      process.execPath,
      ['server/report.mjs', 'Baseline.json', output, '--guide', 'Baseline.json'],
      { cwd: join(import.meta.dirname, '..') },
    )
    const html = await readFile(output, 'utf8')
    assert.match(html, /<body data-initial="guide">/)
    const licenses = html.match(/<summary>Software licenses<\/summary>(.*?)<\/details>/s)
    assert.ok(licenses, 'offline reports must carry the licenses for bundled assets')
    const decoded = licenses[1].replaceAll('&lt;', '<').replaceAll('&amp;', '&')
    for (const file of ['LICENSE', 'web/Inter-LICENSE.txt', 'web/Lucide-LICENSE.txt']) {
      const text = await readFile(join(import.meta.dirname, '..', file), 'utf8')
      assert.ok(decoded.includes(text), `missing notice for ${file}`)
    }
    const data = html.match(/<script id="snapshot" type="application\/json">(.+?)<\/script>/s)
    assert.equal(JSON.parse(data[1]).length, 2)
    const app = html.match(/<script type="module">(.+?)<\/script>/s)
    const visited = new Set()
    function inspect(source) {
      assert.doesNotMatch(source, /^import\s+(?:\{[^}]*\}|[\w$]+)\s+from\s+['"]\.\//m)
      for (const [, bytes] of source.matchAll(
        /from ['"]data:text\/javascript;base64,([a-zA-Z0-9+/=]+)['"]/g,
      )) {
        if (visited.has(bytes)) continue
        visited.add(bytes)
        inspect(Buffer.from(bytes, 'base64').toString('utf8'))
      }
    }
    inspect(app[1])
    assert.ok(visited.size > 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
