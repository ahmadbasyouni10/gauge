import { createHash } from 'node:crypto'
import { check, github, hub, pageRequests, pageURL, Problem, scanBudget, skippedForBudget, vllmHost } from './network.mjs'

const matches = (value, pattern) => typeof value === 'string' && pattern.test(value)
export const count = (n) => Number.isSafeInteger(n) && n >= 0
// Activity totals must fit native u32 maps. File sizes and GitHub IDs may be larger.
export const popularity = (n) => count(n) && n <= 0xffff_ffff
export const sha = (s) => matches(s, /^[a-f0-9]{40}$/)
export const repo = (s) => matches(s, /^\w[\w.-]{0,95}\/\w[\w.-]{0,95}$/) &&
  !s.includes('..') && !s.includes('./') && !s.endsWith('.')
export const tag = (s) => matches(s, /^[a-zA-Z0-9_][a-zA-Z0-9_+./-]{0,95}$/)
const digest = (value) => createHash('sha256').update(value).digest('hex')
const validList = (list, limit) => Array.isArray(list) && list.length && list.length <= limit

// Qwen Code's desktop app and SDK share the CLI's GitHub repository.
// Match the same bounded request and tag convention as the native reader.
const cliWindow = 12
const qwenCode = id => id.toLowerCase() === 'qwenlm/qwen-code'
const cliTag = s => matches(s, /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/)
export const cliWatch = key => key.startsWith('release/') && qwenCode(key.slice(8))
export const publication = at => matches(at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/) &&
  at >= '2000-01-01T00:00:00Z' && Date.parse(at) <= Date.now() + 600_000 &&
  new Date(at).toISOString() === at.slice(0, -1) + '.000Z'

export function releaseID(value) {
  const parts = typeof value === 'string' && /^(.+) \(([1-9]\d{0,15})\)$/.exec(value)
  return parts && tag(parts[1]) && count(Number(parts[2])) ? Number(parts[2]) : undefined
}

// Older state files can contain a valid repository tag from a different
// product. Read those files, but never compare an SDK release with the CLI.
export function comparableRelease(key, value) {
  if (value && cliWatch(key) && !cliTag(value.split(' ')[0]))
    return undefined
  return value
}

async function releaseOf(id, request) {
  const cli = qwenCode(id)
  const url = github + id + '/releases'
  let rows
  try {
    rows = cli ? await request(url + '?per_page=' + cliWindow) : [await request(url + '/latest')]
  } catch (error) {
    // A missing list page cannot establish that a project has no releases.
    if (!cli && error.status === 404) return null
    throw error
  }
  check(validList(rows, cli ? cliWindow : 1), 'Missing or oversized release list')
  const seen = new Set()
  let latest
  for (const row of rows) {
    check(count(row?.id) && row.id > 0 && !seen.has(row.id) &&
      typeof row.url === 'string' && row.url.toLowerCase() === url.toLowerCase() + '/' + row.id &&
      typeof row.draft === 'boolean' && typeof row.prerelease === 'boolean', 'Invalid release metadata')
    seen.add(row.id)
    if (row.draft) continue
    const at = row.published_at
    check(tag(row.tag_name) && publication(at), 'Invalid release metadata')
    if (row.prerelease || (cli && !cliTag(row.tag_name))) continue
    if (!latest || at > latest.published_at || (at === latest.published_at && row.id > latest.id))
      latest = row
  }
  check(latest, cli ? 'No stable Qwen Code CLI release on the recent page' : 'Invalid release metadata')
  return latest
}

const candidateLimit = 5
export const candidateHistory = 100
export const dailyCandidates = 3
export const trendingLimit = 50

export function treeURL(id, revision) {
  check(repo(id) && sha(revision), 'Invalid model revision')
  return pageURL('https://huggingface.co/' + id + '/tree/' + revision)
}

// Consecutive UTC days cover a stable list without storing a cursor in the feed.
function rotate(rows, limit, day) {
  if (rows.length <= limit) return rows
  const start = day * limit % rows.length
  return rows.slice(start).concat(rows.slice(0, start))
}

