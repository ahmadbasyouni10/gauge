import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')

test('the desktop and installed CLI share one numeric release version', () => {
  const { version } = JSON.parse(read('desktop/src-tauri/tauri.conf.json'))
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const components = version.split('.').map(Number)
  assert.equal(components.join('.'), version, 'Use decimal components without leading zeros')
  assert(components.every(n => n <= 65535), 'Windows version component exceeds 65535')
  assert.equal(JSON.parse(read('desktop/package.json')).version, version)

  for (const [file, ...names] of [
    ['desktop/src-tauri/Cargo.toml', 'gauge-desktop'],
    ['desktop/src-tauri/Cargo.lock', 'gauge-desktop', 'gauge-local'],
    ['native/Cargo.toml', 'gauge-local'],
    ['native/Cargo.lock', 'gauge-local'],
  ]) {
    const packages = read(file).split(/^(?:\[package\]|\[\[package\]\])$/m).slice(1)
    for (const name of names) {
      const versions = packages.filter(section => section.match(/^name = "([^"]+)"$/m)?.[1] === name)
        .map(section => section.match(/^version = "([^"]+)"$/m)?.[1])
      assert.deepEqual(versions, [version], file + ' must lock ' + name + ' to ' + version)
    }
  }
})
