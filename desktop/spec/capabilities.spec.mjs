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
  const frame = capability.permissions.filter(name=>name.startsWith('core:'))
  // The drawn title bar moves, minimizes, maximizes and closes this window. Nothing else from Tauri's core is open.
  assert.deepEqual(frame.map(name=>name.replace('core:window:allow-','')).sort(),['close','internal-toggle-maximize','minimize','start-dragging','toggle-maximize'])
  const captions = [...read('dist/shell.js').matchAll(/caption\(['"]([a-z_]+)['"]/g)].map(m=>m[1].replaceAll('_','-'))
  assert.deepEqual(captions.sort(),['close','minimize','toggle-maximize'])
  assert.deepEqual(capability.permissions.filter(name=>!name.startsWith('core:')).sort(),calls.map(name=>'allow-'+name.replaceAll('_','-')).sort())
})
