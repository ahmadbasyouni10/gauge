import { supportsText } from '../web/library.mjs'
import { providerSession } from './provider-session.mjs'

const minute = 60_000
const day = 24 * 60 * minute
const pageSize = 30
const maxBytes = 1024 * 1024
const categories = {
  harnesses: '"coding agent" OR "ai pair programming" OR "coding assistant"',
  runtimes:
    '"LLM inference" OR "LLM serving" OR "serving engine" OR "run LLMs" OR "inference and serving"',
}
const hubSorts = {
  trending: ['trendingScore', 'Hugging Face trending score'],
  popular: ['downloads', 'Downloads in the last 30 days'],
  new: ['createdAt', 'Newest repositories'],
}

function requestFor({ kind, sort = 'trending', query = '' } = {}) {
  if (typeof kind !== 'string' || (kind !== 'models' && !Object.hasOwn(categories, kind)))
    throw Error('Unknown discovery category.')
  if (typeof sort !== 'string' || !Object.hasOwn(hubSorts, sort))
    throw Error('Unknown discovery order.')
  if (typeof query !== 'string' || !/^[\p{L}\p{N} ._+/-]{0,80}$/u.test(query))
    throw Error('Use up to 80 letters, digits, spaces or . _ + / - for a search.')
  query = query.trim().replace(/ +/g, ' ')
  const input = { kind, sort, query }
  if (kind === 'models') {
    const [field, ranking] = hubSorts[sort]
    const url = new URL('https://huggingface.co/api/models')
    url.search = new URLSearchParams({
      filter: 'gguf',
      gated: false,
      sort: field,
      direction: -1,
      limit: pageSize,
    })
    if (query) url.searchParams.set('search', query)
    for (const key of [
      'sha',
      'tags',
      'downloads',
      'likes',
      'lastModified',
      'private',
      'gated',
      'disabled',
      'pipeline_tag',
    ])
      url.searchParams.append('expand[]', key)
    return { url, ...input, source: 'Hugging Face', ranking }
  }

  const url = new URL('https://api.github.com/search/repositories')
  // GitHub search exposes stars and updates, but no star growth over time.
  const recent = new Date(Date.now() - 7 * day).toISOString().slice(0, 10)
  const terms = [categories[kind], 'in:name,description,topics', 'archived:false', 'fork:false']
  if (query) terms.push('"' + query + '"')
  if (sort === 'trending') terms.push('pushed:>=' + recent)
  const ranking = {
    trending: 'Most stars among projects pushed in the last week',
    popular: 'Most stars',
    new: 'Recently updated',
  }[sort]
  url.search = new URLSearchParams({
    q: terms.join(' '),
    sort: sort === 'new' ? 'updated' : 'stars',
    order: 'desc',
    per_page: pageSize,
  })
  return { url, ...input, source: 'GitHub', ranking }
}

function clean(value, limit) {
  if (typeof value !== 'string') return ''
  return value
    .slice(0, limit)
    .toWellFormed()
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null)

// Most matches for “coding agent” are skills or plugins for agents. Prefer
// self-descriptions when browsing, without hiding results for an explicit search.
function describesHarness(description) {
  const term = /\b(coding[ -](?:agent|assistant)|ai pair programming)\b/i.exec(description)
  if (!term) return false
  const prefix = description.slice(0, term.index)
  return (
    !/\b(?:for|your|using|with)\s+(?:an? |any |ai )*$/i.test(prefix) &&
    !/^[- ]skill\b/i.test(description.slice(term.index + term[0].length))
  )
}

function normalize(data, { kind, query }) {
  const models = kind === 'models'
  const rows = models ? data : data?.items
  if (!Array.isArray(rows)) throw Error()
  const seen = new Set()
  const items = []
  for (const row of rows.slice(0, pageSize)) {
    const id = models ? row?.id : row?.full_name
    if (
      typeof id !== 'string' ||
      !/^[\w-][\w.-]{0,95}\/[\w-][\w.-]{0,95}$/.test(id) ||
      id.includes('..')
    )
      continue
    if (row.private || row.disabled || seen.has(id.toLowerCase())) continue
    if (models) {
      if (
        row.gated ||
        !supportsText(row.pipeline_tag) ||
        !Array.isArray(row.tags) ||
        !row.tags.includes('gguf')
      )
        continue
      if (typeof row.sha !== 'string' || !/^[0-9a-f]{40}$/i.test(row.sha)) continue
    } else if (row.archived || row.fork) continue
    const description = models ? 'GGUF · ' + row.pipeline_tag : clean(row.description, 220)
    if (kind === 'harnesses' && !query && !describesHarness(description)) continue
    seen.add(id.toLowerCase())
    const labels = models ? row.tags : row.topics
    const tags = Array.isArray(labels)
      ? labels
          .slice(0, 12)
          .map((t) => clean(t, 64))
          .filter(Boolean)
      : []
    const date = models ? row.lastModified : (row.pushed_at ?? row.updated_at)
    const time = typeof date === 'string' && /^\d{4}-\d\d-\d\dT/.test(date) ? Date.parse(date) : NaN
    items.push({
      id,
      title: id.split('/')[1],
      description,
      url: (models ? 'https://huggingface.co/' : 'https://github.com/') + id,
      updated: Number.isFinite(time) ? new Date(time).toISOString() : null,
      stars: models ? null : count(row.stargazers_count),
      downloads: models ? count(row.downloads) : null,
      likes: models ? count(row.likes) : null,
      tags,
      revision: models ? row.sha : null,
    })
  }
  return { items, partial: data.incomplete_results === true || rows.length > pageSize }
}

