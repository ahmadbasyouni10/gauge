import { api } from './bridge.js'
import { outcome } from './coding.js'
import type { Entry, Index } from './explore-data.js'
import { device, duration, esc, inGiB, number, rate, size, time } from './format.js'
import { icon } from './icons.js'
import { Live, liveView, mainGpu } from './live.js'
import { logo } from './logos.js'
import { fileKey } from './matching.js'
import { arrivals, elapsed } from './playback.js'
import { preference, savePreference } from './preferences.js'
import { question, tests } from './prediction.js'
import { prompt } from './questions.js'
import { plane, place, type Mark } from './scatter.js'
import { describe } from './tip.js'
import type { ChatLevel, Grade, Machine, Run, Trace } from './types.js'

export interface Spread { median: number, min: number, max: number }
export interface Speed {
  run: Run
  samples: number
  writing: Spread
  reading: Spread
  firstMs: Spread | null
  vram: Spread | null
  ram: Spread | null
  otherSplits: number
  recording: Run | null
}
export interface Coding {
  client: {id: string, title: string, version: string, mode: string}
  study: string
  at: number
  solved: number
  attempts: number
  reliable: number
  tasks: number
  medianMs: number
  repairs: {id: string, title: string, kind: string, publicTotal: number, hiddenTotal: number}[]
  outcomes: {taskId: string, status: string, round: number, wallMs: number, publicPassed: number, hiddenPassed: number, edited: boolean, solved: boolean}[]
}
export interface Row {
  identity: string
  title: string
  quant: string
  speed: Speed | null
  answers: {run: string, at: number, level: ChatLevel, grade: Grade, passed: number, expected: number, checks: {name: string, passed: boolean, detail: string}[]} | null
  coding: Coding[]
}
export interface Measured { tests: number, elsewhere: number, rows: Row[] }

const own = 'llama-server · writing v1'
const depth: ChatLevel[] = ['quick','standard','deep']
const metrics = {coding:'Coding', answers:'Answers', speed:'Speed', memory:'Memory'}
export type Metric = keyof typeof metrics

/** Repeats first, as in Coding. A file is only as good as its best tool. */
export function bestCoding(row: Row): Coding | undefined {
  return [...row.coding].sort((a,b) => b.reliable/b.tasks-a.reliable/a.tasks ||
    b.solved/b.attempts-a.solved/a.attempts || a.medianMs-b.medianMs)[0]
}

export interface Memory { bytes: number, pool: 'GPU memory' | 'RAM' | 'Shared memory', measured: boolean }
/** A recorded peak is what a test added. An estimate covers the same weights and context. */
export function memory(row: Row, estimate: Entry | undefined, unified: boolean): Memory | undefined {
  const speed = row.speed
  const cpu = speed ? speed.run.backend === 'cpu' : !estimate?.setup.gpu
  const pool = unified ? 'Shared memory' : cpu ? 'RAM' : 'GPU memory'
  const seen = pool === 'GPU memory' ? speed?.vram : speed?.ram
  if (seen) return {bytes:seen.median, pool, measured:true}
  if (!estimate) return
  const bytes = pool === 'GPU memory' ? estimate.setup.gpuNeeded : estimate.setup.ramNeeded
  return bytes > 0 ? {bytes, pool, measured:false} : undefined
}

export interface Ranked { row: Row, place: number | null }
export function rank(rows: Row[], metric: Metric, needs: (row: Row) => Memory | undefined): Ranked[] {
  // A short test can't outrank a long one, so only the longest level competes.
  const level = depth.filter(l => rows.some(r => r.answers?.level === l)).at(-1)
  const score = (row: Row): number[] | undefined => {
    switch (metric) {
      case 'coding': {
        const c = bestCoding(row)
        // Time only separates setups that solved something.
        return c && [c.reliable/c.tasks,c.solved/c.attempts,c.solved ? -c.medianMs : 0]
      }
      case 'answers': return row.answers && row.answers.level === level ? [row.answers.passed] : undefined
      case 'speed': return row.speed?.run.method === own ? [Math.round(10*row.speed.writing.median)] : undefined
      case 'memory': {
        const m = needs(row)
        return m?.measured ? [-Math.round(10*m.bytes/1024**3)] : undefined
      }
    }
  }
  const order = (a?: number[], b?: number[]) => {
    if (!a || !b) return Number(!a)-Number(!b)
    const i = a.findIndex((x,i) => x !== b[i])
    return i < 0 ? 0 : b[i]!-a[i]!
  }
  const all = rows.map(row => ({row,score:score(row)})).sort((a,b) => order(a.score,b.score) ||
    (b.row.speed?.writing.median ?? 0)-(a.row.speed?.writing.median ?? 0))
  let place = 0
  return all.map(({row,score},i) => {
    if (!score) return {row,place:null}
    if (!i || order(all[i-1]!.score,score)) place = i+1
    return {row,place}
  })
}

const share = (x: number, whole: number) => (whole > 0 ? Math.min(100,100*x/whole) : 0).toFixed(2)+'%'
const plural = (n: number, word: string) => `${number(n)} ${word}${n === 1 ? '' : 's'}`

/** A filled square was measured. A hollow one was not, and says so in words. */
function tag(measured: boolean, detail = '') {
  return `<small class="tag" data-measured="${measured}"${detail ? ` data-tip="${esc(`${measured ? 'Measured' : 'Estimated'} · ${detail}`)}"` : ''}><span${measured ? ' class="sr"' : ''}>${measured ? 'measured' : 'estimated'}</span></small>`
}

function placement(run: Run) {
  if (run.backend === 'cpu' || !run.layers) return 'processor only'
  const all = run.reportedLayers ?? run.layers
  return run.cpuExperts ? `GPU, ${plural(run.cpuExperts,'expert block')} on the processor` : `${all} GPU layers`
}

interface Score { value: string, unit: string, share: number, tag: string }
const day = (at: number) => time(at,true)
const how = (speed: Speed) => (speed.run.method === own ? `median of ${plural(speed.samples,'test')}` : 'imported from llama-bench')+', '+day(speed.run.at)