function plan({ models, families, tools }, day) {
  check(validList(models, 256) && validList(families, 64) && validList(tools, 64),
    'Invalid catalog lists')
  const pins = new Map()
  const listings = new Map()
  const docs = new Map()
  const weights = new Set()
  const sources = new Set()
  const toolsByRepo = new Set()
  const publishers = new Set()
  function addLinks(row, id) {
    check(validList(row.links, 16), 'Missing official links')
    for (const [i, link] of row.links.entries()) {
      const url = pageURL(link?.url)
      const host = new URL(url).host
      if (!docs.has(url)) docs.set(url, id + ' link ' + (i + 1) + ' (' + host + ')')
    }
  }
  for (const row of families) {
    check(repo(row?.source) && !sources.has(row.source), 'Invalid or duplicate family source')
    sources.add(row.source)
    publishers.add(row.source.split('/')[0].toLowerCase())
    addLinks(row, row.source)
  }
  for (const row of models) {
    check(repo(row?.repo) && sources.has(row.source) && sha(row.revision) &&
      validList(row.files, 32), 'Invalid model pin or missing family')
    const key = row.repo + '/revision/' + row.revision
    if (!pins.has(key)) {
      pins.set(key, { repo: row.repo, revision: row.revision, files: [] })
      // Explore also builds this page in native/src/index.rs file_link.
      const url = treeURL(row.repo, row.revision)
      listings.set(url, 'Files ' + row.repo + ' at ' + row.revision.slice(0, 12))
    }
    for (const file of row.files) {
      check(matches(file?.source, /^[a-zA-Z0-9_][\w+./-]{0,254}\.gguf$/i) &&
        !file.source.includes('..') && count(file.bytes) && file.bytes > 0 &&
        matches(file.sha256, /^[a-f0-9]{64}$/), 'Invalid model file')
      pins.get(key).files.push(file)
    }
    weights.add(row.repo)
    publishers.add(row.repo.split('/')[0].toLowerCase())
  }
  for (const row of tools) {
    check(matches(row?.id, /^[\w.-]{1,64}$/) && (row.repo === null || repo(row.repo)),
      'Invalid tool repository')
    if (row.repo) toolsByRepo.add(row.repo)
    addLinks(row, row.id)
  }
  // Reserve every metadata lookup, one search and both possible HEAD retries.
  // Each listing or documentation page may also take two same-origin redirects.
  for (const url of listings.keys()) docs.delete(url)
  const isVllm = url => new URL(url).host === vllmHost
  const retries = 1 + ([...docs.keys()].some(isVllm) ? 1 : 0)
  const reserved = pins.size + weights.size + sources.size + toolsByRepo.size * 2 +
    1 + candidateLimit + retries
  const slots = Math.floor((scanBudget - reserved) / pageRequests)
  check(slots >= listings.size, 'Required catalog checks exceed the request budget')
  // Even without a guaranteed slot a short redirect chain can leave room
  // for documentation. Rotate overflow too, so the tail gets its turn.
  const links = [...listings, ...rotate([...docs], Math.max(1, slots - listings.size), day)]
  const pages = new Map()
  const vllmPages = new Map()
  for (const [url, label] of links.slice(0, slots)) {
    const queue = isVllm(url) ? vllmPages : pages
    queue.set(url, label)
  }
  const maxRequests = reserved + (pages.size + vllmPages.size) * pageRequests
  return { pins, pages, vllmPages, maxRequests, linkCount: links.length, overflow: links.slice(slots),
    weights, sources, indexed: [...new Set([...weights, ...sources])], toolsByRepo, publishers }
}

const fields = ['sha', 'private', 'disabled', 'gated', 'likes']
const expand = (names) => new URLSearchParams(names.map(name => ['expand[]', name])).toString()
const available = (row) => row?.private === false && row.disabled === false && row.gated === false

function model(data, id, revision) {
  check(data?.id === id && (data.modelId == null || data.modelId === id) &&
    sha(data.sha) && (!revision || data.sha === revision),
    'Unexpected repository or revision')
  check(available(data), 'Repository unavailable or gated')
  return data
}

function validBlob(item) {
  return count(item?.size) && item.size > 0 && item.lfs?.size === item.size &&
    matches(item.lfs.sha256, /^[a-f0-9]{64}$/)
}

// Use the desktop reader's bounds per part, including in split uploads.
const candidateBlob = item => validBlob(item) && item.size >= 24 && item.size <= 2_000_000_000_000

// A repository can declare an adapter even when its files have ordinary names.
const validTags = tags => Array.isArray(tags) && tags.every(tag => typeof tag === 'string')
const adapter = tags => tags.some(tag => ['adapter', 'lora', 'peft'].includes(tag) ||
  matches(tag, /^base_model:adapter:/))

