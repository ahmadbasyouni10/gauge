import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  readSync, readdirSync, realpathSync, writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { crc32, inflateSync } from 'node:zlib'
import { profiles, supplemental } from './captures.mjs'
import { screens } from './states.mjs'

const labels = {
  first: 'First run', loading: 'Loading', empty: 'Empty', partial: 'Partial',
  offline: 'Offline', stale: 'Stale', error: 'Error', cancelled: 'Cancelled', finished: 'Finished',
}
const exact = (obj, keys) => Object.keys(obj).sort().join('|') === keys.sort().join('|')
const prose = text => typeof text === 'string' && text.trim() && !/[\\/:<>\x00-\x1f]/.test(text)

// Keep shared references separate from direct observations even if the
// filename occurs only once. The number of states is not a screenshot count.
export function inventory(source = screens, more = supplemental) {
  const files = new Set()
  const direct = new Set()
  const ids = new Set()
  const entries = source.map(screen => {
    assert(exact(screen, ['name','job','source','freshness','states']))
    const { name, job, source, freshness, states } = screen
    assert([name, job, source, freshness].every(prose), 'Invalid screen text')
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    assert(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id) && !ids.has(id) && id !== 'extra', 'Invalid screen ID')
    ids.add(id)
    assert(exact(states, Object.keys(labels)), 'Incomplete state map for ' + name)
    for (const state of Object.values(states)) {
      if (exact(state, ['na'])) {
        assert(prose(state.na), 'An unreachable state needs a reason')
        continue
      }
      const kind = Object.hasOwn(state, 'shot') ? 'shot' : 'shared'
      assert(exact(state, [kind, 'note']) && prose(state.note), 'Invalid evidence for ' + name)
      const file = state[kind]
      if (kind === 'shot') {
        assert(!direct.has(file), 'A direct capture cannot prove two states')
        direct.add(file)
      }
      files.add(file)
    }
    return { id, ...screen }
  })
  assert(ids.size && Object.keys(more).every(id => ids.has(id)), 'Unmatched supplemental screen')
  const extras = []
  function add(id, file, title) {
    assert(!files.has(file) && prose(title) && ids.has(id), 'Invalid supplemental capture')
    extras.push({ id, file, title })
    files.add(file)
  }
  for (const { id } of entries) {
    for (const [file, title] of Object.entries(more[id] ?? {})) add(id, file, title)
    if (id === 'developer-controls') {
      for (const [file, title] of profiles) if (!files.has(file)) add(id, file, title)
    }
  }
  assert(files.size <= 600, 'Too many images')
  assert([...profiles.keys()].every(file => files.has(file)), 'Missing profile mapping')
  const names = new Set()
  for (const file of files) {
    assert(typeof file === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(file) &&
      !/^(?:con|aux|prn|nul|com\d|lpt\d)$/i.test(file), 'Invalid capture name')
    assert(!names.has(file.toLowerCase()), 'Ambiguous capture name')
    names.add(file.toLowerCase())
  }
  return { entries, labels, files, extras }
}

// Edge's screenshot encoder writes only plain 8-bit RGB(A) images. Reject
// metadata, truncated streams, unreasonable dimensions and trailing bytes.
export function inspectPng(bytes) {
  assert(bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
  let width, height, stride
  const parts = []
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const n = bytes.readUInt32BE(offset)
    const end = offset + 8 + n
    assert(end + 4 <= bytes.length)
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    const data = bytes.subarray(offset + 8, end)
    assert(crc32(bytes.subarray(offset + 4, end)) === bytes.readUInt32BE(end))
    if (offset === 8) {
      assert(type === 'IHDR' && n === 13)
      width = data.readUInt32BE()
      height = data.readUInt32BE(4)
      assert(width && height && width <= 8192 && height <= 8192 && width * height <= 8_000_000)
      assert(data[8] === 8 && [2,6].includes(data[9]) && data.readUIntBE(10, 3) === 0)
      stride = 1 + width * (data[9] === 2 ? 3 : 4)
    } else if (type === 'IDAT') {
      parts.push(data)
    } else {
      assert(type === 'IEND' && !n && end + 4 === bytes.length && parts.length)
      const compressed = Buffer.concat(parts)
      const { buffer: raw, engine } = inflateSync(compressed, { info: true, maxOutputLength: stride * height })
      assert(engine.bytesWritten === compressed.length && raw.length === stride * height)
      for (let i = 0; i < raw.length; i += stride) assert(raw[i] <= 4)
      return { width, height }
    }
    offset = end + 4
  }
  throw Error('Incomplete PNG')
}

