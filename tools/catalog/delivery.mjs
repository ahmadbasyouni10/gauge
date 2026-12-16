import { createHash } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { check, Problem } from './network.mjs'
import { sha } from './signals.mjs'
import { candidateLine, fitBody, marker, pendingTitle, stateLimit, validateState, wire } from './history.mjs'

const digest = text => createHash('sha256').update(text).digest('hex')
const header = /^<!-- gauge-delivery:v1 ([a-f0-9]{40}) ([a-f0-9]{64}) ([A-Za-z0-9+/.=]+) -->$/
const queueStart = '\n\n## ' + pendingTitle + '\n\n'
const sections = ['last', 'changes', 'seen', 'pending', 'pendingRevisions', 'releaseDates']
export const pendingReview = state => Boolean(state?.pending.length || Object.keys(state?.changes ?? {}).length)
export const normalizedBody = issue => issue.body.replaceAll('\r\n', '\n')

// Publish the review before marking anything as seen. A dropped reply or
// failed Git write then leaves a recoverable checkpoint in the issue itself.
// Use one dictionary per section. A single 32 KiB window can discard the
// release comparisons when a full queue follows them in the saved JSON.
function checkpoint(previous, state) {
  return sections.map(key => {
    if (!Object.hasOwn(state, key)) return ''
    const dictionary = Buffer.from(wire(previous[key] ?? null))
    return deflateRawSync(wire(state[key]), { dictionary }).toString('base64')
  }).join('.')
}

function readCheckpoint(previous, data) {
  const fields = data.split('.')
  check(fields.length === sections.length, 'Unexpected catalog checkpoint sections')
  const state = { schema: 1 }
  let remaining = stateLimit
  try {
    for (const [index, value] of fields.entries()) {
      if (!value) continue
      const key = sections[index]
      const dictionary = Buffer.from(wire(previous[key] ?? null))
      const bytes = inflateRawSync(Buffer.from(value, 'base64'), { dictionary, maxOutputLength: remaining })
      remaining -= bytes.length
      state[key] = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    }
  } catch {
    throw new Problem('Invalid catalog review checkpoint')
  }
  validateState(state)
  return state
}

function tagged(body, base, data) {
  const hash = digest([base, data, body].join('\n'))
  return marker + '\n<!-- gauge-delivery:v1 ' + base + ' ' + hash + ' ' + data + ' -->' + body.slice(marker.length)
}

function unpack(text) {
  const line = text.split('\n', 2)[1]
  if (!line?.startsWith('<!-- gauge-delivery:')) return { body: text }
  const match = header.exec(line)
  const body = text.replace('\n' + line, '')
  check(match && tagged(body, match[1], match[3]) === text, 'Unconfirmed catalog review body')
  return { body, base: match[1], data: match[3] }
}

export function message(previous, issue, notice) {
  const { active, body, state } = notice
  if (issue?.state === 'open' && active) {
    const text = normalizedBody(issue)
    const prior = unpack(text)
    if (prior.base && prior.body === body) return text
  }
  const base = previous.files?.['state.json'].sha
  if (!base) return body
  const data = checkpoint(previous.state, state)
  const overhead = tagged(marker, base, data).length - marker.length
  return tagged(fitBody(body, 65_536 - overhead), base, data)
}

export function delivered(previous, issue, notice, saveReceipt) {
  const state = notice.state
  if (!issue) return state
  // A temporary warning can wait to bind its number until the next sample.
  // A pending pin or a prior receipt always needs confirmation.
  if (!saveReceipt && !previous.state?.delivery && !pendingReview(state) && notice.active) return state
  const delivery = { issue: issue.number, digest: digest(normalizedBody(issue)) }
  const next = { ...state, delivery }
  validateState(next)
  return next
}

// Only the exact public queue can be recovered. Never turn the overflow
// list or a more recent, unverified head hint into a pin.
function resume(previous, { body, data }) {
  const state = readCheckpoint(previous, data)
  const section = body.split(queueStart)
  check(section.length <= 2, 'Ambiguous review queue')
  const rows = section.length === 1 ? [] : section[1].split('\n\n## ', 1)[0].split('\n')
  check(rows.length === state.pending.length, 'Incomplete pending queue')
  for (const [index, id] of state.pending.entries()) {
    const pin = state.pendingRevisions?.[id]
    const row = rows[index]
    const hint = row.split('`')[5]
    check((hint === undefined || sha(hint) && hint !== pin) &&
      row === '- ' + candidateLine(id, pin, hint), 'Invalid pending pin')
    if (!pin) check(previous.pending.includes(id) && !previous.pendingRevisions?.[id], 'Unconfirmed legacy review')
  }
  return state
}

// A list and an individual issue can come from different caches. Neither
// may erase an uncommitted update seen on the other route.
export function verifyListing(previous, listed, issue) {
  const text = normalizedBody(listed)
  const direct = normalizedBody(issue)
  if (text === direct) return
  const { base } = unpack(text)
  if (base && base === previous.files?.['state.json'].sha)
    check(digest(text) === previous.state.delivery?.digest, 'Inconsistent catalog review responses')
}

export function reconcile(previous, issue) {
  const { state, files } = previous
  const receipt = state?.delivery
  if (receipt || pendingReview(state)) check(issue, 'Missing catalog review issue for pending changes')
  if (!issue) return { state, open: false }
  const text = normalizedBody(issue)
  const packet = unpack(text)
  const { base, body } = packet
  if (receipt) {
    check(receipt.issue === issue.number, 'Changed catalog review issue')
    if (receipt.digest === digest(text)) return { state, open: issue.state === 'open' }
  }
  if (base && files?.['state.json'].sha === base) return { state: resume(state, packet), open: true }
  const outstanding = body.includes(queueStart) || body.includes('## Changes since review')
  check(!receipt && (!base || state && !outstanding), 'Review does not match the saved publication')
  // Older collectors kept no receipt. A closed issue alone cannot settle
  // their pending work. Show it once with its own generation.
  check(state || !outstanding, 'Missing source history for catalog review')
  return { state, open: pendingReview(state) || issue.state === 'open' }
}
