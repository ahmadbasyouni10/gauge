import type { Comparison, Pairing } from './coding-types.js'
import type { Reports } from './rigs.js'
import type { ChatLevel, Choices, Level, Machine, Run, Setup, Task } from './types.js'
import { findGpu, time } from './format.js'
import { comparableApps, sameApps } from './matching.js'
export { appStatus, sameApps } from './matching.js'
import { changes, isChat, question, sampleWarning, tests, testTitle } from './prediction.js'

export interface Link { title: string, url: string }
export interface Family {
  source: string
  released: string | null
  license: string
  terms: string
  purpose: string
  tools: string
  caveat: string
  links: Link[]
}
export interface Tool {
  id: string
  kind: 'harness' | 'runtime' | 'bundle' | 'benchmark'
  name: string
  repo: string | null
  summary: string
  local: string
  caveat: string
  links: Link[]
}
export interface Entry {
  setup: Setup
  publisherCheckedAt?: number
  answer: Run | null
  focused?: Run
  ruledOut: boolean
  taskRunIds?: Record<string,string>
  taskRuns?: Run[]
}
interface Change { from: number, to: number }
interface Week { since: string, through: string, changes: Record<string,Change> }
interface Observed { first: string, through: string }
export interface Index {
  machine: Machine
  choices: Choices
  cache: { checkedAt: number | null, revision: string | null, activityCurrent: boolean }
  catalogDate: string
  families: { asOf: string, families: Family[] }
  directory: { asOf: string, tools: Tool[] }
  trends: { captures: number, first?: string | null, through: string | null, since: string | null,
    observed?: Record<'likes'|'stars', Record<string,Observed>>,
    likes: Record<string, Change>, stars: Record<string, Change>,
    earlierLikes?: Week, earlierStars?: Week }
  rows: Entry[]
  rigs: Reports
  coding: Comparison | null
}

export const sections = { models:'Models', harness:'Coding tools', runtime:'Engines', benchmark:'Benchmarks', rigs:'Rigs like yours' }
export type Section = keyof typeof sections
export const views = { personal:'Passed', top:'Fastest', hot:'Popular', new:'New', all:'All files' }
export type Browse = keyof typeof views

interface Use { label: string, check?: string, level?: Task, inChat?: ChatLevel }
export const purposes: Record<string, Use> = {
  chat:{label:'Chat'},
  code:{label:'Code repairs'},
  json:{label:tests.json.title, check:'Extract JSON', level:'json', inChat:'quick'},
  tools:{label:tests.tools.title, check:'Call a tool', level:'tools', inChat:'standard'},
  math:{label:tests.math.title, check:'Calculate totals', level:'math', inChat:'standard'},
  recall:{label:tests.recall.title, check:'Find two records', level:'recall', inChat:'deep'},
}
export const purpose = (id: string): Use => purposes[id] ?? purposes.chat!
export interface Filters {
  section: Section
  view: Browse
  job: string
  search: string
}

export function checkIndexTask(index: Index, choices: Choices) {
  if (index.choices.level!==choices.level) {
    throw new Error(`The index used a different test. Your selection is ${testTitle(choices.level)}.`)
  }
}

