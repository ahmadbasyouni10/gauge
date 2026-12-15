import { lstat, opendir } from 'node:fs/promises'
import { join } from 'node:path'

// Inventory uses filenames and sizes only. Verifying a multi-GB model belongs to an explicit run.
export async function scanInventory(root, canBenchmark, limits = {}) {
  const { entries = 4096, directories = 96, depth = 2 } = limits
  const folders = ['']
  const groups = new Map()
  let inventoryTruncated = false
  let inventoryError = false
  let seen = 0

  outer: for (const folder of folders) {
    const path = join(root, folder)
    try {
      const info = await lstat(path)
      if (info.isSymbolicLink() || !info.isDirectory()) {
        inventoryError = true
        continue
      }
      for await (const entry of await opendir(path)) {
        if (++seen > entries) {
          inventoryTruncated = true
          break outer
        }
        if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue
        const relative = folder ? folder + '/' + entry.name : entry.name
        if (entry.isDirectory()) {
          if (folders.length >= directories || relative.split('/').length > depth)
            inventoryTruncated = true
          else folders.push(relative)
          continue
        }
        if (!entry.isFile() || !/\.gguf$/i.test(entry.name) || /^mmproj/i.test(entry.name)) continue
        const stats = await lstat(join(root, relative)).catch(() => null)
        if (!stats?.isFile() || !Number.isSafeInteger(stats.size)) {
          inventoryError = true
          continue
        }
        const split = entry.name.match(/^(.+)-(\d{5})-of-(\d{5})(\.gguf)$/i)
        const name = split ? split[1] + split[4] : entry.name
        const part = split ? Number(split[2]) : 1
        const expectedShards = split ? Number(split[3]) : 1
        const key = JSON.stringify([folder, name, split?.[3]])
        const group = groups.get(key) ?? {
          name,
          expectedShards,
          path: relative,
          first: part,
          bytes: 0,
          parts: new Map(),
          valid: true,
          single: !folder && !split,
        }
        if (part < group.first) {
          group.first = part
          group.path = relative
        }
        if (!part || part > expectedShards || !stats.size || group.parts.has(part)) group.valid = false
        group.parts.set(part, stats.size)
        group.bytes += stats.size
        groups.set(key, group)
      }
    } catch (error) {
      if (folder || error.code !== 'ENOENT') inventoryError = true
    }
  }
  const inventory = Array.from(groups.values(), (group) => {
    const { path, name, bytes, expectedShards, parts } = group
    const complete = group.valid && parts.size === expectedShards
    // The Windows runner currently hashes only one file and accepts top-level filenames.
    const benchmarkable = Boolean(complete && group.single && canBenchmark)
    const fileBytes = [...parts.entries()].sort(([a], [b]) => a - b).map(([, size]) => size)
    return { path, name, bytes, fileBytes, shards: parts.size, expectedShards, complete, benchmarkable }
  }).sort((a, b) => a.path.localeCompare(b.path))
  const models = inventory.filter((m) => m.benchmarkable).map((m) => m.name)
  return { inventory, inventoryError, inventoryTruncated, models }
}
