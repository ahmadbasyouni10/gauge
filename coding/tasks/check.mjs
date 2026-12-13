import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

const tasks = import.meta.dirname
const expected = {
  csv: { public: [1, 3], hidden: [2, 6] },
  intervals: { public: [1, 3], hidden: [1, 5] },
  lru: { public: [2, 3], hidden: [3, 6] },
  pages: { public: [1, 3], hidden: [2, 7] },
  pool: { public: [1, 3], hidden: [3, 6] },
  transfer: { public: [1, 3], hidden: [2, 8] },
}
const folders = readdirSync(tasks, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
  .map((d) => d.name)
assert.deepEqual(folders.sort(), Object.keys(expected).sort())

for (const id of folders) {
  const task = join(tasks, id)
  const info = JSON.parse(readFileSync(join(task, 'task.json'), 'utf8'))
  assert.equal(info.id, id)
  assert.deepEqual(readdirSync(join(task, 'reference')).sort(), info.editable.toSorted())
  assert.deepEqual(readdirSync(join(task, 'fixture')).sort(), [...info.editable, 'public.mjs'].sort())
  const dir = mkdtempSync(join(tasks, '.check-'))
  try {
    copyFileSync(join(task, 'fixture', 'public.mjs'), join(dir, 'public.mjs'))
    copyFileSync(join(task, 'hidden.mjs'), join(dir, 'hidden.mjs'))
    for (const source of ['fixture', 'reference']) {
      for (const file of info.editable) {
        copyFileSync(join(task, source, file), join(dir, file))
      }
      for (const [suite, [baseline, count]] of Object.entries(expected[id])) {
        const file = suite + '.mjs'
        const run = spawnSync(
          process.execPath,
          [
            '--permission',
            '--allow-fs-read=.',
            '--test',
            '--test-isolation=none',
            '--test-reporter=tap',
            file,
          ],
          {
            cwd: dir,
            timeout: 5000,
            encoding: 'utf8',
            windowsHide: true,
          },
        )
        const passed = Number(run.stdout.match(/^# pass (\d+)/m)?.[1])
        const total = Number(run.stdout.match(/^# tests (\d+)/m)?.[1])
        const detail = [id, source, file, run.error, run.stdout, run.stderr].join('\n')
        assert.equal(total, count, detail)
        assert.equal(run.status, source === 'reference' ? 0 : 1, detail)
        assert.equal(passed, source === 'reference' ? count : baseline, detail)
        console.log(id, source, file, passed + '/' + total)
      }
    }
  } finally {
    for (const file of readdirSync(dir)) unlinkSync(join(dir, file))
    rmdirSync(dir)
  }
}