// Match the sidecar names in native/src/index/hub.rs. A projector or adapter
// can have a valid LFS digest days before the actual model is uploaded.
function sidecar(path) {
  return path.toLowerCase().split(/[._/-]/).some(part => part.startsWith('mmproj') ||
    /^(?:projectors?|adapters?|loras?|(?:dspark|draft|eagle|dflash)\d*)$/.test(part))
}

// These tokens identify separate components in file paths. A whole model
// can still carry "Vision-Instruct" in its name on the editorial shortlist.
const components = new Set(['vision', 'encoder', 'vocab', 'tokenizer', 'imatrix', 'ngram', 'mtp',
  'clip', 'controlnet', 'vae', 'aux', 'audio', 'vocoder'])
function auxiliary(path) {
  return sidecar(path) || path.toLowerCase().split('/').some(name =>
    name.split(/[._-]/).some((part, i, parts) => components.has(part) &&
      !(part === 'vision' && parts[i + 1] === 'instruct')))
}

async function discover({ indexed, publishers }, request, { state, day, issues, pendingHeads }) {
  const url = hub + '?filter=gguf&gated=false&sort=trendingScore&direction=-1&limit=' + trendingLimit + '&' +
    expand([...fields, 'tags', 'pipeline_tag', 'downloads'])
  const rows = await request(url)
  // Check the provider's response before applying the editorial filters.
  const listed = validList(rows, trendingLimit) ? rows.filter(item => repo(item?.id) &&
    typeof item.pipeline_tag === 'string' && Array.isArray(item.tags) && item.tags.includes('gguf')) : []
  const usable = item => available(item) && sha(item.sha) && popularity(item.likes) &&
    count(item.downloads) && validTags(item.tags)
  check(listed.some(usable), 'Missing or invalid discovery results')
  // Never let response order choose between two revisions. Check identities
  // before filtering by popularity or selecting the day's candidate sample.
  const byRepo = Map.groupBy(listed, item => item.id.toLowerCase())
  const conflicting = new Set()
  for (const item of rows) {
    if (!repo(item?.id)) continue
    const key = item.id.toLowerCase()
    const first = byRepo.get(key)?.[0]
    if (first && (item.sha !== first.sha || (item.modelId != null && item.modelId !== item.id) ||
      available(item) !== available(first) || item.pipeline_tag !== first.pipeline_tag ||
      !Array.isArray(item.tags) || !item.tags.includes('gguf') || adapter(item.tags) !== adapter(first.tags)))
      conflicting.add(key)
  }
  // A reviewer may need a replacement for a conflicting upload queued by an
  // older collector. Show only what this page already tells us. Never probe
  // a pending repository, substitute a new pin or infer an old missing one.
  for (const [id, revision] of Object.entries(state?.pendingRevisions ?? {})) {
    const key = id.toLowerCase()
    const matches = byRepo.get(key)
    if (!conflicting.has(key) && matches?.every(usable) && matches[0].sha !== revision)
      pendingHeads[id] = matches[0].sha
  }
  const known = new Set([...indexed, ...(state?.seen ?? []), ...(state?.pending ?? [])]
    .map(id => id.toLowerCase()))
  const found = []
  let skippedConflict = false
  // Report missing evidence only when no known field already rules out the row.
  for (const item of listed) {
    const key = item.id.toLowerCase()
    const [owner, name] = item.id.split('/')
    if (!publishers.has(owner.toLowerCase()) || known.has(key) || sidecar(name) ||
      adapter(item.tags) ||
      !['text-generation', 'image-text-to-text'].includes(item.pipeline_tag) ||
      item.private === true || item.disabled === true || [true, 'auto', 'manual'].includes(item.gated) ||
      (popularity(item.likes) && item.likes < 20) || (count(item.downloads) && item.downloads < 100))
      continue
    if (conflicting.has(key)) {
      skippedConflict = true
      continue
    }
    if (!usable(item)) {
      issues.push('GGUF discovery ' + item.id + ' — missing or invalid metadata')
      continue
    }
    known.add(key)
    found.push(item)
  }
  if (skippedConflict) issues.push('GGUF discovery — conflicting repository details')
  // Usually a successful check removes a candidate from tomorrow's list. A full
  // queue cannot save it, so advance only by the three checks made before stopping.
  const step = state?.pending?.length === candidateHistory ? dailyCandidates : candidateLimit
  return rotate(found, step, state ? day : 0).slice(0, candidateLimit)
}

