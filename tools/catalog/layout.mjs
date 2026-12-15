import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const maxHeader = 32 * 1024 * 1024
const width = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8]
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

class LayoutError extends Error {}
function check(ok, reason = 'Invalid, oversized or unsupported GGUF header.') {
  if (!ok) throw new LayoutError(reason)
}

// Parse only bytes from the stream that matched the catalog digest.
async function verifiedPrefix(folder, { name, bytes, sha256 }) {
  check(/^\w[\w.-]*\.gguf$/.test(name) && Number.isSafeInteger(bytes) && bytes >= 24 &&
    bytes <= 2_000_000_000_000 && /^[a-f0-9]{64}$/.test(sha256), 'Invalid catalog file.')
  const path = join(folder, name)
  const info = statSync(path)
  check(info.isFile() && info.size === bytes, 'File size differs from the catalog.')
  const prefix = Buffer.allocUnsafe(Math.min(maxHeader, bytes))
  const hash = createHash('sha256')
  let read = 0
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) {
    if (read < prefix.length) chunk.copy(prefix, read)
    read += chunk.length
    check(read <= bytes, 'File grew during verification.')
    hash.update(chunk)
  }
  check(read === bytes && hash.digest('hex') === sha256, 'File failed SHA-256 verification.')
  return prefix
}

function directory(data, bytes) {
  let cursor = 0
  function take(n) {
    check(Number.isSafeInteger(n) && n >= 0 && n <= data.length - cursor)
    cursor += n
    return cursor - n
  }
  const u32 = () => data.readUInt32LE(take(4))
  function u64() {
    const n = Number(data.readBigUInt64LE(take(8)))
    check(Number.isSafeInteger(n))
    return n
  }
  function label(limit) {
    const size = u64()
    check(size > 0 && size <= limit)
    const start = take(size)
    return utf8.decode(data.subarray(start, cursor))
  }
  function field(type) {
    if (type === 8) {
      take(u64())
    } else if (type === 9) {
      const kind = u32()
      const count = u64()
      check(count <= 2_000_000 && (kind === 8 || width[kind]))
      if (kind === 8) for (let i = 0; i < count; i++) take(u64())
      else take(count * width[kind])
    } else {
      const start = take(width[type])
      if (type === 2) return data.readUInt16LE(start)
      if (type === 4) return data.readUInt32LE(start)
      if (type === 5) return data.readInt32LE(start)
    }
  }
  check(u32() === 0x46554747)
  const version = u32()
  const count = u64()
  const keys = u64()
  check([2, 3].includes(version) && count > 0 && count <= 100_000 && keys <= 65_536)
  const fields = new Map()
  for (let i = 0; i < keys; i++) {
    const key = label(4096)
    check(!fields.has(key))
    fields.set(key, field(u32()))
  }
  const align = fields.has('general.alignment') ? fields.get('general.alignment') : 32
  check(align >= 8 && align <= 4096 && (align & (align - 1)) === 0)
  const tensors = []
  for (let i = 0; i < count; i++) {
    const name = label(64)
    const dims = u32()
    check(dims > 0 && dims <= 4)
    for (let j = 0; j < dims; j++) check(u64() > 0)
    take(4) // The type does not determine the padded span.
    const offset = u64()
    check(offset % align === 0)
    tensors.push({ name, offset })
  }
  const header = Math.ceil(cursor / align) * align
  tensors.sort((a, b) => a.offset - b.offset)
  check(header <= data.length && tensors[0].offset === 0)
  for (const [i, tensor] of tensors.entries()) {
    tensor.bytes = (tensors[i + 1]?.offset ?? bytes - header) - tensor.offset
    check(tensor.bytes > 0)
  }
  return { version, fields, header, tensors }
}

export async function layout({ files, layers, architecture }, folder) {
  check(Number.isInteger(layers) && layers > 0 && layers <= 998 &&
    files.length > 0 && files.length <= 128, 'Invalid catalog layout.')
  const identity = files.map((f) => f.sha256).join('.')
  const blocks = Array(layers).fill(0)
  const result = { identity, host: 0, mapped: 0, header: 0, output: 0, blocks }
  const seen = new Set()
  const countKey = architecture + '.block_count'
  let version, expectedTensors
  for (const [index, file] of files.entries()) {
    const part = directory(await verifiedPrefix(folder, file), file.bytes)
    version ??= part.version
    const fields = part.fields
    check(part.version === version && (!fields.has(countKey) || fields.get(countKey) === layers))
    if (files.length > 1 || fields.has('split.no') || fields.has('split.count')) {
      check(fields.get('split.no') === index && fields.get('split.count') === files.length,
        'GGUF shard order or count differs from the catalog.')
    }
    if (fields.has('split.tensors.count')) {
      expectedTensors ??= fields.get('split.tensors.count')
      check(expectedTensors > 0 && expectedTensors === fields.get('split.tensors.count'))
    }
    result.header += part.header
    for (const { name, bytes } of part.tensors) {
      check(!seen.has(name) && seen.size < 100_000, 'Duplicate or excessive tensors.')
      seen.add(name)
      if (name === 'token_embd.weight') result.host += bytes
      else if (name === 'per_layer_token_embd.weight') result.mapped += bytes
      else if (name === 'output.weight' || name === 'output_norm.weight' || /^output_hc_\w+(?:\.\w+)*$/.test(name))
        result.output += bytes
      else {
        const block = /^blk\.(0|[1-9]\d*)\.\w+(?:\.\w+)*$/.exec(name)
        check(block && Number(block[1]) < layers, 'Unsupported tensor or block index.')
        blocks[Number(block[1])] += bytes
      }
    }
  }
  const total = result.header + result.host + result.mapped + result.output +
    blocks.reduce((sum, n) => sum + n, 0)
  check(seen.has('output.weight'), 'Layouts without a separate output weight are unsupported.')
  check((expectedTensors === undefined || seen.size === expectedTensors) && result.host &&
    blocks.every((n) => n > 0) && total === files.reduce((sum, f) => sum + f.bytes, 0),
    'Incomplete GGUF layout.')
  return result
}

if (import.meta.main) {
  try {
    check(process.argv.length === 4 && process.argv[3], 'Use node tools/catalog/layout.mjs MODEL_ID FOLDER')
    const { models } = JSON.parse(readFileSync(new URL('../../native/data/models.json', import.meta.url)))
    const model = models.find((m) => m.id === process.argv[2])
    check(model, 'Unknown catalog model.')
    console.log(JSON.stringify(await layout(model, process.argv[3])))
  } catch (error) {
    console.error(error instanceof LayoutError ? error.message : 'Could not read the catalog or model.')
    process.exitCode = 1
  }
}
