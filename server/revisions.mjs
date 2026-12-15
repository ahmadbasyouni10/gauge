import { keyFor, repository } from '../web/library.mjs'
import { providerSession } from './provider-session.mjs'

const maxBytes = 256 * 1024
const minute = 60_000
const dashboard = providerSession()

const failure = (error) => ({ revision: null, updated: null, error })

function endpoint({ kind, id }) {
  if (kind !== 'models') return new URL('https://api.github.com/repos/' + id)
  const url = new URL('https://huggingface.co/api/models/' + id)
  for (const field of ['sha', 'lastModified', 'private', 'gated', 'disabled'])
    url.searchParams.append('expand[]', field)
  return url
}

async function metadata(response, { kind, id }) {
  if (!response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel()
    throw Error()
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > maxBytes) throw Error()
    chunks.push(chunk)
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const hub = kind === 'models'
  const name = hub ? data?.id : data?.full_name
  if (typeof name !== 'string' || name.toLowerCase() !== id.toLowerCase()) throw Error()
  if (data.private !== false || data.disabled || (hub && data.gated))
    return failure('Choose an accessible public repository.')
  const { updated, revision } = repository(kind, {
    id,
    updated: hub ? data.lastModified : data.pushed_at,
    revision: hub ? data.sha : null,
  })
  if (hub ? !revision : !updated) throw Error()
  return { revision, updated, error: null }
}

function backoff(cooldown, host, headers) {
  const now = Date.now()
  const value = headers.get('retry-after')
  const retry = value && /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value)
  const reset = Number(headers.get('x-ratelimit-reset')) * 1000
  const until = Math.max(retry || 0, reset || 0)
  const capped = until > now ? Math.min(until, now + 24 * 60 * minute) : now + minute
  cooldown.set(host, Math.max(capped, cooldown.get(host) ?? 0))
}

function limited(cooldown, host) {
  const seconds = Math.max(1, Math.ceil((cooldown.get(host) - Date.now()) / 1000))
  return failure(`Rate limit reached. Retry in ${seconds}s.`)
}

async function request(url, row, { cooldown, send = fetch }) {
  const signal = AbortSignal.timeout(4500)
  try {
    const response = await send(url, {
      signal,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json', 'User-Agent': 'Gauge-revisions' },
    })
    signal.throwIfAborted()
    const { status, headers } = response
    const blocked =
      status === 429 ||
      (status === 403 && (headers.has('retry-after') || headers.get('x-ratelimit-remaining') === '0'))
    if (blocked || headers.get('x-ratelimit-remaining') === '0') backoff(cooldown, url.host, headers)
    if (!response.ok) {
      await response.body?.cancel()
      if (blocked) return limited(cooldown, url.host)
      return failure(`Repository unavailable (HTTP ${status}).`)
    }
    const result = await metadata(response, row)
    signal.throwIfAborted()
    return result
  } catch {
    return failure(signal.aborted ? 'Revision check timed out.' : 'Could not verify repository metadata.')
  }
}

function lookup(row, session) {
  const { cache, pending, cooldown } = session
  const key = keyFor(row)
  const entry = cache.get(key)
  const age = entry ? Date.now() - entry.time : Infinity
  if (age >= 0 && age < minute) return entry.result
  if (pending.has(key)) return pending.get(key)
  const url = endpoint(row)
  if (cooldown.get(url.host) > Date.now()) return limited(cooldown, url.host)
  if (pending.size >= 4) return failure('Several checks are running. Retry in a few seconds.')
  const job = request(url, row, session)
    .then((result) => {
      if (!result.error) {
        cache.delete(key)
        if (cache.size >= 100) cache.delete(cache.keys().next().value)
        cache.set(key, { time: Date.now(), result })
      }
      return result
    })
    .finally(() => pending.delete(key))
  pending.set(key, job)
  return job
}

export async function checkRevisions(input, { session = dashboard } = {}) {
  const items = input?.items
  if (!Array.isArray(items) || !items.length || items.length > 5)
    throw Error('Choose one to five repositories.')
  const rows = Array.from(items, (item) => repository(item?.kind, { id: item?.id }))
  const unique = new Map(rows.map((row) => [keyFor(row), row]))
  const results = new Map()
  // Two workers share one iterator. Preserve the original labels and order for the UI.
  const jobs = unique.entries()
  async function worker() {
    for (const [key, row] of jobs) results.set(key, await lookup(row, session))
  }
  await Promise.all([worker(), worker()])
  return {
    checkedAt: new Date(Date.now()).toISOString(),
    items: rows.map((row) => ({ id: row.id, kind: row.kind, ...results.get(keyFor(row)) })),
  }
}
