import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { readHeader } from '../web/gguf-header.mjs'
import { fromLocal } from '../web/planner.mjs'
import { scanInventory } from './inventory.mjs'

const unavailable = 'Choose a complete GGUF set from the current inventory.'
const changed = 'Model files are unavailable or changed during inspection. Refresh the inventory.'
const maxRead = 32 * 1024 * 1024

async function checkPath(root, relative) {
  let current = root
  for (const segment of relative.split('/')) {
    const folder = await lstat(current)
    if (!folder.isDirectory() || folder.isSymbolicLink()) throw Error(changed)
    current = join(current, segment)
  }
  const info = await lstat(current, { bigint: true })
  if (!info.isFile() || info.isSymbolicLink() || (await realpath(current)) !== current)
    throw Error(changed)
  return info
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs
}

async function inspectShard(root, relative, budget) {
  const path = join(root, relative)
  const before = await checkPath(root, relative)
  const flags =
    process.platform === 'win32'
      ? constants.O_RDONLY
      : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const handle = await open(path, flags)
  try {
    const info = await handle.stat({ bigint: true })
    if (!sameFile(before, info) || !sameFile(info, await checkPath(root, relative)))
      throw Error(changed)
    const size = Number(info.size)
    // Adapt the browser's File interface without loading the full model into memory.
    const header = await readHeader({
      size,
      slice(start, end) {
        if (start !== 0 || !Number.isSafeInteger(end) || end < 1 || end > budget.left)
          throw Error('The GGUF set exceeds the 32 MiB header inspection limit.')
        budget.left -= end
        return {
          async arrayBuffer() {
            const data = new Uint8Array(end)
            let pos = 0
            while (pos < end) {
              const { bytesRead } = await handle.read(data, pos, end - pos, pos)
              if (!bytesRead) throw Error(changed)
              pos += bytesRead
            }
            return data.buffer
          },
        }
      },
    })
    if (!sameFile(info, await checkPath(root, relative))) throw Error(changed)
    return { path: basename(relative), bytes: size, header }
  } finally {
    await handle.close()
  }
}

export async function installedModel(root, relativeName) {
  if (
    typeof relativeName !== 'string' ||
    relativeName.length > 500 ||
    /[\\:\x00-\x1f]/.test(relativeName) ||
    relativeName.split('/').some((part) => !part || part.startsWith('.'))
  )
    throw Error(unavailable)
  try {
    const folder = resolve(root)
    const { inventory } = await scanInventory(folder, false)
    const model = inventory.find((item) => item.path === relativeName)
    if (!model?.complete || model.shards > 32) throw Error(unavailable)
    const canonical = await realpath(folder)
    if ((await lstat(folder)).isSymbolicLink()) throw Error(unavailable)
    const files = []
    const budget = { left: maxRead }
    for (let i = 1; i <= model.shards; i++) {
      const name = model.path.replace(/00001(?=-of-\d{5}\.gguf$)/i, () => String(i).padStart(5, '0'))
      files.push(await inspectShard(canonical, name, budget))
    }
    const result = fromLocal(files)
    const variant = result.sources[0]?.variants[0]
    if (result.sources.length !== 1 || result.skipped || variant.error || variant.bytes !== model.bytes)
      throw Error('The GGUF headers do not describe one complete text model.')
    return result
  } catch (error) {
    if (error.code || error instanceof TypeError || error instanceof RangeError) throw Error(changed)
    throw error
  }
}