function score(metric: Metric, row: Row, need: Memory | undefined, scale: Record<'speed' | 'memory',number>): Score | undefined {
  const {speed,answers} = row
  switch (metric) {
    case 'coding': {
      const c = bestCoding(row)
      return c && {value:`${c.reliable}`, unit:`of ${c.tasks}`, share:c.reliable/c.tasks, tag:tag(true,`with ${c.client.title}, ${day(c.at)}`)}
    }
    case 'answers': return answers ? {value:`${answers.passed}`, unit:`of ${answers.expected}`, share:answers.passed/answers.expected,
      tag:tag(true,`${tests[answers.level].title.toLowerCase()} test, ${day(answers.at)}`)} : undefined
    case 'speed': return speed ? {value:rate(speed.writing.median), unit:'tok/s', share:speed.writing.median/scale.speed, tag:tag(true,how(speed))} : undefined
    case 'memory': return need && {value:inGiB(need.bytes), unit:'GiB', share:need.bytes/scale.memory, tag:tag(need.measured,need.pool)}
  }
}

const notes: Record<Metric,string> = {
  coding: 'Bugs fixed on every try count first, then single fixes, then time. Hidden tests check each fix.',
  answers: 'Right answers on the longest chat test.',
  speed: 'Tokens written per second, the middle result of all tests. A token is a short piece of text.',
  memory: 'Most extra memory used during the test, including other apps. Less is better.',
}

/** Three answers people come for, in one line each. A weak winner says so. */
export function picks(rows: Row[]) {
  const all: {label: string, row: Row, value: string, unit: string, note: string, when: string, on: string}[] = []
  const chat = (r: Row) => r.answers ? `Answers ${day(r.answers.at)}. ` : ''
  const written = (r: Row) => r.speed ? `Speed ${day(r.speed.run.at)}.` : ''
  const coder = rank(rows.filter(r => bestCoding(r)?.reliable),'coding',() => undefined)[0]?.row
  if (coder) {
    const c = bestCoding(coder)!
    all.push({label:'Code', row:coder, value:`${c.reliable} of ${c.tasks}`, unit:'bugs fixed', note:`With ${c.client.title}, both times it tried. About ${duration(c.medianMs)} a try.`,
      when:`Coding test ${day(c.at)}. Opens Coding.`, on:day(c.at)})
  }
  const answered = rank(rows,'answers',() => undefined).filter(r => r.place === 1 && r.row.answers!.passed).map(r => r.row)
  const own = rank(answered.filter(r => r.speed),'speed',() => undefined)[0]?.row
  if (own) {
    const {passed,expected} = own.answers!
    all.push({label:'Chat', row:own, value:`${passed} of ${expected}`, unit:'answers right',
      note:passed < expected ? `Nothing got every answer right. ${answered.length > 1 ? `${number(answered.length)} tied, and this is the fastest.` : 'This came closest.'}` : answered.length > 1 ? 'The fastest with every answer right.' : 'The only one with every answer right.', when:chat(own)+written(own), on:day(own.answers!.at)})
  }
  const fast = rank(rows,'speed',() => undefined)[0]
  if (fast?.place && fast.row !== own) {
    const a = fast.row.answers
    all.push({label:'Speed', row:fast.row, value:rate(fast.row.speed!.writing.median), unit:'tokens/s',
      note:!a ? 'Its answers haven’t been tested.' : a.passed ? `${a.passed} of ${a.expected} answers right.` : `Got all ${a.checks.length} questions wrong.`, when:chat(fast.row)+written(fast.row), on:day(fast.row.speed!.run.at)})
  }
  return all
}

/** Two precisions of one model need more than the title to tell them apart. */
function labels(a: Row, b: Row): [string, string] {
  const name = (r: Row) => a.title === b.title ? `${r.title} ${r.quant}` : r.title
  return [name(a),name(b)]
}

/** The simplest true sentence about two setups. Mixed methods get no claim. */
export function verdict(a: Row, b: Row) {
  const [nameA,nameB] = labels(a,b)
  const [x,y] = [a.speed,b.speed]
  const parts: {side: string, text: string}[] = []
  const add = (side: string, text: string) => parts.push({side,text})
  if (x && y && x.run.method === y.run.method && x.run.output === y.run.output) {
    const [fast,slow,side] = x.writing.median >= y.writing.median ? [x,y,nameA] as const : [y,x,nameB] as const
    const gap = Math.round(100*(fast.writing.median/slow.writing.median-1))
    const overlap = fast.writing.min <= slow.writing.max
    if (gap < 3 || overlap) add('Both','write at about the same speed')
    else add(side,`writes ${gap >= 100 ? number(fast.writing.median/slow.writing.median)+' times as fast' : gap+'% faster'}`)
  } else if (x && y) add('The speeds','came from different test methods, so they don’t compare')
  const [c,d] = [bestCoding(a),bestCoding(b)]
  if (c && d && c.study === d.study) {
    if (c.reliable === d.reliable) add('Both',`fixed ${c.reliable} of ${c.tasks} bugs`)
    else add(c.reliable > d.reliable ? nameA : nameB,`fixed ${plural(Math.max(c.reliable,d.reliable),'bug')} to ${Math.min(c.reliable,d.reliable)}`)
  } else if (a.answers && b.answers && a.answers.level === b.answers.level) {
    const [p,q] = [a.answers.passed,b.answers.passed]
    if (p === q) add('Both',`got ${p} of ${a.answers.expected} answers right`)
    else add(p > q ? nameA : nameB,`got ${Math.max(p,q)} answers right to ${Math.min(p,q)}`)
  }
  const [first,then] = parts
  if (!first) return ''
  if (!then) return `${first.side} ${first.text}.`
  return first.side === then.side ? `${first.side} ${first.text} and ${then.text}.` : `${first.side} ${first.text}. ${then.side} ${then.text}.`
}

