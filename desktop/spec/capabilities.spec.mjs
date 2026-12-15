import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = name => readFileSync(new URL('../'+name,import.meta.url),'utf8')

test('the installed main window can invoke exactly the commands called by the compiled UI',()=>{
  // A mocked IPC transport alone cannot detect a missing native permission.
  const calls = [...read('dist/bridge.js').matchAll(/\bcall\(['"]([a-z_]+)['"]/g)].map(m=>m[1]).sort()
  const build = read('src-tauri/build.rs').split('let manifest')[0]
  const commands = [...build.matchAll(/"([a-z_]+)"/g)].map(m=>m[1]).sort()
  const registrations = /generate_handler!\[([^\]]+)\]/.exec(read('src-tauri/src/main.rs'))[1]
  const names = registrations.split(',').map(s=>s.trim().split('::').at(-1)).filter(Boolean).sort()
  const capability = JSON.parse(read('src-tauri/capabilities/app.json'))
  assert.ok(calls.includes('preview_rig'))
  assert.deepEqual(commands,calls)
  assert.deepEqual(names,calls)
  assert.deepEqual(capability.windows,['main'])
  assert.equal(capability.remote,undefined)
  assert.deepEqual(capability.permissions.sort(),calls.map(name=>'allow-'+name.replaceAll('_','-')).sort())
})