// Match ambiguous() in native/src/index/hub.rs. Two precisions can share a
// trailing table, but not their first shard or a middle part with different
// successors. Check every use before accepting any one of the sets.
function sharedTail(uses) {
  const { parts, position } = uses[0]
  if (position === 0) return false
  for (const use of uses) {
    if (use.position !== position || use.parts.length !== parts.length) return false
    for (let i = position; i < parts.length; i++) {
      const a = parts[i].file
      const b = use.parts[i].file
      if (a.size !== b.size || a.lfs.sha256 !== b.lfs.sha256) return false
    }
  }
  return true
}

// Like the desktop listing, group by exact directory and stem before checking
// the parts. One early shard must not mark the whole repository as seen.
function hasCompleteGGUF(files) {
  const groups = new Map()
  for (const file of files) {
    const path = file?.rfilename
    if (!matches(path, /\.gguf$/i) || path.length > 512 || auxiliary(path)) continue
    const name = path.slice(0, -5)
    const split = /-(\d{5})-of-(\d{5})$/.exec(name)
    if (!split && /-of-\d*$|-\d{5}-of-/i.test(name)) continue
    const stem = split ? name.slice(0, split.index) : name
    if (!stem || stem.endsWith('/')) continue
    if (!groups.has(stem)) groups.set(stem, [])
    groups.get(stem).push({
      file, index: split ? Number(split[1]) : 1, total: split ? Number(split[2]) : 1,
    })
  }
  const claims = new Map()
  const eligible = new Set()
  for (const parts of groups.values()) {
    if (parts.length > 128) continue
    parts.sort((a, b) => a.index - b.index)
    const complete = parts.every(({ file, index, total }, i) =>
      index === i + 1 && total === parts.length && candidateBlob(file))
    if (!complete) continue
    eligible.add(parts)
    for (const [position, { file }] of parts.entries()) {
      const name = file.rfilename.slice(file.rfilename.lastIndexOf('/') + 1).toLowerCase()
      for (const key of [file.lfs.sha256, file.size + '/' + name]) {
        if (!claims.has(key)) claims.set(key, [])
        claims.get(key).push({ parts, position })
      }
    }
  }
  if (!eligible.size) return false
  for (const uses of claims.values()) {
    if (uses.length > 1 && !sharedTail(uses)) {
      for (const { parts } of uses) eligible.delete(parts)
    }
  }
  check(eligible.size, 'No GGUF set passed. Part hashes or local names conflict.')
  return true
}

async function verifyCandidate({ id, sha }, request) {
  treeURL(id, sha) // Require a safe review link before using a discovery request.
  const data = model(await request(hub + '/' + id + '/revision/' + sha + '?blobs=true'), id, sha)
  // A tag may only be present on the pinned response. Skip declared
  // adapters without reporting a source outage or consuming a review slot.
  if (data.tags !== undefined) {
    check(validTags(data.tags), 'Invalid GGUF tags')
    if (adapter(data.tags)) return
  }
  // A text search hit cannot override a different task at the exact revision.
  check(data.pipeline_tag == null || ['text-generation', 'image-text-to-text', 'conversational'].includes(data.pipeline_tag),
    'The pinned revision does not list a supported text task')
  check(Array.isArray(data.siblings) && hasCompleteGGUF(data.siblings),
    'No GGUF model with complete public file metadata')
  return data.sha
}