type Lane = {value: number, text: string, tag: string} | undefined
/** Two bars that grow away from a shared label. */
function duel(title: string, note: string, lanes: [Lane,Lane], whole?: number) {
  if (!lanes[0] && !lanes[1]) return ''
  const top = whole ?? Math.max(lanes[0]?.value ?? 0,lanes[1]?.value ?? 0)
  const side = (lane: Lane, name: string) => `<div class="lane" data-side="${name}"><span class="sr">${name.toUpperCase()} </span>${lane ?
    `<strong>${lane.text}</strong>${lane.tag}<span class="lane-bar"><i style="width:${share(lane.value,top)}"></i></span>` : '<span class="untested">Not tested</span>'}</div>`
  return `<div class="duel"><h3>${title}<small>${note}</small></h3>${side(lanes[0],'a')}${side(lanes[1],'b')}</div>`
}

function comparison(a: Row, b: Row, need: (row: Row) => Memory | undefined) {
  const both = (pick: (row: Row) => Lane) => [a,b].map(pick) as [Lane,Lane]
  const spread = (value: (s: Speed) => Spread | null, text: (n: number) => string) => both(r => {
    const s = r.speed && value(r.speed)
    return s ? {value:s.median, text:text(s.median), tag:tag(true,how(r.speed!))} : undefined
  })
  const [ma,mb] = [need(a),need(b)]
  const samePool = !ma || !mb || ma.pool === mb.pool
  const levels = !a.answers || !b.answers || a.answers.level === b.answers.level
  return `${duel('Writing speed','tokens/s, more is better',spread(s => s.writing,rate))}
      ${duel('Reply starts after','less is better',spread(s => s.firstMs,duration))}
      ${duel('Model load','once, before the first reply',both(({speed:s}) =>
        s?.run.loadMs ? {value:s.run.loadMs, text:duration(s.run.loadMs), tag:tag(true,`latest test, ${day(s.run.at)}`)} : undefined))}
      ${duel('Bugs fixed','on every try, more is better',both(r => {
        const c = bestCoding(r)
        return c && {value:c.reliable/c.tasks, text:`${c.reliable} of ${c.tasks}`, tag:tag(true,`with ${c.client.title}, ${day(c.at)}`)}
      }),1)}
      ${duel('Answers right',levels ? 'more is better' : 'different tests',both(({answers:x}) =>
        x ? {value:x.passed/x.expected, text:`${x.passed} of ${x.expected}`, tag:tag(true,`${tests[x.level].title.toLowerCase()} test, ${day(x.at)}`)} : undefined),1)}
      ${duel(samePool ? (ma ?? mb)?.pool ?? 'Memory' : 'Memory','less is better',both(r => {
        const m = need(r)
        return m && {value:m.bytes, text:size(m.bytes), tag:tag(m.measured,m.pool)}
      }))}
      ${ma?.pool === 'GPU memory' && mb?.pool === 'GPU memory' ? duel('RAM','less is better',spread(s => s.ram,size)) : ''}`
}

function repairs(rows: Row[]) {
  const all = rows.flatMap(row => row.coding.map(c => ({row,c}))).sort((a,b) => b.c.solved-a.c.solved || b.c.reliable-a.c.reliable || a.c.medianMs-b.c.medianMs)
  const tasks = all[0]?.c.repairs ?? []
  if (!tasks.length) return ''
  const rounds = Math.max(...all.flatMap(({c}) => c.outcomes.map(o => o.round)))
  return `<div class="panel-head"><h2>Code repairs, try by try</h2><p>Two tries per bug with the same settings. Numbers show hidden tests passed. Green means fixed.</p>
      <button class="link" data-action="coding">Open Coding ${icon('next')}</button></div>
    <table class="matrix"><thead><tr><th scope="col"><span class="sr">Setup</span></th>${tasks.map(t =>
      `<th scope="col" colspan="${rounds}" data-tip="${esc(t.title)}"><span>${esc(t.kind)}</span></th>`).join('')}<th scope="col">Solved</th></tr></thead>
    <tbody>${all.map(({row,c}) => `<tr data-file="${esc(row.identity)}"><th scope="row"><button class="who" data-action="coding">${logo(row.title,'s')}<b>${esc(row.title)}</b><small>${esc(row.quant)}</small>${logo(c.client.title,'s')}<small>${esc(c.client.title)}</small></button></th>
      ${tasks.map((t,i) => Array.from({length:rounds},(_,n) => {
        const o = c.outcomes.find(o => o.taskId === t.id && o.round === n+1)
        // Studies can use different tasks. Never read one study's column for another's.
        const goal = c.repairs.find(x => x.id === t.id)?.hiddenTotal
        const state = !o || !goal ? 'missing' : o.solved ? 'solved' : o.hiddenPassed ? 'partial' : 'none'
        return `<td${n ? '' : ' data-first'}><span class="spot" data-state="${state}" data-repair="${esc([row.identity,c.client.id,t.id,n+1].join('|'))}" style="--part:${o && goal ? o.hiddenPassed/goal : 0};--at:${i*rounds+n}">${state === 'missing' ? '–' : state === 'solved' ? icon('check')+'<span class="sr">Solved</span>' : `${o!.hiddenPassed}<span class="sr"> of ${goal}</span>`}</span></td>`
      }).join('')).join('')}<td class="sum">${c.solved}<small> of ${c.attempts}</small></td></tr>`).join('')}</tbody></table>`
}

