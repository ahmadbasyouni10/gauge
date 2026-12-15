import { summarize, validateTrials } from './coding-data.mjs'

const GB = 1e9

function artifact({ source, variant }) {
  const files = variant.files
  if (files?.length && files.every((f) => /^[a-f0-9]{64}$/i.test(f.sha256))) {
    return JSON.stringify(files.map((f) => [f.sha256.toLowerCase(), f.bytes]))
  }
  return JSON.stringify([
    source.local ? 'local' : 'hub',
    source.id,
    source.revision,
    variant.name,
    variant.bytes,
    files?.map((f) => f.path),
  ])
}

// A filename stem groups related trials. Only the artifact key can suppress a duplicate.
function familyName({ source, variant }) {
  const stem = variant.name.split('/').pop()
  const quant = variant.quant?.toUpperCase()
  if (!quant || quant === 'UNKNOWN' || !stem.toUpperCase().endsWith(quant)) return stem
  const base = stem.slice(0, -quant.length).replace(/[-_.]+$/, '')
  return (
    base ||
    source.id
      .split('/')
      .pop()
      .replace(/[-_.]gguf$/i, '') ||
    source.id
  )
}

function inventory(rows) {
  const candidates = new Map()
  let excluded = 0,
    review = 0
  for (const row of rows) {
    if (row.status === 'excluded') {
      excluded++
      continue
    }
    const { source, variant } = row
    if (
      row.status !== 'candidate' ||
      !Number.isSafeInteger(variant.bytes) ||
      variant.bytes <= 0 ||
      !Number.isFinite(row.estimate) ||
      row.estimate <= 0 ||
      row.placement === 'Check'
    ) {
      review++
      continue
    }
    const key = artifact(row)
    if (candidates.has(key) && (!source.local || candidates.get(key).row.source.local)) continue
    const family = familyName(row)
    const group = family.toLowerCase()
    const quant = variant.quant?.toUpperCase() || 'UNKNOWN'
    const format = JSON.stringify([group, quant])
    const bytes = source.local ? 0 : variant.bytes
    candidates.set(key, { row, key, family, group, format, quant, bytes })
  }
  const ranked = [...candidates.values()].sort((a, b) => Number(a.bytes > 0) - Number(b.bytes > 0))
  return { ranked, excluded, review }
}

function trialReason(candidate, baseline, index) {
  if (!index) return candidate.bytes ? 'First trial' : 'Local baseline'
  if (candidate === baseline) return 'Different model family'
  if (baseline.quant === 'UNKNOWN' || candidate.quant === 'UNKNOWN') return 'Compare another file'
  return 'Compare with ' + baseline.quant
}

export function planTrials(rows, { limit = 3, downloadGB = Infinity } = {}) {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 0 ||
    !(downloadGB === Infinity || (Number.isFinite(downloadGB) && downloadGB >= 0))
  )
    throw new RangeError('Check the trial count and total download budget.')

  const { ranked, excluded, review } = inventory(rows)
  const affordable = (bytes) => Number.isSafeInteger(bytes) && bytes / GB <= downloadGB
  const cheapest = ranked.toSorted((a, b) => a.bytes - b.bytes)
  const selected = new Map()
  const counts = new Map()
  let spent = 0
  function reserve(candidate) {
    spent += candidate.bytes
    selected.set(candidate.format, candidate)
    counts.set(candidate.group, (counts.get(candidate.group) ?? 0) + 1)
  }
  // Reserve the least expensive way to cover the most families, then fill spare slots
  // with distinct formats. A large first download must not crowd out a comparison.
  for (const candidate of cheapest) {
    if (selected.size === limit || !affordable(spent + candidate.bytes)) break
    if (!counts.has(candidate.group)) reserve(candidate)
  }
  for (const candidate of cheapest) {
    if (selected.size === limit || !affordable(spent + candidate.bytes)) break
    if (!selected.has(candidate.format)) reserve(candidate)
  }

  // Restore planner preferences whenever a swap preserves coverage and budget.
  const locked = new Set()
  for (const candidate of ranked) {
    if (locked.size === selected.size) break
    const same = selected.get(candidate.format)
    if (same && locked.has(same)) continue
    let replace = same
    if (!replace) {
      for (const previous of selected.values()) {
        if (locked.has(previous)) continue
        const losesFamily = previous.group !== candidate.group && counts.get(previous.group) === 1
        if (losesFamily && counts.has(candidate.group)) continue
        if (!replace || previous.bytes > replace.bytes) replace = previous
      }
    }
    if (!replace || !affordable(spent - replace.bytes + candidate.bytes)) continue
    spent -= replace.bytes
    selected.delete(replace.format)
    const remaining = counts.get(replace.group) - 1
    if (remaining) counts.set(replace.group, remaining)
    else counts.delete(replace.group)
    reserve(candidate)
    locked.add(candidate)
  }
  const first = new Map()
  const alternatives = []
  for (const candidate of locked) {
    if (first.has(candidate.group)) alternatives.push(candidate)
    else first.set(candidate.group, candidate)
  }
  const picks = [...first.values(), ...alternatives].map((candidate, i) => {
    const { row, key, family, group, bytes } = candidate
    const reason = trialReason(candidate, first.get(group), i)
    return { row, key, family, reason, downloadGB: bytes / GB }
  })
  return { picks, downloadGB: spent / GB, eligible: ranked.length, excluded, review }
}

function dominates(a, b) {
  return (
    a.reliable >= b.reliable &&
    a.wall <= b.wall &&
    a.output <= b.output &&
    (a.reliable > b.reliable || a.wall < b.wall || a.output < b.output)
  )
}

export function pareto(report, taskId = 'all', round = 0) {
  validateTrials(report)
  if (
    (taskId !== 'all' && !report.tasks.some((task) => task.id === taskId)) ||
    !Number.isSafeInteger(round) ||
    round < 0 ||
    round > report.rounds
  )
    throw new RangeError('Choose a task and round from this report.')
  const rows = summarize(report, taskId, round)
  if (rows.some((row) => !row.complete))
    return { frontier: [], reason: 'Complete the same tasks and rounds for every pairing.' }
  const best = Math.max(...rows.map((row) => row.solved))
  if (!best) return { frontier: [], reason: 'No pairing solved a task.' }
  const tied = rows.filter((row) => row.solved === best)
  const frontier = tied.filter((row) => !tied.some((other) => dominates(other, row)))
  return { frontier, reason: 'Most solves, then consistent passes, elapsed time and output tokens.' }
}