async function readPage(response) {
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel()
    throw Error()
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > maxBytes) throw Error()
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function retryTime(headers) {
  const now = Date.now()
  const after = headers.get('retry-after')
  const reset = Number(headers.get('x-ratelimit-reset')) * 1000
  const retry = after && /^\d+$/.test(after) ? now + Number(after) * 1000 : Date.parse(after)
  const time = Math.max(retry || 0, reset || 0)
  return time > now ? Math.min(now + day, time) : now + minute
}

const dashboard = providerSession()
const maxConcurrent = 4

function cachedPage(cache, key, maxAge) {
  const entry = cache.get(key)
  const age = entry ? Date.now() - Date.parse(entry.fetchedAt) : Infinity
  return age >= 0 && age < maxAge ? entry : null
}

function fallback(cache, feed, key, warning, retryAt = null) {
  const previous = cachedPage(cache, key, day)
  return {
    ...feed,
    items: [],
    partial: false,
    fetchedAt: null,
    ...previous,
    cached: !!previous,
    stale: !!previous,
    warning,
    retryAt,
  }
}

function limited({ cache, cooldown }, feed, key) {
  const until = cooldown.get(feed.source)
  const seconds = Math.max(1, Math.ceil((until - Date.now()) / 1000))
  return fallback(
    cache,
    feed,
    key,
    `${feed.source} search rate limit reached. Retry in ${seconds}s.`,
    new Date(until).toISOString(),
  )
}

async function refresh(session, url, feed, key, controller) {
  const { cache, cooldown, send = fetch } = session
  const timeout = AbortSignal.timeout(10_000)
  const signal = AbortSignal.any([timeout, controller.signal])
  try {
    const response = await send(url, {
      signal,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json', 'User-Agent': 'Gauge-discovery' },
    })
    signal.throwIfAborted()
    if (!response.ok) {
      await response.body?.cancel()
      signal.throwIfAborted()
      if (
        response.status === 429 ||
        (response.status === 403 &&
          (response.headers.has('retry-after') ||
            response.headers.get('x-ratelimit-remaining') === '0'))
      ) {
        const until = Math.max(cooldown.get(feed.source) ?? 0, retryTime(response.headers))
        cooldown.set(feed.source, until)
        return limited(session, feed, key)
      }
      return fallback(cache, feed, key, feed.source + ' search returned HTTP ' + response.status + '.')
    }
    const page = normalize(await readPage(response), feed)
    signal.throwIfAborted()
    const result = {
      ...feed,
      ...page,
      fetchedAt: new Date(Date.now()).toISOString(),
      stale: false,
      cached: false,
      warning: null,
      retryAt: null,
    }
    if (page.partial) return result
    cache.delete(key)
    if (cache.size >= 32) cache.delete(cache.keys().next().value)
    cache.set(key, result)
    return result
  } catch {
    return fallback(
      cache,
      feed,
      key,
      feed.source +
        (timeout.aborted ? ' search timed out.' : ' search unavailable or returned invalid metadata.'),
    )
  }
}

// A caller owns its wait. Only the last cancellation should stop the shared fetch.
function subscribe(pending, key, job, signal) {
  job.waiters++
  if (!signal) return job.promise
  const cancelled = Promise.withResolvers()
  function cancel() {
    cancelled.reject(signal.reason)
    if (--job.waiters === 0) {
      if (pending.get(key) === job) pending.delete(key)
      job.controller.abort()
    }
  }
  if (signal.aborted) cancel()
  else signal.addEventListener('abort', cancel, { once: true })
  return Promise.race([cancelled.promise, job.promise]).finally(() =>
    signal.removeEventListener('abort', cancel),
  )
}

export async function discoverFeed(input, { signal, session = dashboard } = {}) {
  const { cache, cooldown, pending } = session
  const { url, ...feed } = requestFor(input)
  signal?.throwIfAborted()
  const key = JSON.stringify([feed.kind, feed.sort, feed.query])
  const fresh = cachedPage(cache, key, 5 * minute)
  if (fresh) return { ...structuredClone(fresh), cached: true }
  let job = pending.get(key)
  if (!job) {
    if (cooldown.get(feed.source) > Date.now()) return structuredClone(limited(session, feed, key))
    if (pending.size >= maxConcurrent)
      return structuredClone(
        fallback(cache, feed, key, 'Several searches are in progress. Retry in a few seconds.'),
      )
    job = { controller: new AbortController(), waiters: 0 }
    pending.set(key, job)
    job.promise = refresh(session, url, feed, key, job.controller).finally(() => {
      if (pending.get(key) === job) pending.delete(key)
    })
  }
  return structuredClone(await subscribe(pending, key, job, signal))
}