function questions(rows: Row[]) {
  const asked = rows.filter(r => r.answers)
  const level = depth.filter(l => asked.some(r => r.answers!.level === l)).at(-1)
  const all = asked.filter(r => r.answers!.level === level).sort((a,b) => b.answers!.passed-a.answers!.passed || (b.speed?.writing.median ?? 0)-(a.speed?.writing.median ?? 0))
  const names = [...all].sort((a,b) => b.answers!.checks.length-a.answers!.checks.length)[0]?.answers!.checks.map(c => c.name) ?? []
  if (!level || !names.length) return ''
  const later = asked.length-all.length
  return `<div class="panel-head"><h2>Which answers were right</h2><p>${tests[level].title} chat test${later ? `. ${plural(later,'setup')} took a shorter one` : ''}. It asks at least three questions, then stops at the second wrong answer.${names.length < tests[level].count ? ` Nothing here reached all ${tests[level].count}.` : ''}</p></div>
    <table class="matrix"><thead><tr><th scope="col"><span class="sr">Setup</span></th>${names.map(n => `<th scope="col" data-name="${esc(n)}"><span>${esc(question(n))}</span></th>`).join('')}</tr></thead>
    <tbody>${all.map(r => `<tr data-file="${esc(r.identity)}"><th scope="row"><button class="who" data-action="record" data-id="${esc(r.answers!.run)}">${logo(r.title,'s')}<b>${esc(r.title)}</b><small>${esc(r.quant)}</small></button></th>${
      names.map((name,i) => {
        const c = r.answers!.checks.find(c => c.name === name)
        const state = !c ? 'missing' : c.passed ? 'solved' : 'none'
        return `<td><button class="spot" tabindex="-1" data-action="record" data-id="${esc(r.answers!.run)}" data-state="${state}" data-check="${esc(r.identity)}|${i}" style="--at:${i}">${c ? icon(c.passed ? 'check' : 'close') : '–'}<span class="sr">${c ? c.passed ? 'Right' : 'Wrong' : 'Not reached'}</span></button></td>`
      }).join('')}</tr>`).join('')}</tbody></table>`
}

const seconds = (ms: number) => (ms/1000).toFixed(1)+' s'

/** GPU use and memory share one 0–100% axis. Missing readings leave a gap.
 *  Both setups use the same width per second, counted from "from". */
export function film(t: Trace, side: 'a' | 'b', whole: number, run: Run, from = 0) {
  const x = (ms: number) => 1000*(ms-from)/whole
  const at = (ms: number) => share(Math.max(0,ms-from),whole)
  const total = t.unified ? t.ramTotal : t.vramTotal
  const held = (i: number) => {
    const s = t.samples[i]!
    if (s.unavailable || !total) return null
    const used = t.unified ? s.ramAvailable === null ? null : total-s.ramAvailable : s.vramUsed
    return used === null ? null : 100*used/total
  }
  let use = '', fill = '', open = false
  t.samples.forEach((s,i) => {
    const load = s.unavailable ? null : s.utilization
    if (load === null) open = false
    else { use += `${open ? 'L' : 'M'}${x(s.ms).toFixed(1)} ${100-load}`; open = true }
    const mem = held(i)
    if (mem === null) return
    const until = t.samples[i+1]?.ms ?? t.doneMs
    if (until <= from) return
    const end = x(until)
    fill += `M${Math.max(0,x(s.ms)).toFixed(1)} 100V${(100-mem).toFixed(1)}H${end.toFixed(1)}V100Z`
  })
  const first = arrivals(t)[0] ?? t.doneMs
  const peak = Math.max(...t.samples.map(s => s.utilization ?? -1))
  const phases = [['Load',0,t.promptMs],['Read',t.promptMs,first],['Write',first,t.doneMs]] as const
  const written = `${number(run.output)} tokens in ${seconds(t.doneMs-first)}`
  return `<figure class="film-strip" data-side="${side}">
    <figcaption><b>${side.toUpperCase()}</b><span>${esc(run.title)} <small>${esc(run.quant)}</small></span>
      <button class="link" data-action="replay" data-id="${esc(run.id)}">${icon('play')}Replay</button></figcaption>
    <div class="plot">
      <div class="phases" aria-hidden="true">${phases.filter(([,,to]) => to > from).map(([name,start,to]) =>
        `<span data-phase="${name}" style="left:${at(start)};width:${share(to-Math.max(start,from),whole)}">${(to-Math.max(start,from))/whole > .06 ? name : ''}</span>`).join('')}</div>
      <svg viewBox="0 0 1000 100" preserveAspectRatio="none" role="img" aria-label="GPU use and memory during the test">
        <path class="held" d="${fill}"/><path class="use" d="${use}" vector-effect="non-scaling-stroke"/></svg>
      <div class="ticks" aria-hidden="true">${arrivals(t).map(ms => `<i style="left:${at(ms)}"></i>`).join('')}</div>
      <span class="cursor" hidden></span>
    </div>
    <p class="film-note">Loaded in ${seconds(t.promptMs)}. The reply started ${duration(first-t.promptMs)} later. Wrote ${written}.${peak >= 0 ? ` GPU use peaked at ${number(peak)}%.` : ''}</p>
  </figure>`
}

export function boardView(machine: Machine) {
  return `<section class="board">
    <header class="board-head"><h1 id="finding"></h1><p id="scope"></p></header>
    <section id="picks" class="panel" aria-label="Best results so far"></section>
    <div class="board-grid"><section id="map" class="panel"></section><section id="ranking" class="panel"></section></div>
    <section id="versus" class="panel" aria-labelledby="versus-title"></section>
    <section id="repairs" class="panel"></section>
    <div class="board-grid"><section id="answers" class="panel"></section><section id="untested" class="panel"></section></div>
    <section class="panel now" aria-labelledby="now-title"><div class="panel-head"><h2 id="now-title">This computer now</h2></div>${liveView(machine,mainGpu(machine))}</section>
  </section>`
}

export class Board {
  private readonly live: Live
  private readonly estimates = new Map<string,Entry>()
  private readonly traces = new Map<string,Promise<Trace | null>>()
  private readonly still = matchMedia('(prefers-reduced-motion: reduce)')
  private readonly forget: (() => void)[]
  private readonly resized = new ResizeObserver(() => this.map())
  private metric: Metric
  private folded = true
  private pair: (string | undefined)[] = []
  private turn = 0
  private frame = 0
  private raced = false
  private seen?: IntersectionObserver

