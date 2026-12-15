import type { Comparison, Pairing } from './coding-types.js'
import type { Reports } from './rigs.js'
import type { Choices, Level, Machine, Run, Setup } from './types.js'
import { findGpu } from './format.js'
import { changes, sampleWarning, tests } from './prediction.js'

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
  answer: Run | null
  ruledOut: boolean
  taskRunIds?: Record<string,string>
  taskRuns?: Run[]
}
interface Change { from: number, to: number }
export interface Index {
  machine: Machine
  choices: Choices
  cache: { checkedAt: number | null, revision: string | null, activityCurrent: boolean }
  catalogDate: string
  families: { asOf: string, families: Family[] }
  directory: { asOf: string, tools: Tool[] }
  trends: { captures: number, through: string | null, since: string | null,
    likes: Record<string, Change>, stars: Record<string, Change> }
  rows: Entry[]
  rigs: Reports
  coding: Comparison | null
}

export const sections = { models:'Models', harness:'Harnesses', runtime:'Runtimes', benchmark:'Benchmarks', rigs:'Rigs like yours' }
export type Section = keyof typeof sections
export const views = { personal:'For you', top:'Top', hot:'Hot', new:'New', all:'All files' }
export type Browse = keyof typeof views

interface Use { label: string, check?: string, level: Level }
export const purposes: Record<string, Use> = {
  chat:{label:'Chat', level:'quick'},
  code:{label:'Code repairs', level:'quick'},
  json:{label:'Extract JSON', check:'Extract JSON', level:'quick'},
  tools:{label:'Call a tool', check:'Call a tool', level:'standard'},
  math:{label:'Calculate totals', check:'Calculate totals', level:'standard'},
  recall:{label:'Find two records', check:'Find two records', level:'deep'},
}
export const purpose = (id: string): Use => purposes[id] ?? purposes.chat!
export interface Filters {
  section: Section
  view: Browse
  job: string
  search: string
}

