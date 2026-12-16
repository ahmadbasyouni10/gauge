import { check } from './network.mjs'
import { comparableRelease, count, popularity, repo, sha, tag } from './signals.mjs'

export const activityLimit = 768 * 1024
export const stateLimit = 256 * 1024
const candidateHistory = 100
export const wire = (data) => JSON.stringify(data) + '\n'
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const exact = (value, keys) => record(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const ordered = (value) => Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))

function instant(time) {
  if (typeof time !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(time)) return false
  const canonical = time.length === 20 ? time.slice(0, -1) + '.000Z' : time
  return Number.isFinite(Date.parse(time)) && new Date(time).toISOString() === canonical
}
const measurements = (data) => record(data) && Object.entries(data).every(([id, n]) => repo(id) && popularity(n))
const any = ({ likes, stars }) => Object.keys(likes).length + Object.keys(stars).length > 0

export function validateActivity(data) {
  check(exact(data, ['schema', 'asOf', 'days']) && data.schema === 1 && instant(data.asOf) &&
    Array.isArray(data.days) && data.days.length > 0 && data.days.length <= 35, 'Invalid activity history')
  let last = ''
  for (const row of data.days) {
    check(exact(row, ['day', 'likes', 'stars']) && typeof row.day === 'string' &&
      row.day >= '2000-01-01' && row.day > last &&
      instant(row.day + 'T00:00:00Z') && measurements(row.likes) && measurements(row.stars) && any(row),
      'Invalid daily observations')
    last = row.day
  }
  check(last === data.asOf.slice(0, 10), 'History date does not match the last observation')
  check(Buffer.byteLength(wire(data)) <= activityLimit, 'Activity history exceeds 768 KiB')
}

export function sample(previous, { likes, stars }, asOf) {
  check(instant(asOf) && measurements(likes) && measurements(stars), 'Invalid sample')
  if (previous) {
    validateActivity(previous)
    check(Date.parse(asOf) >= Date.parse(previous.asOf), 'Refusing to backdate observations')
  }
  if (!any({ likes, stars })) return previous
  const day = asOf.slice(0, 10)
  const days = previous?.days.slice() ?? []
  // A retry can supply missing counts, but only for the same actual UTC day.
  const same = days.at(-1)?.day === day ? days.pop() : null
  days.push({
    day, likes: ordered({ ...same?.likes, ...likes }), stars: ordered({ ...same?.stars, ...stars }),
  })
  const data = { schema: 1, asOf, days: days.slice(-35) }
  validateActivity(data)
  return data
}

function observation([key, value]) {
  const type = key.split('/')[0]
  const id = key.slice(type.length + 1)
  if (type === 'page') return /^[a-f0-9]{64}$/.test(id) && instant(value)
  if (!repo(id)) return false
  if (type === 'release') {
    if (value === 'No stable release') return true
    const parts = typeof value === 'string' && /^(.+) \(([1-9]\d{0,15})\)$/.exec(value)
    return parts && tag(parts[1]) && count(Number(parts[2]))
  }
  return (type === 'weights' || type === 'family') && sha(value)
}

export function validateState(data) {
  check(exact(data, ['schema', 'last', 'changes', 'seen', 'pending']) && data.schema === 1 &&
    record(data.last) && record(data.changes) &&
    Object.entries(data.last).every(observation) && Object.entries(data.changes).every(observation) &&
    Object.keys(data.changes).every(key => Object.hasOwn(data.last, key)) &&
    Array.isArray(data.seen) && data.seen.length <= candidateHistory && data.seen.every(repo) &&
    Array.isArray(data.pending) && data.pending.length <= candidateHistory && data.pending.every(repo) &&
    Buffer.byteLength(wire(data)) <= stateLimit, 'Invalid source history')
}

export const marker = '<!-- gauge-catalog-watch-v1 -->'
const code = (s) => '`' + s + '`'

export function review(previous, report, open) {
  if (previous) validateState(previous)
  const last = {}
  const changes = {}
  const changed = []
  for (const key of Object.keys(report.watches).sort()) {
    const { value, label } = report.watches[key]
    const before = comparableRelease(key, previous?.last[key])
    // An outage cannot wipe the last good comparison, or acknowledge a pending change.
    if (!(value ?? before)) continue
    last[key] = value ?? before
    const baseline = (open && comparableRelease(key, previous?.changes[key])) || before
    if (baseline && baseline !== last[key]) {
      changes[key] = baseline
      changed.push(label + ' changed from ' + baseline + ' to ' + last[key])
    }
  }
  const keyed = ids => new Map(ids?.map(id => [id.toLowerCase(), id]))
  const seen = keyed(previous?.seen)
  const pending = keyed(open ? previous?.pending : [])
  const indexed = keyed(report.indexed)
  for (const key of indexed.keys()) pending.delete(key)
  const overflow = []
  for (const id of report.candidates) {
    const key = id.toLowerCase()
    if (indexed.has(key) || seen.has(key) || pending.has(key)) continue
    // Do not evict an unacknowledged review or mark an unsaved candidate as seen.
    if (pending.size === candidateHistory) {
      overflow.push(id)
      continue
    }
    if (previous) pending.set(key, id)
    seen.set(key, id)
  }
  const state = { schema: 1, last, changes, seen: [...seen.values()].slice(-candidateHistory),
    pending: [...pending.values()] }
  validateState(state)

  function section(title, items) {
    if (!items.length) return ''
    return '\n\n## ' + title + '\n\n' + items.map(item => '- ' + code(item)).join('\n')
  }
  const details = section('Sources that need a check', report.issues) + section('Changes since review', changed)
  // Today's log lists every failure and change, but only today's candidates.
  // Leave room for the whole pending queue before shortening the logged details.
  const queue = section('New GGUF repositories for review', state.pending) +
    section('GGUF review queue full. These candidates could not be saved', overflow)
  const active = Boolean(details || queue)
  const intro = active
    ? ['The daily check leaves the reviewed index and runtime pins untouched.',
      'Please review the changes below and close this issue to acknowledge them. Use comments for notes.']
    : ['The current checks passed. No outstanding changes remain.']
  let body = [marker, ...intro].join('\n') + details
  if (body.length + queue.length > 60_000) {
    const more = '\n\nSee the full list in the workflow log.'
    body = body.slice(0, body.lastIndexOf('\n', 60_000 - queue.length - more.length)) + more
  }
  return { state, active, body: body + queue, changed }
}