  constructor(private root: HTMLElement, private machine: Machine, private data: Measured, private index: Index | undefined) {
    for (const row of index?.rows ?? []) this.estimates.set(fileKey(row.setup.model).identity,row)
    this.live = new Live(root,mainGpu(machine))
    const saved = preference('rank') as Metric | null
    const has = {coding:data.rows.some(r => r.coding.length), answers:data.rows.some(r => r.answers),
      speed:data.rows.some(r => r.speed), memory:true}
    this.metric = saved && Object.hasOwn(metrics,saved) && has[saved] ? saved :
      (Object.keys(has) as Metric[]).find(k => has[k])!
    // Open on the two answers people weigh most, then on whatever ranks first.
    const lead = [...picks(data.rows).map(p => p.row),...this.ranked().map(r => r.row)].map(r => r.identity)
    this.pair = [...new Set(lead)].slice(0,2)
    root.addEventListener('click',this.click)
    root.addEventListener('change',this.choose)
    root.addEventListener('pointerover',this.link)
    root.addEventListener('pointermove',this.trace)
    root.addEventListener('pointerout',this.leave)
    this.forget = [describe('[data-repair]',this.repairCard),describe('[data-check]',this.checkCard),describe('.node,.rank-row',this.setupCard)]
    this.render()
    this.sample(machine)
  }

  /** Records shown here, for the shared test details and replay. */
  get runs() {
    return this.data.rows.flatMap(r => r.speed ? [r.speed.run,...(r.speed.recording ? [r.speed.recording] : [])] : [])
  }

  dispose() {
    this.turn++
    cancelAnimationFrame(this.frame)
    this.seen?.disconnect()
    this.resized.disconnect()
    for (const remove of this.forget) remove()
    this.root.removeEventListener('click',this.click)
    this.root.removeEventListener('change',this.choose)
    this.root.removeEventListener('pointerover',this.link)
    this.root.removeEventListener('pointermove',this.trace)
    this.root.removeEventListener('pointerout',this.leave)
  }

  private need = (row: Row) => memory(row,this.estimates.get(row.identity),this.machine.unified)
  private ranked() { return rank(this.data.rows,this.metric,this.need) }
  private find(id?: string) { return this.data.rows.find(r => r.identity === id) }
  private part<T extends HTMLElement>(s: string) { return this.root.querySelector<T>(s)! }

  private click = (event: Event) => {
    const el = (event.target as Element).closest<HTMLElement>('[data-rank],[data-span],[data-race],[data-fold]')
    if (!el) return
    if (el.dataset.race) return this.race()
    if ('fold' in el.dataset) {
      this.folded = !this.folded
      this.order()
      return this.part('[data-fold]').focus({preventScroll:true})
    }
    if (el.dataset.span) {
      this.reply = el.dataset.span === 'reply'
      this.draw()
      this.part(`[data-span="${el.dataset.span}"]`).focus({preventScroll:true})
      return
    }
    this.metric = el.dataset.rank as Metric
    savePreference('rank',this.metric)
    this.order()
  }

  private choose = (event: Event) => {
    const select = event.target
    if (!(select instanceof HTMLSelectElement) || !select.dataset.pick) return
    const slot = select.dataset.pick === 'a' ? 0 : 1
    // Choosing the other side's setup swaps them instead of comparing it with itself.
    if (this.pair[1-slot] === select.value) this.pair[1-slot] = this.pair[slot]
    this.pair[slot] = select.value
    this.raced = false
    this.compare()
    this.part(`[data-pick="${select.dataset.pick}"]`).focus({preventScroll:true})
  }

  /** The same setup lights up everywhere it appears. */
  private link = (event: PointerEvent) => {
    const id = (event.target as Element).closest<HTMLElement>('#picks [data-file],#map [data-file],#ranking [data-file]')?.dataset.file
    const grid = this.part('.board-grid')
    if (grid.dataset.lit === (id ?? '')) return
    grid.dataset.lit = id ?? ''
    for (const el of grid.querySelectorAll<HTMLElement>('[data-file]')) el.toggleAttribute('data-lit',el.dataset.file === id)
  }

  private setupCard = (el: HTMLElement) => {
    const row = this.find(el.dataset.file)
    if (!row) return
    const {speed,answers} = row, code = bestCoding(row), need = this.need(row)
    const line = (name: string, value: string | false | undefined | null) => value ? `<dt>${name}</dt><dd>${value}</dd>` : ''
    return `<h4>${logo(row.title,'s')}${esc(row.title)} <small>${esc(row.quant)}</small></h4><dl>
      ${line('Writing speed',speed && rate(speed.writing.median)+' tokens/s')}
      ${line('Slowest to fastest',speed && speed.samples > 1 && `${rate(speed.writing.min)} to ${rate(speed.writing.max)}`)}
      ${line('Reply starts after',speed?.firstMs && duration(speed.firstMs.median))}
      ${line(need?.pool ?? '',need && size(need.bytes)+(need.measured ? ' added' : ' estimated'))}
      ${line('Answers right',answers && `${answers.passed} of ${answers.expected}<small>${day(answers.at)}</small>`)}
      ${line('Bugs fixed',code && `${code.reliable} of ${code.tasks}<small>${day(code.at)}</small>`)}</dl>
      ${speed ? `<p>Speed: ${esc(how(speed))}<br>${esc(placement(speed.run))}${speed.otherSplits ? ` · ${plural(speed.otherSplits,'slower split')} saved` : ''}</p>` : ''}`
  }