export function day(value: string): string {
  return new Date(value).toLocaleDateString('en-GB', {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'})
}

export const age = (value: string, reference = Date.now()) => reference - Date.parse(value)
export const days = 86_400_000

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
  if (!check) return row.answer
  const id = row.taskRunIds?.[check]
  const trial = id === undefined ? row.answer :
    row.setup.last?.id === id ? row.setup.last : row.taskRuns?.find(r => r.id === id)
  return trial?.verdict && trial.verdict.grade !== 'ungraded' &&
    trial.checks.some(c => c.name === check) ? trial : null
}

export function success(row: Entry, job: string, level: Level) {
  const name = purpose(job).check
  const a = answerFor(row,name)
  if (!a?.verdict || a.verdict.grade === 'ungraded') return false
  if (name) return a.checks.some(c => c.name === name && c.passed)
  return !row.ruledOut && ['simmering','cooking'].includes(a.verdict.grade) &&
    a.verdict.expected >= tests[level].count
}

export function reviewLevel(data: Index, row: Entry): Level {
  const level = data.choices.level
  const prior = row.answer
  if (prior?.checkLevel && prior.verdict?.grade === 'cooked' &&
      tests[prior.checkLevel].count > tests[level].count) return prior.checkLevel
  return level
}

function sameSet(a: string[], b: string[]) {
  return a.length === b.length && new Set(a).size === a.length && a.every(app => b.includes(app))
}

type Conditions = Pick<Machine,'platform'|'arch'|'threads'|'cpu'|'apps'> & {driver: string | null | undefined}

function known(value?: string | null) {
  return !!value?.trim() && !/^(unknown|n\/a|none|unavailable|not available)$/i.test(value.trim())
}

function compareConditions(trial: Run, other: Conditions) {
  const e = trial.environment
  if (!e) return 'legacy'
  if (e.status !== 'stable') return e.status
  if (!known(e.platform) || e.platform !== other.platform || !known(e.arch) || e.arch !== other.arch ||
      !known(trial.cpu) || trial.cpu !== other.cpu || !e.threads || e.threads !== other.threads) return 'host'
  if (!sameSet(trial.apps,other.apps)) return 'different'
  if (trial.backend === 'cpu') return 'match'
  // Metal and Vulkan can omit the version on both sides. An ambiguous
  // adapter (undefined) or one missing version is never a match.
  if (e.driver === null && other.driver === null &&
      (trial.backend === 'metal' || trial.backend === 'vulkan')) return 'unreported'
  if (!known(e.driver) || !known(other.driver)) return 'driverUnknown'
  return e.driver === other.driver ? 'match' : 'driverChanged'
}

export function appStatus({machine}: Index, trial: Run) {
  if (machine.unavailable || !machine.appsKnown) return 'noScan'
  const driver = trial.backend === 'cpu' ? null : findGpu(machine,trial)?.driver
  return compareConditions(trial,{...machine,driver})
}

function matched(status: ReturnType<typeof appStatus>) {
  return status === 'match' || status === 'unreported'
}

export function sameApps(index: Index, trial: Run) {
  return matched(appStatus(index,trial))
}

function comparableApps(a: Run, b: Run) {
  // Older writing tests saved launch categories only. Keep their answer
  // checks separate from monitored tests and their speeds out of Top.
  if (!b.environment) return !a.environment && sameSet(a.apps,b.apps)
  return b.environment.status === 'stable' &&
    matched(compareConditions(a,{...b.environment,cpu:b.cpu,apps:b.apps}))
}

function comparable(row: Entry, a: Run | null): a is Run {
  return !!a?.checkLevel && !!a.verdict && a.verdict.grade !== 'ungraded' && !!a.checks.length &&
    !sampleWarning(a) && !changes(row.setup,a).length
}

export function answerComparison(selected: Entry, variants: Entry[], check?: string): string {
  const a = answerFor(selected,check)
  if (!comparable(selected,a)) return ''
  const runs = variants.flatMap(v => {
    const b = answerFor(v,check)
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
  const finding = changed.length ? `differed on ${format(changed.map(c=>`“${c.name}”`))}` :
    check ? `had the same result on “${check}”` :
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
    const trial = answerFor(row,purpose(job).check)
    return comparable(row,trial) && sameApps(index,trial)
  }
  return !row.setup.blocked
}

export function list(index: Index, filters: Filters) {
  const {view,job,search} = filters
  const source = (r: Entry) => r.setup.model.source
  const releases = new Map(index.families.families.map(f => [f.source, f.released]))
  const rowDate = (r: Entry) => Date.parse(releases.get(source(r)) || '')
  const increase = (r: Entry) => trend(index.trends.likes[source(r)])
  const newest = Date.parse(index.families.asOf)
  const rows = index.rows.filter(r => {
    const m = r.setup.model
    if (!contains([m.title,m.source,m.repo,m.quant,m.architecture],search)) return false
    switch (view) {
      case 'all': return true
      case 'new': return rowDate(r) <= newest && newest - rowDate(r) < 90 * days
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
    const speed = (r: Entry) => answerFor(r,purpose(job).check)?.decode ?? 0
    return rows.sort((a,b) => speed(b)-speed(a))
  }
  if (view === 'hot' || view === 'new') {
    const distinct = new Map<string,Entry>()
    for (const row of rows) if (!distinct.has(source(row))) distinct.set(source(row),row)
    const key = view === 'hot' ? increase : rowDate
    return [...distinct.values()].sort((a,b) => key(b)-key(a))
  }
  return rows
}

export function contains(values: string[], search: string) {
  const terms = search.toLowerCase().trim().split(/\s+/)
  const text = values.join(' ').toLowerCase()
  return terms.every(term => text.includes(term))
}

export function toolList(index: Index, {section, search, view}: Filters) {
  const change = (t: Tool) => trend(index.trends.stars[t.repo || ''])
  const tools = index.directory.tools.filter(t =>
    (t.kind === section || (section === 'harness' && t.kind === 'bundle')) &&
    contains([t.name,t.repo || '',t.summary],search))
  return view === 'hot' ? tools.filter(t => change(t)>0).sort((a,b) => change(b)-change(a)) : tools
}

export function status(index: Index, tool: Tool) {
  const c = index.coding
  if (tool.id === 'llama-cpp') {
    if (index.rows.some(r => r.setup.last) || c) return 'Measured here'
    if (index.rows.some(r => !r.setup.blocked && !r.setup.runtimeBytes)) return 'Runnable'
  }
  if (c && tool.kind === 'harness' && c.report.study.rows.some(p => p.client.id === tool.id)) {
    return 'Measured here'
  }
  return 'Listed'
}
