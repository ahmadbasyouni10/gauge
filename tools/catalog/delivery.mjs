import { createHash } from 'node:crypto'
import { check } from './network.mjs'
import { candidateHistory, repo, sha } from './signals.mjs'
import { candidateLine, marker, pendingTitle, validateState } from './history.mjs'

const digest = text => createHash('sha256').update(text).digest('hex')
const header = /^<!-- gauge-delivery:v1 ([a-f0-9]{40}) ([a-f0-9]{64}) -->$/
const queueStart = '\n\n## ' + pendingTitle + '\n\n'
export const pendingReview = state => Boolean(state?.pending.length || Object.keys(state?.changes ?? {}).length)
export const normalizedBody = issue => issue.body.replaceAll('\r\n', '\n')

// A new generation starts from the last committed state, even when a
// previously acknowledged change happens again with identical wording.
function tagged(body, base) {
  return marker + '\n<!-- gauge-delivery:v1 ' + base + ' ' + digest(body) + ' -->' + body.slice(marker.length)
}

function unpack(text) {
  const line = text.split('\n', 2)[1]
  if (!line?.startsWith('<!-- gauge-delivery:')) return { body: text }
  const match = header.exec(line)
  const body = text.replace('\n' + line, '')
  check(match && tagged(body, match[1]) === text, 'Unconfirmed catalog review body')
  return { body, base: match[1] }
}

export function message(previous, issue, notice) {
  const { active, body } = notice
  if (issue?.state === 'open' && active) {
    const text = normalizedBody(issue)
    const prior = unpack(text)
    if (prior.base && prior.body === body) return text
  }
  const base = previous.files?.['state.json'].sha
  return base ? tagged(body, base) : body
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

// The issue can reach GitHub even if the response or the subsequent branch
// write is lost. Only recover complete public pins from its pending section.
// The overflow list and unverified head hints never qualify.
function readPins(state, body) {
  const pending = new Map(state.pending.map(id => [id.toLowerCase(), id]))
  const pins = new Map()
  const section = body.split(queueStart)
  check(section.length <= 2, 'Ambiguous review queue')
  if (section.length === 1) return pins
  const seen = new Set()
  const rows = section[1].split('\n\n## ', 1)[0].split('\n')
  check(rows.length <= candidateHistory, 'Oversized review queue')
  for (const row of rows) {
    const [, id,, pin,, hint] = row.split('`')
    check(repo(id), 'Unexpected pending repository')
    const key = id.toLowerCase()
    check(!seen.has(key), 'Duplicate pending repository')
    seen.add(key)
    check((pin === undefined || sha(pin)) && (hint === undefined || sha(hint) && hint !== pin) &&
      row === '- ' + candidateLine(id, pin, hint), 'Invalid pending pin')
    if (!pin) {
      check(pending.get(key) === id && !state.pendingRevisions?.[id], 'Unconfirmed legacy review')
      continue
    }
    if (pending.has(key)) {
      check(pending.get(key) === id && state.pendingRevisions?.[id] === pin, 'Conflicting pending pin')
      continue
    }
    pins.set(id, pin)
  }
  return pins
}

export function reconcile(previous, issue) {
  const { state, files } = previous
  const receipt = state?.delivery
  if (receipt || pendingReview(state)) check(issue, 'Missing catalog review issue for pending changes')
  if (!issue) return { open: false }
  const text = normalizedBody(issue)
  const { base, body } = unpack(text)
  if (receipt) {
    check(receipt.issue === issue.number, 'Changed catalog review issue')
    if (receipt.digest === digest(text)) return { open: issue.state === 'open' }
  }
  if (base && files?.['state.json'].sha === base) return { pins: readPins(state, body), open: true }
  const outstanding = body.includes(queueStart) || body.includes('## Changes since review')
  check(!receipt && (!base || state && !outstanding), 'Review does not match the saved publication')
  // Older collectors kept no receipt. A closed issue alone cannot settle
  // their pending work. Show it once with its own generation.
  check(state || !outstanding, 'Missing source history for catalog review')
  return { open: pendingReview(state) || issue.state === 'open' }
}
