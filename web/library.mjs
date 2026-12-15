const kinds = ['models', 'harnesses', 'runtimes']
const capacity = 100
export const supportsText = (task) =>
  ['text-generation', 'image-text-to-text', 'text2text-generation', 'any-to-any'].includes(task)
const idPattern = /^[\w-][\w.-]{0,95}\/[\w-][\w.-]{0,95}$/
const hubSection =
  /^(models|datasets|spaces|collections|organizations|docs|api|papers|settings|blog|join|login)\//i
const gitHubSection =
  /^(orgs|users|topics|marketplace|search|settings|login|features|explore|collections|trending)\//i
const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null)

function stamp(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  )
    return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return null
  // Date.parse silently rolls a day such as February 30 into the next month.
  const day = value.slice(0, 10)
  return new Date(day).toISOString().startsWith(day) ? new Date(ms).toISOString() : null
}

function text(value, limit) {
  if (typeof value !== 'string') return ''
  return value
    .slice(0, limit)
    .toWellFormed()
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export const keyFor = (item) => (item.kind === 'models' ? 'hf:' : 'gh:') + item.id.toLowerCase()

export function repository(kind, item) {
  const model = kind === 'models'
  const id = item?.id
  if (
    !kinds.includes(kind) ||
    typeof id !== 'string' ||
    !idPattern.test(id) ||
    id.includes('..') ||
    (model ? hubSection : gitHubSection).test(id)
  )
    throw Error('Expected a public owner/repository name.')
  return {
    kind,
    id,
    url: (model ? 'https://huggingface.co/' : 'https://github.com/') + id,
    updated: stamp(item.updated),
    description: text(item.description, 220),
    stars: model ? null : count(item.stars),
    downloads: model ? count(item.downloads) : null,
    tags: Array.isArray(item.tags)
      ? item.tags
          .slice(0, 12)
          .map((x) => text(x, 64))
          .filter(Boolean)
      : [],
    revision:
      model && typeof item.revision === 'string' && /^[\da-f]{40}$/i.test(item.revision)
        ? item.revision.toLowerCase()
        : null,
  }
}

// Extract the public identifier only. Never persist a shared URL's tracking tokens.
export function fromLink(input, kind = 'harnesses') {
  const message = 'Paste a repository link from github.com or huggingface.co.'
  if (
    typeof input !== 'string' ||
    input.length > 2048 ||
    !/^https:\/\/(github\.com|huggingface\.co)\//i.test(input) ||
    /[\\\s\p{Cc}\p{Cf}]/u.test(input) ||
    /\/(?:\.|%2e){1,2}(?:[/?#]|$)/i.test(input)
  )
    throw Error(message)
  const url = new URL(input)
  const [, owner, repo] = url.pathname.split('/', 3)
  if (!owner || !repo) throw Error(message)
  const id = owner + '/' + repo.replace(/\.git$/i, '')
  if (url.hostname === 'huggingface.co') return repository('models', { id })
  if (!['harnesses', 'runtimes'].includes(kind)) throw Error(message)
  return repository(kind, { id })
}

export function mergeLibrary(saved, incoming) {
  if ([saved, incoming].some((rows) => !Array.isArray(rows) || rows.length > capacity))
    throw Error(`Choose a list of up to ${capacity} repositories.`)
  const index = new Map()
  for (const raw of [...saved, ...incoming]) {
    const row = repository(raw?.kind, raw)
    const key = keyFor(row)
    const prior = index.get(key)
    if (prior) {
      if (!row.updated && !row.revision) continue
      if (prior.updated && (!row.updated || row.updated < prior.updated)) continue
    }
    index.set(key, row)
  }
  if (index.size > capacity) throw Error('Saved list full. Remove a repository before adding more.')
  return [...index.values()]
}

export function changeSince(before, item) {
  if (!before) return 'New to list'
  if (item.updated && before.updated && item.updated < before.updated) return ''
  if (item.revision && before.revision)
    return before.revision.toLowerCase() !== item.revision.toLowerCase() ? 'Revision changed' : ''
  if (item.updated && before.updated && item.updated > before.updated) return 'Updated'
  return ''
}

export function parseLibrary(json) {
  const message = 'Choose an exported Gauge list.'
  if (typeof json !== 'string') throw Error(message)
  if (json.length > 512_000 || new TextEncoder().encode(json).length > 512_000)
    throw Error('List exceeds 512 KB.')
  let data
  try {
    data = JSON.parse(json.replace(/^\uFEFF/, ''))
  } catch {
    throw Error(message)
  }
  if (data?.schema !== 'gauge.library.v1') throw Error(message)
  return mergeLibrary([], data.items)
}