  private repairCard = (el: HTMLElement) => {
    const [id,client,task,round] = el.dataset.repair!.split('|')
    const row = this.find(id), c = row?.coding.find(c => c.client.id === client)
    const o = c?.outcomes.find(o => o.taskId === task && o.round === Number(round)), t = c?.repairs.find(t => t.id === task)
    if (!row || !c || !t) return
    if (!o) return `<h4>${esc(t.title)}</h4><p>${esc(row.title)} didn’t try this one.</p>`
    return `<h4>${esc(t.title)}</h4><dl><dt>Try</dt><dd>${o.round}</dd><dt>Hidden tests</dt><dd>${o.hiddenPassed} of ${t.hiddenTotal}</dd>
      <dt>Visible tests</dt><dd>${o.publicPassed} of ${t.publicTotal}</dd><dt>Time</dt><dd>${duration(o.wallMs)}</dd></dl>
      <p>${outcome(o)}. Tested ${day(c.at)}.</p>`
  }

  private checkCard = (el: HTMLElement) => {
    const [id,at] = el.dataset.check!.split('|')
    const answers = this.find(id)?.answers
    const name = el.closest('table')!.querySelectorAll<HTMLElement>('thead th')[Number(at)+1]?.dataset.name
    const c = answers?.checks.find(c => c.name === name)
    if (!answers) return
    return (c ? `<h4>${esc(question(c.name))}</h4>${prompt(c.name) ? `<p>“${esc(prompt(c.name))}”</p>` : ''}<p>${esc(c.detail)}</p>` : '<h4>Not reached</h4><p>After three questions, the test ends at the second miss.</p>')+`<p>Tested ${day(answers.at)}.</p>`
  }

  private render() {
    const {rows,tests:count,elsewhere} = this.data
    const gpu = mainGpu(this.machine)
    const name = device(gpu?.name ?? this.machine.cpu) || 'this computer'
    const other = elsewhere ? ` ${plural(elsewhere,'saved test')} came from other hardware and ${elsewhere === 1 ? 'isn’t' : 'aren’t'} shown.` : ''
    if (!rows.length) {
      this.part('#finding').textContent = 'This kitchen hasn’t cooked anything.'
      this.part('#scope').textContent = `Run a test from Home and its speed, answers and memory will show here.${other}`
      for (const id of ['#picks','#map','#ranking','#versus','#repairs','#answers']) this.part(id).remove()
      this.part('.board-grid').remove()
    } else {
      this.part('#finding').textContent = `${plural(rows.length,'setup')} measured on this ${name}`
      this.part('#scope').textContent = `${count === 500 ? 'The latest 500 saved tests' : plural(count,'saved test')} from this hardware.${other}`
      this.fill('#picks',picks(rows).map(p => `<button class="choice" ${p.label === 'Code' ? 'data-action="coding"' : `data-action="record" data-id="${esc(p.row.speed!.run.id)}"`} data-file="${esc(p.row.identity)}" data-tip="${esc(p.when)}">
          <span class="pick-label">${p.label}</span>${logo(p.row.title)}
          <span class="choice-name"><b>${esc(p.row.title)}</b><small>${esc(p.row.quant)}</small></span>
          <span class="pick-note">${esc(p.note)} <time>${p.on}</time></span><span class="pick-value"><b>${p.value}</b> ${p.unit}</span></button>`).join(''))
      this.part('#ranking').innerHTML = `<div class="panel-head"><h2>Ranking</h2>
          <div class="segments" role="group" aria-label="Rank by">${(Object.keys(metrics) as Metric[]).map(m => `<button data-rank="${m}">${metrics[m]}</button>`).join('')}</div></div>
        <ol class="ranks"></ol><p class="rank-note"></p>`
      this.order()
      this.map()
      this.resized.observe(this.part('#map'))
      this.fill('#repairs',repairs(rows))
      this.fill('#answers',questions(rows))
      this.compare()
    }
    this.fill('#untested',this.untested())
  }

  private fill(id: string, html: string) {
    if (html) this.part(id).innerHTML = html
    else this.part(id).remove()
  }

  /** Rows keep their element, so a new ranking slides them to their new place. */
  private order() {
    const list = this.part('.ranks')
    const old = new Map([...list.querySelectorAll<HTMLElement>('.rank-row')].map(el => [el.dataset.file!,{el,top:el.offsetTop}]))
    const scale = {speed:Math.max(1,...this.data.rows.map(r => r.speed?.writing.median ?? 0)), memory:Math.max(1,...this.data.rows.map(r => this.need(r)?.bytes ?? 0))}
    const items: HTMLElement[] = []
    let split = false
    const ranked = this.ranked()
    const blank = ranked.filter(({row}) => !score(this.metric,row,this.need(row),scale)).length
    const fold = blank > 2 && blank < ranked.length && this.folded
    for (const {row,place:n} of ranked) {
      if (fold && !score(this.metric,row,this.need(row),scale)) continue
      if (n === null && !split && ranked[0]!.place !== null) {
        split = true
        const gap = document.createElement('li')
        gap.className = 'rank-gap'
        gap.textContent = this.metric === 'answers' ? 'Shorter test, or none' : this.metric === 'speed' ? 'Timed another way, or not at all' : `No ${metrics[this.metric].toLowerCase()} measurement`
        items.push(gap)
      }
      let el = old.get(row.identity)?.el
      if (!el) {
        el = document.createElement('li')
        el.className = 'rank-row'
        el.dataset.file = row.identity
        const run = row.speed?.run
        const title = `<b>${esc(row.title)}</b> <small>${esc(row.quant)}</small>`
        el.innerHTML = `<span class="place"></span>${logo(row.title)}${run ? `<button class="setup" data-action="record" data-id="${esc(run.id)}">${title}</button>` : `<span class="setup">${title}</span>`}
          <span class="rank-track" aria-hidden="true"><i style="width:0"></i></span><span class="value"></span>`
      }
      const data = score(this.metric,row,this.need(row),scale)
      el.querySelector('.place')!.textContent = n === null ? '' : String(n)
      el.toggleAttribute('data-unplaced',n === null)
      el.querySelector('.value')!.innerHTML = data ? `<b>${data.value}</b> ${data.unit}${data.tag}` : '<span class="untested">Not tested</span>'
      const bar = el.querySelector<HTMLElement>('.rank-track i')!
      const width = share(data?.share ?? 0,1)
      if (this.still.matches) bar.style.width = width
      else requestAnimationFrame(() => { bar.style.width = width })
      items.push(el)
    }
    if (blank > 2 && blank < ranked.length) {
      const more = document.createElement('li')
      more.className = 'rank-more'
      more.innerHTML = `<button class="link" data-fold aria-expanded="${!fold}">${fold ? `${blank} not tested for ${metrics[this.metric].toLowerCase()}` : 'Hide the ones without a test'} ${icon('down')}</button>`
      items.push(more)
    }
    list.replaceChildren(...items)
    if (!this.still.matches) for (const {el,top} of old.values()) {
      const moved = top-el.offsetTop
      if (moved) el.animate([{transform:`translateY(${moved}px)`},{transform:'none'}],{duration:280,easing:'cubic-bezier(.2,.8,.2,1)'})
    }
    for (const button of this.root.querySelectorAll<HTMLElement>('[data-rank]')) button.setAttribute('aria-pressed',String(button.dataset.rank === this.metric))
    this.part('.rank-note').innerHTML = `${notes[this.metric]} <span class="legend">${tag(true)}measured ${tag(false)}estimated</span>`
  }

