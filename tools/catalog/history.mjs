import { check } from './network.mjs'
import { candidateHistory, cliWatch, comparableRelease, dailyCandidates, popularity, publication,
  releaseID, repo, sha, treeURL, trendingLimit } from './signals.mjs'

export const activityLimit = 768 * 1024
export const stateLimit = 256 * 1024
const keyed = ids => new Map(ids?.map(id => [id.toLowerCase(), id]))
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
  if (type === 'release') return value === 'No stable release' || releaseID(value) !== undefined
  return (type === 'weights' || type === 'family') && sha(value)
}

export function validateState(data) {
  const fields = ['schema', 'last', 'changes', 'seen', 'pending']
  for (const key of ['pendingRevisions', 'releaseDates', 'delivery']) {
    if (record(data) && Object.hasOwn(data, key)) fields.push(key)
  }
  check(exact(data, fields) && data.schema === 1 &&
    record(data.last) && record(data.changes) &&
    Object.entries(data.last).every(observation) && Object.entries(data.changes).every(observation) &&
    Object.keys(data.changes).every(key => Object.hasOwn(data.last, key)) &&
    Array.isArray(data.seen) && data.seen.length <= candidateHistory && data.seen.every(repo) &&
    Array.isArray(data.pending) && data.pending.length <= candidateHistory && data.pending.every(repo) &&
    Buffer.byteLength(wire(data)) <= stateLimit, 'Invalid source history')
  if (Object.hasOwn(data, 'delivery')) {
    const d = data.delivery
    check(exact(d, ['issue', 'digest']) && Number.isSafeInteger(d.issue) && d.issue > 0 &&
      typeof d.digest === 'string' && /^[0-9a-f]{64}$/.test(d.digest), 'Invalid review delivery')
  }
  // Older runs retained only the tag and ID. Never infer a date from either.
  if (Object.hasOwn(data, 'releaseDates')) {
    check(record(data.releaseDates) && Object.entries(data.releaseDates).every(([key, at]) =>
      cliWatch(key) && comparableRelease(key, data.last[key]) && publication(at)), 'Invalid CLI publication date')
  }
  // Older queues recorded repository names alone. Never fill gaps with today's head.
  if (Object.hasOwn(data, 'pendingRevisions')) {
    check(record(data.pendingRevisions) && keyed(data.pending).size === data.pending.length,
      'Invalid candidate history')
    for (const [id, revision] of Object.entries(data.pendingRevisions)) {
      check(data.pending.includes(id), 'Revision without a pending repository')
      treeURL(id, revision)
    }
  }
}

export const marker = '<!-- gauge-catalog-watch-v1 -->'
export const pendingTitle = 'New GGUF repositories for review'
const overflowTitle = 'GGUF review queue full. These candidates could not be saved'
const code = (s) => '`' + s + '`'

export function candidateLine(id, revision, head) {
  if (!revision) return code(id) + ' · Revision not recorded'
  const hint = head ? ' · Hub also lists ' + code(head) + ' (files not checked)' : ''
  return code(id) + ' [' + code(revision) + '](' + treeURL(id, revision) + ')' + hint
}

// Always retain the complete named queue and overflow. Only source details
// repeated in the run log may be shortened to leave room for the receipt.
export function fitBody(body, limit) {
  if (body.length <= limit) return body
  const more = '\n\nSee the full list in the workflow log.'
  const start = [pendingTitle, overflowTitle].reduce((at, title) => {
    const pos = body.indexOf('\n\n## ' + title + '\n\n')
    return pos === -1 ? at : Math.min(pos, at)
  }, body.length)
  const rest = body.slice(start)
  const details = body.slice(0, start)
  const end = details.lastIndexOf('\n', limit - rest.length - more.length)
  check(end > marker.length && end + more.length + rest.length <= limit,
    'Catalog review exceeds the issue size limit')
  return details.slice(0, end).trimEnd() + more + rest
}

export function review(previous, report, open) {
  if (previous) validateState(previous)
  const last = {}
  const releaseDates = {}
  const changes = {}
  const changed = []
  for (const key of Object.keys(report.watches).sort()) {
    const { value, label, published } = report.watches[key]
    const before = comparableRelease(key, previous?.last[key])
    // An outage cannot wipe the last good comparison, or acknowledge a pending change.
    if (!(value ?? before)) continue
    last[key] = value ?? before
    const at = value ? published : previous?.releaseDates?.[key]
    if (at) releaseDates[key] = at
    const baseline = (open && comparableRelease(key, previous?.changes[key])) || before
    if (baseline && baseline !== last[key]) {
      changes[key] = baseline
      changed.push(label + ' changed from ' + baseline + ' to ' + last[key])
    }
  }
  const seen = keyed(previous?.seen)
  // An item can wait for review longer than the rolling discovery history.
  // Keep newly acknowledged names ahead of older, already reviewed ones.
  if (!open) for (const id of previous?.pending ?? []) {
    seen.delete(id.toLowerCase())
    seen.set(id.toLowerCase(), id)
  }
  const pending = keyed(open ? previous?.pending : [])
  const indexed = keyed(report.indexed)
  // A search result can annotate a saved pin for this run only.
  const { pendingHeads = {} } = report
  check(record(pendingHeads) && Object.keys(pendingHeads).length <= trendingLimit &&
    Object.entries(pendingHeads).every(([id, head]) => sha(head) &&
      Object.hasOwn(previous?.pendingRevisions ?? {}, id) && head !== previous.pendingRevisions[id]),
    'Invalid pending repository observation')
  for (const key of indexed.keys()) pending.delete(key)
  const revisions = {}
  for (const id of pending.values()) {
    const revision = previous.pendingRevisions?.[id]
    if (revision) revisions[id] = revision
  }
  check(Array.isArray(report.candidates) && report.candidates.length <= dailyCandidates &&
    report.candidates.every(repo) && keyed(report.candidates).size === report.candidates.length &&
    (!Object.hasOwn(report, 'candidateRevisions') || exact(report.candidateRevisions, report.candidates)),
    'Invalid discovery candidates')
  const overflow = []
  for (const id of report.candidates) {
    const key = id.toLowerCase()
    if (indexed.has(key) || seen.has(key) || pending.has(key)) continue
    if (report.candidateRevisions) revisions[id] = report.candidateRevisions[id]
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
  if (Object.keys(releaseDates).length) state.releaseDates = releaseDates
  const pins = state.pending.filter(id => Object.hasOwn(revisions, id))
  if (pins.length) state.pendingRevisions = Object.fromEntries(pins.map(id => [id, revisions[id]]))
  validateState(state)

  const candidate = id => candidateLine(id, revisions[id], pendingHeads[id])
  function section(title, items, format = code) {
    if (!items.length) return ''
    return '\n\n## ' + title + '\n\n' + items.map(item => '- ' + format(item)).join('\n')
  }
  const details = section('Sources that need a check', report.issues) + section('Changes since review', changed)
  // Today's log lists every failure and change, but only today's candidates.
  // Leave room for the whole pending queue before shortening the logged details.
  const queue = section(pendingTitle, state.pending, candidate) +
    section(overflowTitle, overflow, candidate)
  const active = Boolean(details || queue)
  const intro = active
    ? ['The daily check leaves the reviewed index and runtime pins untouched.',
      'Please review the changes below and close this issue to acknowledge them. Use comments for notes.']
    : ['The current checks passed. No outstanding changes remain.']
  const body = fitBody([marker, ...intro].join('\n') + details + queue, 60_000)
  return { state, active, body, changed }
}