function directory(path) {
  const parents = []
  for (let dir = path; dirname(dir) !== dir; dir = dirname(dir)) parents.push(dir)
  for (const parent of parents.reverse()) {
    const stat = lstatSync(parent)
    assert(stat.isDirectory() && !stat.isSymbolicLink(), 'Expected a directory without links')
  }
  return realpathSync.native(path)
}

function readCapture(root, file) {
  const path = join(root, file + '.png')
  try {
    const before = lstatSync(path, { bigint: true })
    assert(before.isFile() && before.nlink === 1n && before.size > 0n && before.size <= 4_194_304n)
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const check = () => {
        const stat = fstatSync(fd, { bigint: true })
        assert(stat.isFile() && stat.nlink === 1n && stat.dev === before.dev && stat.ino === before.ino &&
          stat.size === before.size && stat.mtimeNs === before.mtimeNs)
      }
      check()
      const bytes = Buffer.alloc(Number(before.size))
      let pos = 0
      while (pos < bytes.length) {
        const n = readSync(fd, bytes, pos, bytes.length - pos)
        assert(n > 0)
        pos += n
      }
      check()
      return {
        bytes,
        info: { ...inspectPng(bytes), modified: before.mtime.toISOString(), profile: profiles.has(file) },
      }
    } finally {
      closeSync(fd)
    }
  } catch {
    throw Error('Missing or invalid ' + (profiles.has(file) ? 'profile' : 'fixture') + ' PNG: ' + file + '.png')
  }
}

const asset = file => readFileSync(join(import.meta.dirname, file))
const text = file => asset(file).toString('utf8').replaceAll('\r\n', '\n')
const hash = data => createHash('sha256').update(data).digest('base64')

function page(model) {
  const data = JSON.stringify(model).replaceAll('<', '\\u003c')
  const script = text('gallery.js') + '\ngallery(' + data + ')\n'
  const font = asset('../../web/inter.woff2').toString('base64')
  const style = text('style.css').replace('{{font}}', font)
  const values = { script, style, scriptHash: hash(script), styleHash: hash(style) }
  return text('page.html').replace(/\{\{(\w+)\}\}/g, (_, key) => {
    assert(Object.hasOwn(values, key), 'Missing template value')
    return values[key]
  })
}

export function build(...args) {
  assert(args.length === 3 && args.every(Boolean),
    'Use node docs/review/build.mjs <edge-shots-dir> <profiles-dir> <empty-new-output-dir>')
  const [shots, simulations, target] = args.map(p => resolve(p))
  const edge = directory(shots)
  const dev = directory(simulations)
  assert(edge !== dev, 'Use separate fixture and profile folders')
  directory(dirname(target))
  const exists = lstatSync(target, { throwIfNoEntry: false })
  if (exists) assert(!readdirSync(directory(target)).length, 'Output folder must be empty')

  const { entries, labels, files, extras } = inventory()
  const images = Object.create(null)
  const copies = new Map()
  let total = 0
  for (const file of files) {
    const { bytes, info } = readCapture(profiles.has(file) ? dev : edge, file)
    total += bytes.length
    assert(total <= 128 * 1024 * 1024, 'Images exceed 128 MiB')
    images[file] = info
    copies.set(file, bytes)
  }
  const html = page({ entries, labels, extras, images })
  const license = asset('../../web/Inter-LICENSE.txt')
  if (!exists) mkdirSync(target)
  const out = directory(target)
  assert(!readdirSync(out).length, 'Output folder must be empty')
  mkdirSync(join(out, 'captures'))
  const write = (name, data) => writeFileSync(join(out, name), data, { flag: 'wx' })
  for (const [file, bytes] of copies) write(join('captures', file + '.png'), bytes)
  write('Inter-LICENSE.txt', license)
  write('index.html', html)
  return { screens: entries.length, images: files.size, extras: extras.length }
}

if (import.meta.main) {
  try {
    const { screens, images, extras } = build(...process.argv.slice(2))
    console.log('Open index.html · %d screens · %d PNGs including %d extra views', screens, images, extras)
  } catch (error) {
    console.error(error.path ? 'Check input and destination folders (' + error.code + ')' : error.message)
    process.exitCode = 1
  }
}