  private map() {
    const host = this.root.querySelector<HTMLElement>('#map')
    if (!host) return
    const pool = this.machine.unified ? 'Shared memory' : mainGpu(this.machine) ? 'GPU memory' : 'RAM'
    const marks = this.data.rows.flatMap((row): Mark[] => {
      const need = this.need(row)
      if (!row.speed || need?.pool !== pool) return []
      const a = row.answers
      return [{id:row.identity, run:row.speed.run.id, title:row.title, quant:row.quant, speed:row.speed.writing.median, memory:need.bytes,
        measured:need.measured, right:a?.passed ?? 0, asked:a?.expected ?? 0}]
    })
    const gpu = mainGpu(this.machine)
    if (!host.firstChild) host.innerHTML = `<div class="panel-head"><h2>Speed and memory</h2><p>Green parts of the ring are right answers</p></div>${plane()}`
    if (marks.length) {
      const crowded = place(host.querySelector<HTMLElement>('.plane')!,marks,pool === 'GPU memory' ? gpu?.total ?? null : this.machine.ramTotal,pool)
      host.querySelector('.panel-head p')!.textContent = `Green parts of the ring are right answers.${crowded ? ' A dot marks the exact spot.' : ''}`
    }
    else host.querySelector('.plane')!.innerHTML = `<p class="untested">No speed test ran in ${pool} yet.</p>`
  }

  private compare() {
    const versus = this.part('#versus')
    const [a,b] = this.pair.map(id => this.find(id))
    if (!a || !b) {
      versus.innerHTML = '<div class="panel-head"><h2 id="versus-title">One more setup and you can compare</h2><p>Test another model on Home to compare it with this one.</p></div>'
      versus.dataset.empty = 'true'
      return
    }
    const choice = (side: 'a' | 'b', now: Row) => `<label class="contender" data-side="${side}"><i aria-hidden="true"></i>${logo(now.title)}<span class="select-control">
        <select data-pick="${side}" aria-label="Setup ${side.toUpperCase()}">${this.data.rows.map(r => `<option value="${esc(r.identity)}" ${r === now ? 'selected' : ''}>${esc(r.title)} · ${esc(r.quant)}</option>`).join('')}</select>${icon('down')}</span></label>`
    versus.innerHTML = `<div class="contenders"><h2 id="versus-title" class="sr">Compare two setups</h2>${choice('a',a)}<span class="against">against</span>${choice('b',b)}</div>
      <p class="versus-finding">${esc(verdict(a,b))}</p>
      <div class="race" hidden></div>
      <div class="duels">${comparison(a,b,this.need)}</div>
      <section id="films" aria-label="During the test"></section>`
    void this.recordings([a,b])
  }

  private async recordings(rows: Row[]) {
    const turn = ++this.turn
    cancelAnimationFrame(this.frame)
    const runs = rows.map(r => r.speed?.recording ?? undefined)
    const traces = await Promise.all(runs.map(run => {
      if (!run) return null
      let trace = this.traces.get(run.id)
      if (!trace) this.traces.set(run.id,trace = api.replay(run.id).catch(() => null))
      return trace
    }))
    if (turn !== this.turn) return
    this.shown = {rows,runs,traces:traces.map(t => t?.doneMs && t.samples.length ? t : null)}
    this.lanes()
    this.draw()
  }
  private shown: {rows: (Row | undefined)[], runs: (Run | undefined)[], traces: (Trace | null)[]} = {rows:[],runs:[],traces:[]}
  private reply = true
  private from(t: Trace) { return this.reply ? t.promptMs : 0 }