export function day(value: string | number): string {
  return new Date(value).toLocaleDateString('en-GB', {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'})
}

export function publisherTime(value: string | number, brief = false) {
  const date = new Date(value)
  const local = time(value,brief)
  if (!Number.isFinite(date.getTime())) return local
  const zone = new Intl.DateTimeFormat('en-GB',{timeZoneName:'shortOffset'})
    .formatToParts(date).find(p=>p.type==='timeZoneName')?.value
  return zone ? local+'\u00a0'+zone : local
}

// The sheet and the file mark use the same frozen reading. A missing
// reading differs from a valid one consumed entirely by the reserve.
export function memoryBudget(m: Machine, s: Setup) {
  function budget(pool: 'GPU'|'RAM'|'shared', need: number, reserve: number, free?: number|null, total?: number|null) {
    const known = !m.unavailable && free != null && free >= 0 && total != null && total > 0 && free <= total
    return {pool,need,room:known ? Math.max(0,free-reserve) : null,
      short:known ? Math.max(0,need+reserve-free) : null,tooSmall:known && need+reserve>total}
  }
  const host = budget(m.unified?'shared':'RAM',s.ramNeeded,s.reserveRam,
    s.blocked==='memoryUnknown' ? null : m.ramAvailable,m.ramTotal)
  const gpu = s.blocked==='gpuUnknown' ? undefined : findGpu(m,s)
  const graphics = !m.unified && s.gpuNeeded > 0 ? budget('GPU',s.gpuNeeded,s.reserveGpu,gpu?.free,gpu?.total) : null
  return {host, pools:graphics ? [graphics,host] : [host], mark:graphics && s.blocked!=='memory' ? graphics : host}
}

export const age = (value: string, reference = Date.now()) => reference - Date.parse(value)
export const days = 86_400_000
export const olderIndex = (date: string) => age(date)>30*days
const utcDay = (time: number) => Math.floor(time/days)*days

// Count today as one of 90 UTC dates. A later download of the same index
// cannot extend either the review date or the life of a release.
export function releaseWindow(index: Index, now = Date.now()) {
  const reviewed = Date.parse(index.families.asOf)
  const today = utcDay(now)
  return {from:today-89*days, through:Math.min(now,reviewed), reviewed, today}
}

// A daily snapshot may still be due today. Keep yesterday’s week usable
// without calling anything older current, even if it was downloaded today.
export function olderWeek(through: string | null) {
  return !!through && Date.parse(through) < utcDay(Date.now())-days
}

function utcDate(value: string | null): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && age(value)>=0 &&
    new Date(value).toISOString().slice(0,10)===value
}

// A day with just one provider, or just one tool, says nothing about the
// first or last counts available for another section.
export function observedPeriod(trends: Index['trends'], metric: 'likes'|'stars', ids: (string|null)[]) {
  const periods = trends.observed?.[metric]
  if (!periods) return {first:trends.captures===1 ? trends.through : trends.first, through:trends.through}
  let first: string | null = null
  let through: string | null = null
  for (const id of ids) {
    const period = id && Object.hasOwn(periods,id) && periods[id]
    if (!period) continue
    if (!first || period.first<first) first = period.first
    if (!through || period.through>through) through = period.through
  }
  return {first,through}
}

// The two providers can be missing on different days. Use one window per
// metric, including flat or falling counts. Never fill in individual rows.
export function weekFor(trends: Index['trends'], metric: 'likes'|'stars'): Week | undefined {
  const {since,through} = trends
  if (!utcDate(through)) return
  const changes = trends[metric]
  if (Object.keys(changes).length) {
    if (utcDate(since) && age(since,Date.parse(through))===7*days) return {since,through,changes}
    return
  }
  const prior = metric==='likes' ? trends.earlierLikes : trends.earlierStars
  if (prior && utcDate(prior.since) && utcDate(prior.through) && prior.through<through &&
    age(prior.since,Date.parse(prior.through))===7*days && Object.keys(prior.changes).length) return prior
}

export function trend(change?: Change) {
  return change ? change.to - change.from : 0
}

export function matches(r: Entry, pair: Pairing) {
  const m = r.setup.model
  return m.id === pair.modelId && m.quant === pair.quant &&
    m.files.map(f => f.sha256).join('.') === pair.identity
}

export function pairs(index: Index, entry: Entry): Pairing[] {
  const code = index.coding
  if (!code) return []
  return code.advice.order.map(i => code.report.study.rows[i]).filter((p): p is Pairing =>
    p !== undefined && matches(entry,p))
}

// A deeper chat failure can remain decisive after a shorter retest.
// Never assume setup.last supplies an answer without an explicit reference.
export function answerFor(row: Entry, check?: string): Run | null {
  if (!check) return row.answer?.checkLevel && isChat(row.answer.checkLevel) ? row.answer : null
  const id = row.taskRunIds?.[check]
  const trial = id === undefined ? row.answer :
    row.setup.last?.id === id ? row.setup.last : row.taskRuns?.find(r => r.id === id)
  return trial?.checkLevel && isChat(trial.checkLevel) && trial.verdict && trial.verdict.grade !== 'ungraded' &&
    trial.checks.some(c => c.name === check) ? trial : null
}

// A chat question is a clue only until this file has its own task test.
// In particular, a newer Quick result cannot clear a failed JSON test.
export function trialFor(row: Entry, level: Level): Run | null {
  if (isChat(level)) return answerFor(row)
  return row.focused?.checkLevel === level ? row.focused : answerFor(row,purpose(level).check)
}

// Only the planner can mark last as a comparable writing sample. Without
// that mark it may be a different setup, or even a different test method.
export function separateWriting({setup}: Entry, trial: Run | null): Run | null {
  const {timing,last} = setup
  return timing && trial && last && last.id !== trial.id ? last : null
}

export function recheckSpeed({setup}: Entry, trial: Run | null) {
  return !setup.timing && trial?.verdict?.reason === 'verySlow'
}

export function tooSlow(row: Entry, trial: Run | null) {
  // An old slow result still warrants a retest and cannot rank in Top.
  // Only the planner's matching sample can rule out a file for this setup.
  return row.setup.timing === 'tooSlow' ||
    (trial?.verdict?.reason === 'verySlow' && !separateWriting(row,trial))
}

export function hasFocused(data: Index, level: Level) {
  return !isChat(level) && data.rows.some(r=>r.focused?.checkLevel === level)
}

export function skipped(row: Entry, level: Level) {
  const {inChat,check} = purpose(level)
  const a = answerFor(row)
  return inChat && check && a?.verdict?.reason === 'failed' && a.verdict.expected >= tests[inChat].count &&
    a.checks.length < a.verdict.expected && !a.checks.some(c=>c.name === check) && !row.taskRunIds?.[check]
}

export function success(row: Entry, job: string, level: Level) {
  const {check,level:task} = purpose(job)
  if (!isChat(level) && level !== task) return false
  const a = trialFor(row,task ?? level)
  if (!a?.checkLevel || !a.verdict || a.verdict.grade === 'ungraded') return false
  if (a.environment?.status === 'device') return false
  if (row.setup.timing === 'tooSlow') return false
  if (check && isChat(a.checkLevel)) return a.checks.some(c => c.name === check && c.passed)
  // Correct answers survive a slow sample. Its original verdict stays on
  // that test, even if another matching writing sample clears the limit.
  if (row.ruledOut || (a.verdict.grade === 'cooked' && a.verdict.reason !== 'verySlow') ||
      a.verdict.passed !== a.verdict.expected || a.checks.length !== a.verdict.expected || a.checks.some(c=>!c.passed)) return false
  if (!task) return a.verdict.expected >= tests[level].count
  return a.verdict.expected === tests[task].count
}

export function reviewLevel(data: Index, row: Entry): Level {
  const level = data.choices.level
  if (!isChat(level)) return level
  const prior = answerFor(row)
  if (prior?.checkLevel && prior.verdict?.grade === 'cooked' &&
      (prior.verdict.reason === 'failed' || row.setup.timing === 'tooSlow') &&
      tests[prior.checkLevel].count > tests[level].count) return prior.checkLevel
  return level
}

function comparable(row: Entry, a: Run | null): a is Run {
  return !!a?.checkLevel && !!a.verdict && a.verdict.grade !== 'ungraded' && !!a.checks.length &&
    !sampleWarning(a) && !changes(row.setup,a).length
}

export function answerComparison(selected: Entry, variants: Entry[], level: Level = 'quick'): string {
  const a = trialFor(selected,level)
  if (!comparable(selected,a)) return ''
  const check = a.checkLevel && isChat(a.checkLevel) ? purpose(level).check : undefined
  const runs = variants.flatMap(v => {
    const b = trialFor(v,level)
    return comparable(v,b) ? [b] : []
  }).filter(b =>
    a.checkLevel === b.checkLevel && a.build === b.build && a.context === b.context &&
    a.cpu === b.cpu && a.gpu === b.gpu && a.backend === b.backend && a.threads === b.threads &&
    a.layers === b.layers && a.cpuExperts === b.cpuExperts && a.cache === b.cache &&
    a.prompt === b.prompt && a.repeats === b.repeats && comparableApps(a,b) &&
    a.checks.length === b.checks.length && a.checks.every((c,i) => c.name === b.checks[i]?.name))
  if (runs.length < 2) return ''
  const format = (items: string[]) => new Intl.ListFormat('en').format(items)
  const files = format(runs.map(r=>r.quant))
  const changed = a.checks.filter((c,i) => (!check || c.name === check) &&
    runs.some(r => c.passed !== r.checks[i]?.passed))
  const skipped = check ? 0 : a.verdict!.expected - a.checks.length
  const skip = skipped > 0 ? ` Each skipped ${skipped} of ${a.verdict!.expected} checks.` : ''
  const finding = changed.length ? `differed on ${format(changed.map(c=>`“${question(c.name)}”`))}` :
    check ? `had the same result on “${question(check)}”` :
    `had the same result on all ${a.checks.length} checks attempted`
  const scope = !a.environment ? ' These tests didn’t track open apps during the run or record driver versions.' :
    a.backend !== 'cpu' && a.environment.driver === null ? ' Graphics driver versions weren’t available.' : ''
  return `${files} ${finding}.${skip}${scope}`
}

export function eligible(index: Index, row: Entry, job: string, top: boolean) {
  if (job === 'code') {
    const c = index.coding
    if (!c) return false
    if (top) return pairs(index,row).some(p => p.solved > 0)
    const chosen = c.advice.pick === null ? undefined : c.report.study.rows[c.advice.pick]
    return !!chosen && matches(row,chosen) && chosen.solved > 0 && !c.blocked && c.advice.sameDriver
  }
  if (!success(row,job,index.choices.level)) return false
  if (top) {
    const level = purpose(job).level ?? index.choices.level
    const trial = trialFor(row,level)
    if (hasFocused(index,level) && trial?.checkLevel !== level) return false
    if (!comparable(row,trial) || !sameApps(index,trial) || tooSlow(row,trial)) return false
    const writing = separateWriting(row,trial)
    return !writing || (!sampleWarning(writing) && !changes(row.setup,writing).length && sameApps(index,writing))
  }
  return !row.setup.blocked
}

// A pasted filename identifies a possible match in the index. Only the native
// file check can say whether we have those bytes. Never open a supplied path.
function fileTerm(search: string) {
  const text = search.trim().toLowerCase().replace(/^(["'])(.*)\1$/, '$2')
  const path = text.includes('\\') || /^(?:[a-z]:\/|file:|[~.]?\/|\.\.\/)/.test(text)
  const name = path ? text.split(/[\\/]/).at(-1) ?? '' : text
  const digest = /^(?:sha256[-:])?([a-f0-9]{64})$/.exec(name)?.[1]
  return {path,name,digest}
}

export function localQuery(search: string) {
  const {name,path,digest} = fileTerm(search)
  // Even a partial blob name or a missing closing quote must stay local.
  return path || name.endsWith('.gguf') || !!digest || /(?:^|[\s/'"])sha256[-:]/.test(name)
}

function matchesName(model: Setup['model'], search: string, {name,digest}: ReturnType<typeof fileTerm>) {
  if (digest) return model.files.some(part => part.sha256 === digest)
  if (contains([model.title,model.source,model.repo,model.quant,model.architecture],search)) return true
  // Only match full part names or their stems. Searching Q8_0 must not label
  // an IQ3 model as Q8 just because its companion table uses that precision.
  return !!name && model.files.some(part =>
    [part.name,part.source,part.source.split('/').at(-1)!].some(file =>
      file.toLowerCase() === name || file.toLowerCase() === name+'.gguf'))
}

export function list(index: Index, filters: Filters) {
  const {view,job,search} = filters
  const gains = view==='hot' ? weekFor(index.trends,'likes')?.changes : undefined
  if (view==='hot' && !gains) return []
  const source = (r: Entry) => r.setup.model.source
  const releases = new Map(index.families.families.map(f => [f.source, f.released]))
  const rowDate = (r: Entry) => Date.parse(releases.get(source(r)) || '')
  const increase = (r: Entry) => trend(gains?.[source(r)])
  const {from,through} = releaseWindow(index)
  const term = fileTerm(search)
  const rows = index.rows.filter(r => {
    const m = r.setup.model
    if (!matchesName(m,search,term)) return false
    switch (view) {
      case 'all': return true
      case 'new': return rowDate(r) >= from && rowDate(r) <= through
      case 'hot': return increase(r) > 0
      default: return eligible(index,r,job,view === 'top')
    }
  })
  if (view === 'all') return rows.sort((a,b) => Number(b.setup.installed)-Number(a.setup.installed))
  if (view === 'top' && job === 'code' && index.coding) {
    const c = index.coding
    const rank = (r: Entry) => c.advice.order.findIndex(i => {
      const p = c.report.study.rows[i]
      return p && matches(r,p)
    })
    return rows.sort((a,b) => rank(a)-rank(b))
  }
  if (view === 'top') {
    const level = purpose(job).level ?? index.choices.level
    const speed = (r: Entry) => {
      const trial = trialFor(r,level)
      return (separateWriting(r,trial) ?? trial)?.decode ?? 0
    }
    return rows.sort((a,b) => speed(b)-speed(a))
  }
  if (view === 'hot' || view === 'new') {
    const distinct = new Map<string,Entry>()
    for (const row of rows) if (!distinct.has(source(row))) distinct.set(source(row),row)
    const key = view === 'hot' ? increase : rowDate
    return [...distinct.values()].sort((a,b) => key(b)-key(a))
  }
  if (view === 'personal' && hasFocused(index,index.choices.level)) {
    const focused = (r: Entry) => Number(r.focused?.checkLevel === index.choices.level)
    return rows.sort((a,b) => focused(b)-focused(a))
  }
  return rows
}

export function contains(values: string[], search: string) {
  const terms = search.toLowerCase().trim().split(/\s+/)
  const text = values.join(' ').toLowerCase()
  return terms.every(term => text.includes(term))
}

export function toolList(index: Index, {section, search, view}: Filters) {
  const gains = view==='hot' ? weekFor(index.trends,'stars')?.changes : undefined
  if (view==='hot' && !gains) return []
  const change = (t: Tool) => trend(gains?.[t.repo || ''])
  const tools = index.directory.tools.filter(t =>
    (t.kind === section || (section === 'harness' && t.kind === 'bundle')) &&
    contains([t.name,t.repo || '',t.summary],search))
  return view === 'hot' ? tools.filter(t => change(t)>0).sort((a,b) => change(b)-change(a)) : tools
}

export function importedSpeed(run: Run) {
  return run.method === 'llama-bench'
}

// Device names in imported reports can match without proving where they ran.
export function measurement(row: Entry) {
  if (row.answer || row.focused || row.taskRuns?.length) return 'local'
  if (row.setup.last) return importedSpeed(row.setup.last) ? 'imported' : 'local'
}

export function status(index: Index, tool: Tool) {
  const c = index.coding
  if (tool.id === 'llama-cpp') {
    if (c || index.rows.some(r => measurement(r) === 'local')) return 'Measured here'
    if (index.rows.some(({setup}) => setup.runtimeId && !setup.blocked && setup.runtimeBytes === 0)) return 'Runnable'
  }
  if (c && tool.kind === 'harness' && c.report.study.rows.some(p => p.client.id === tool.id)) {
    return 'Measured here'
  }
  return ''
}