// Each queue is serial. Independent hosts can proceed during a slow request.
export async function collect(data, network, { state, start = new Date().toISOString() } = {}) {
  const { request, page, pageSkipReason = () => skippedForBudget } = network
  const day = Math.floor(Date.parse(start) / 86_400_000)
  check(Number.isSafeInteger(day) && day >= 0, 'Invalid scan date')
  const work = plan(data, day)
  const likes = {}
  const stars = {}
  const issues = []
  const candidateRevisions = {}
  const pendingHeads = {}
  const watches = {}
  const stats = {
    weights: work.weights.size, revisions: work.pins.size,
    files: Array.from(work.pins.values()).reduce((n, group) => n + group.files.length, 0),
    verified: 0, sources: work.sources.size, tools: work.toolsByRepo.size, links: work.linkCount,
    skippedLinks: 0, maxRequests: work.maxRequests,
  }

  async function probe(label, read, key) {
    if (key) watches[key] = { label, value: null }
    try {
      const result = await read()
      if (key) watches[key].value = result
      return result
    } catch (error) {
      if (!(error instanceof Problem)) throw error
      issues.push(label + ' — ' + error.message)
    }
  }

  async function models() {
    for (const id of work.sources) {
      await probe('Family ' + id, async () => {
        const info = model(await request(hub + '/' + id + '?' + expand(fields)), id)
        if (popularity(info.likes)) likes[id] = info.likes
        else issues.push('Family ' + id + ' — missing or invalid like count')
        return info.sha
      }, 'family/' + id)
    }
    for (const [key, group] of work.pins) {
      const label = 'Pin ' + group.repo + ' at ' + group.revision.slice(0, 12)
      await probe(label, async () => {
        const info = model(await request(hub + '/' + key + '?blobs=true'), group.repo, group.revision)
        check(Array.isArray(info.siblings), 'File metadata unavailable')
        const index = new Map()
        for (const item of info.siblings) {
          check(typeof item?.rfilename === 'string' && !index.has(item.rfilename),
            'Invalid or duplicate file metadata')
          index.set(item.rfilename, item)
        }
        for (const file of group.files) {
          const item = index.get(file.source)
          if (validBlob(item) && item.size === file.bytes && item.lfs.sha256 === file.sha256)
            stats.verified++
          else issues.push(label + ', ' + file.source + ' — missing or mismatched size or SHA-256')
        }
      })
    }
    for (const id of work.weights) {
      await probe('Weights ' + id, async () => {
        const info = model(await request(hub + '/' + id + '?' + expand(fields)), id)
        return info.sha
      }, 'weights/' + id)
    }
    const found = await probe('GGUF discovery', () => discover(work, request, { state, day, issues, pendingHeads }))
    for (const item of found ?? []) {
      await probe('GGUF candidate ' + item.id, async () => {
        const revision = await verifyCandidate(item, request)
        if (revision) candidateRevisions[item.id] = revision
      })
      if (Object.keys(candidateRevisions).length === dailyCandidates) break
    }
  }

  async function tools() {
    for (const id of work.toolsByRepo) {
      const ok = await probe('Tool ' + id, async () => {
        const info = await request(github + id)
        check(repo(info?.full_name) && info.full_name.toLowerCase() === id.toLowerCase() &&
          info.private === false && info.disabled === false && info.archived === false,
          'Unexpected, archived or unavailable repository')
        if (popularity(info.stargazers_count)) stars[id] = info.stargazers_count
        else issues.push('Tool ' + id + ' — missing or invalid star count')
        return true
      })
      const key = 'release/' + id
      await probe((qwenCode(id) ? 'CLI release ' : 'Release ') + id, async () => {
        if (!ok) return null
        const latest = await releaseOf(id, request)
        if (!latest) return 'No stable release'
        // Only the bounded CLI page is ordered by publication. GitHub can
        // deliberately designate an older tag on the ordinary /latest route.
        if (qwenCode(id)) {
          const previous = state?.releaseDates?.[key]
          check(!previous || latest.published_at > previous ||
            (latest.published_at === previous && latest.id >= releaseID(state.last[key])),
            'GitHub returned an older Qwen Code CLI release')
          watches[key].published = latest.published_at
        }
        return latest.tag_name + ' (' + latest.id + ')'
      }, key)
    }
  }

  async function links(entries, overflow = false) {
    for (const [url, label] of entries) {
      const key = 'page/' + digest(url)
      if (overflow) {
        const reason = pageSkipReason(url)
        if (reason) {
          // Keep the previous date and any open change when today's check must wait.
          watches[key] = { label, value: null }
          issues.push(label + ' — ' + reason)
          stats.skippedLinks++
          continue
        }
        stats.maxRequests = scanBudget
      }
      await probe(label, async () => {
        const headers = await page(url)
        const modified = headers.get('last-modified')
        if (modified === null) return null
        const date = new Date(modified)
        // Date.parse can roll impossible dates forward and accept five-digit years.
        check(date.getUTCFullYear() >= 0 && date.getUTCFullYear() <= 9999 &&
          date.toUTCString() === modified, 'Invalid Last-Modified date')
        return date.toISOString()
      }, key)
    }
  }

  // Only one worker visits vLLM. The other can check unrelated sites during a wait.
  const entries = work.pages.entries()
  await Promise.all([models(), tools(), links(entries), links(work.vllmPages).then(() => links(entries))])
  // Only spend unused capacity now. Recheck the balance after each extra page.
  await links(work.overflow, true)
  return { likes, stars, stats, candidates: Object.keys(candidateRevisions), candidateRevisions, pendingHeads,
    watches, indexed: work.indexed, issues: issues.sort() }
}