  /** Both recordings replayed at the speed they were written. */
  private lanes() {
    const {rows,traces} = this.shown
    const race = this.part('.race')
    if (!traces[0] || !traces[1]) return
    race.hidden = false
    race.innerHTML = `<div class="race-head"><h3>Watch them write</h3><p>Every square is a token, at the speed it arrived.</p><button data-race="true">${icon('play')}Race again</button></div>
      ${traces.map((t,i) => `<div class="runner" data-side="${'ab'[i]}"><span class="runner-name">${esc(labels(rows[0]!,rows[1]!)[i]!)}</span>
        <span class="tokens" aria-hidden="true">${'<i></i>'.repeat(arrivals(t!).length)}</span><span class="clock"></span></div>`).join('')}`
    this.paint(Infinity)
    if (this.still.matches || this.raced) return
    this.seen?.disconnect()
    this.seen = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return
      this.seen?.disconnect()
      if (!this.raced) this.race()
    },{threshold:.6})
    this.seen.observe(race)
  }

  private race() {
    this.raced = true
    cancelAnimationFrame(this.frame)
    const last = Math.max(...this.shown.traces.map(t => t ? t.doneMs-t.promptMs : 0))
    const began = performance.now()+260
    const step = (now: number) => {
      const ms = Math.max(0,now-began)
      this.paint(ms)
      if (ms < last) this.frame = requestAnimationFrame(step)
      else this.paint(Infinity)
    }
    this.frame = requestAnimationFrame(step)
  }

  private paint(ms: number) {
    this.root.querySelectorAll<HTMLElement>('.runner').forEach((lane,i) => {
      const t = this.shown.traces[i]
      if (!t) return
      const times = arrivals(t), n = elapsed(times,t.promptMs+ms,x => x), was = Number(lane.dataset.n ?? 0)
      const cells = lane.querySelector('.tokens')!.children
      for (let j = Math.min(n,was); j < Math.max(n,was); j++) cells[j]!.toggleAttribute('data-on',j < n)
      lane.dataset.n = String(n)
      const done = n === times.length
      lane.toggleAttribute('data-done',done)
      lane.querySelector('.clock')!.innerHTML = done ? `<b>${seconds(times.at(-1)!-t.promptMs)}</b> for ${n} tokens` : `<b>${(ms/1000).toFixed(1)} s</b> ${n} tokens`
    })
  }

  private draw() {
    const films = this.part('#films')
    const {rows,runs,traces:shown} = this.shown
    const whole = Math.max(0,...shown.map(t => t ? t.doneMs-this.from(t) : 0))
    if (!whole) { films.replaceChildren(); return }
    films.innerHTML = `<div class="films-head"><h3>During the test</h3>
      <div class="segments" role="group" aria-label="Part of the test">
        <button data-span="reply" aria-pressed="${this.reply}">Reply</button><button data-span="whole" aria-pressed="${!this.reply}">Whole test</button></div>
      <p class="key"><span data-key="use">GPU use</span><span data-key="held">${this.machine.unified ? 'Shared memory' : 'GPU memory'} in use</span><span data-key="token">Token written</span></p></div>
      ${shown.map((t,i) => t ? film(t,i ? 'b' : 'a',whole,runs[i]!,this.from(t)) :
        rows[i] ? `<p class="film-missing">${esc(rows[i]!.title)} has no recording to draw.</p>` : '').join('')}
      <div class="axis" aria-hidden="true"><span>0 s</span><span>${seconds(whole/2)}</span><span>${seconds(whole)}</span></div>
      <p class="film-reading" aria-hidden="true"></p>`
    films.dataset.whole = String(whole)
  }

  private trace = (event: PointerEvent) => {
    const plot = (event.target as Element).closest<HTMLElement>('.plot')
    const films = this.root.querySelector<HTMLElement>('#films')
    if (!plot || !films) return
    const box = plot.getBoundingClientRect()
    const past = Math.max(0,Math.min(1,(event.clientX-box.left)/box.width))*Number(films.dataset.whole)
    for (const cursor of films.querySelectorAll<HTMLElement>('.cursor')) {
      cursor.hidden = false
      cursor.style.left = share(past,Number(films.dataset.whole))
    }
    const [a,b] = this.shown.rows
    const names = a && b ? labels(a,b) : [a?.title ?? '',b?.title ?? '']
    const parts = this.shown.traces.flatMap((t,i) => {
      if (!t) return []
      const ms = past+this.from(t)
      const side = names[i]!
      if (ms > t.doneMs) return [`${side} finished`]
      const s = t.samples[elapsed(t.samples,ms,s => s.ms)-1]
      if (!s || s.unavailable) return [`${side} no reading`]
      const use = s.utilization === null ? 'GPU use unknown' : `GPU ${number(s.utilization)}%`
      const held = t.unified || s.vramUsed === null ? '' : ` · ${size(s.vramUsed)}`
      return [`${side} ${use}${held} · ${elapsed(arrivals(t),ms,n => n)} tokens`]
    })
    films.querySelector('.film-reading')!.textContent = `${(past/1000).toFixed(2)} s   ${parts.join('   ')}`
  }

  private leave = (event: PointerEvent) => {
    if (!(event.target as Element).closest('.plot') || (event.relatedTarget as Element | null)?.closest?.('.plot')) return
    for (const cursor of this.root.querySelectorAll<HTMLElement>('.cursor')) cursor.hidden = true
    const reading = this.root.querySelector('.film-reading')
    if (reading) reading.textContent = ''
  }

  private untested() {
    const known = new Set(this.data.rows.map(r => r.identity))
    const rows = [...this.estimates].filter(([id,e]) => !known.has(id) && !e.setup.blocked && !e.ruledOut).map(([,e]) => e)
      .sort((a,b) => Number(b.setup.installed)-Number(a.setup.installed)).slice(0,6)
    if (!this.index || this.index.machine.unavailable) return '<p class="panel-note">Gauge couldn’t check which other models fit. Open Results again to retry.</p>'
    if (!rows.length) return ''
    return `<div class="panel-head"><h2>Fits here, not tested yet</h2><p>Memory is estimated. Test a model to see its speed.</p></div>
      <ul class="waiting-list">${rows.map(({setup:s}) => {
        const cpu = !s.gpu || !s.layers
        const need = cpu || this.machine.unified ? s.ramNeeded : s.gpuNeeded
        return `<li>${logo(s.model.title)}<span><b>${esc(s.model.title)}</b><small>${esc(s.model.quant)}${s.installed ? ' · on disk' : ''}</small></span>
          <span class="need">${size(need)} ${tag(false,`${this.machine.unified ? 'shared memory' : cpu ? 'RAM' : 'GPU memory'} for ${number(s.context)} tokens of chat, ${time(this.index!.machine.at)}`)}</span>
          <button data-action="board-pick" data-id="${esc(s.model.id)}" aria-label="Set up a test for ${esc(s.model.title)} ${esc(s.model.quant)}">Test</button></li>`
      }).join('')}</ul>`
  }

  sample(m: Machine) { this.live.sample(m) }
  stale() { this.live.note('Sensor paused. These are the last readings.') }

  entry(id: string) { return [...this.estimates.values()].find(e => e.setup.model.id === id)?.setup.model }
}
