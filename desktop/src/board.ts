import { api } from './bridge.js'
import type { Entry, Index } from './explore-data.js'
import { device, duration, esc, inGiB, number, rate, size } from './format.js'
import { icon } from './icons.js'
import { Live, liveView, mainGpu } from './live.js'
import { fileKey } from './matching.js'
import { arrivals, elapsed } from './playback.js'
import { preference, savePreference } from './preferences.js'
import { tests } from './prediction.js'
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
}
export interface Row {
  identity: string
  title: string
  quant: string
  speed: Speed | null
  answers: {run: string, at: number, level: ChatLevel, grade: Grade, passed: number, expected: number} | null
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
      case 'answers': return row.answers?.level === level ? [row.answers!.passed] : undefined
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

function tag(measured: boolean, detail = '') {
  return `<small class="tag" data-measured="${measured}">${measured ? 'measured' : 'estimated'}${detail && ' · '+esc(detail)}</small>`
}

function placement(run: Run) {
  if (run.backend === 'cpu' || !run.layers) return 'processor only'
  const all = run.reportedLayers ?? run.layers
  return run.cpuExperts ? `GPU, ${plural(run.cpuExperts,'expert block')} on the processor` : `${all} GPU layers`
}

type Cell = {value: string, unit?: string, tag: string, bar?: string, low?: string, high?: string} | undefined
interface Scale { speed: number, memory: number }

function cells(row: Row, need: Memory | undefined, scale: Scale): Record<Metric,Cell> {
  const {speed,answers} = row
  const code = bestCoding(row)
  return {
    coding: code && {value:`${code.solved} of ${code.attempts}`, bar:share(code.solved,code.attempts),
      tag:tag(true,code.client.title)},
    answers: answers ? {value:`${answers.passed} of ${answers.expected}`, bar:share(answers.passed,answers.expected),
      tag:tag(true,tests[answers.level].title.toLowerCase()+' test')} : undefined,
    speed: speed ? {value:rate(speed.writing.median), unit:'tokens/s', bar:share(speed.writing.median,scale.speed),
      ...(speed.samples > 1 && {low:share(speed.writing.min,scale.speed), high:share(speed.writing.max,scale.speed)}),
      tag:tag(true,speed.run.method === own ? plural(speed.samples,'test') : 'llama-bench')} : undefined,
    memory: need && {value:inGiB(need.bytes), unit:'GiB', bar:share(need.bytes,scale.memory),
      tag:tag(need.measured,need.pool)},
  }
}

function cell(metric: Metric, active: boolean, data: Cell) {
  const label = `<span class="cell-label" aria-hidden="true">${metrics[metric]}</span>`
  if (!data) return `<td role="cell" class="metric" data-active="${active}">${label}<span class="untested">Not tested</span></td>`
  const range = data.low ? `<i class="range" style="left:${data.low};right:calc(100% - ${data.high})"></i>` : ''
  return `<td role="cell" class="metric" data-active="${active}">${label}
    <span class="amount-line">${data.value}${data.unit ? ` <small>${data.unit}</small>` : ''}</span>
    <span class="meter-line" aria-hidden="true"><i style="width:${data.bar}"></i>${range}</span>${data.tag}</td>`
}

function finding(metric: Metric, ranked: Ranked[], needs: (row: Row) => Memory | undefined) {
  const first = ranked.filter(r => r.place === 1)
  const top = first[0]?.row
  if (!top) return 'Nothing measured for this yet.'
  const name = esc(top.title)
  switch (metric) {
    case 'coding': {
      const c = bestCoding(top)!
      return c.solved ? `${name} solved ${c.solved} of ${c.attempts} coding repairs.` : 'No model finished a coding repair here.'
    }
    case 'answers': {
      const {passed,expected} = top.answers!
      return first.length > 1 ? `${first.length} setups tie at ${passed} of ${expected} answers.` : `${name} got ${passed} of ${expected} answers right.`
    }
    case 'speed': return `${name} writes ${rate(top.speed!.writing.median)} tokens a second.`
    case 'memory': return `${name} needs ${inGiB(needs(top)!.bytes)} GiB, the least here.`
  }
}

const notes: Record<Metric,string> = {
  coding: 'Ranked by repairs solved in every round, then by total solved. Hidden tests decide what counts.',
  answers: 'Ranked by the longest chat test. Shorter tests are listed without a place.',
  speed: 'Median writing speed after an empty prompt. The thin line runs from the slowest test to the fastest.',
  memory: 'Extra memory in use at the peak of a test. Less is better.',
}

/** The simplest true sentence about two setups. Mixed methods get no claim. */
export function verdict(a: Row, b: Row) {
  const [x,y] = [a.speed,b.speed]
  const parts: {side: string, text: string}[] = []
  const add = (side: string, text: string) => parts.push({side,text})
  if (x && y && x.run.method === y.run.method && x.run.output === y.run.output) {
    const [fast,slow,side] = x.writing.median >= y.writing.median ? [x,y,'A'] : [y,x,'B']
    const gap = Math.round(100*(fast.writing.median/slow.writing.median-1))
    const overlap = fast.writing.min <= slow.writing.max
    if (gap < 3 || overlap) add('Both','write at about the same speed')
    else add(side,`writes ${gap >= 100 ? number(fast.writing.median/slow.writing.median)+' times as fast' : gap+'% faster'}`)
  } else if (x && y) add('The speeds','came from different test methods, so they don’t compare')
  const [c,d] = [bestCoding(a),bestCoding(b)]
  if (c && d && c.attempts === d.attempts) {
    if (c.solved === d.solved) add('Both',`solved ${c.solved} of ${c.attempts} repairs`)
    else add(c.solved > d.solved ? 'A' : 'B',`solved ${Math.max(c.solved,d.solved)} repairs to ${Math.min(c.solved,d.solved)}`)
  } else if (a.answers && b.answers && a.answers.level === b.answers.level) {
    const [p,q] = [a.answers.passed,b.answers.passed]
    if (p === q) add('Both',`got ${p} of ${a.answers.expected} answers right`)
    else add(p > q ? 'A' : 'B',`got ${Math.max(p,q)} answers right to ${Math.min(p,q)}`)
  }
  const [first,then] = parts
  if (!first) return ''
  if (!then) return `${first.side} ${first.text}.`
  return first.side === then.side ? `${first.side} ${first.text} and ${then.text}.` : `${first.side} ${first.text}. ${then.side} ${then.text}.`
}

type Lane = {value: number, text: string, tag: string} | undefined
function duel(title: string, note: string, lanes: [Lane,Lane], whole?: number) {
  if (!lanes[0] && !lanes[1]) return ''
  const top = whole ?? Math.max(lanes[0]?.value ?? 0,lanes[1]?.value ?? 0)
  return `<div class="duel"><h3>${title} <small>${note}</small></h3>${lanes.map((lane,i) =>
    `<div class="lane" data-side="${'ab'[i]}"><b>${'AB'[i]}</b>${lane ?
      `<span class="lane-bar"><i style="width:${share(lane.value,top)}"></i></span><strong>${lane.text}</strong>${lane.tag}` :
      '<span class="untested">Not tested</span>'}</div>`).join('')}</div>`
}

function comparison(a: Row, b: Row, need: (row: Row) => Memory | undefined) {
  const pair = [a,b]
  const both = (pick: (row: Row) => Lane) => pair.map(pick) as [Lane,Lane]
  const repeats = (r: Row) => r.speed!.run.method === own ? plural(r.speed!.samples,'test') : 'llama-bench'
  const spread = (value: (s: Speed) => Spread | null, text: (n: number) => string) => both(r => {
    const s = r.speed && value(r.speed)
    return s ? {value:s.median, text:text(s.median), tag:tag(true,repeats(r))} : undefined
  })
  const [ma,mb] = [need(a),need(b)]
  const samePool = !ma || !mb || ma.pool === mb.pool
  const levels = !a.answers || !b.answers || a.answers.level === b.answers.level
  return `<p class="versus-finding">${esc(verdict(a,b))}</p>
    <div class="duels">
      ${duel('Writing','tokens/s, more is better',spread(s => s.writing,rate))}
      ${duel('First token','less is better',spread(s => s.firstMs,duration))}
      ${duel('Coding repairs','more is better',both(r => {
        const c = bestCoding(r)
        return c && {value:c.solved/c.attempts, text:`${c.solved} of ${c.attempts}`, tag:tag(true,c.client.title)}
      }),1)}
      ${duel('Answers',levels ? 'more is better' : 'different tests',both(({answers:x}) =>
        x ? {value:x.passed/x.expected, text:`${x.passed} of ${x.expected}`, tag:tag(true,tests[x.level].title.toLowerCase()+' test')} : undefined),1)}
      ${duel(samePool ? (ma ?? mb)?.pool ?? 'Memory' : 'Memory','less is better',both(r => {
        const m = need(r)
        return m && {value:m.bytes, text:size(m.bytes), tag:tag(m.measured,samePool ? '' : m.pool)}
      }))}
      ${ma?.pool === 'GPU memory' && mb?.pool === 'GPU memory' ? duel('RAM','less is better',spread(s => s.ram,size)) : ''}
    </div>`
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
    <p class="film-note">Loaded in ${seconds(t.promptMs)}. First token after ${duration(first-t.promptMs)}. Wrote ${written}.${peak >= 0 ? ` GPU use peaked at ${number(peak)}%.` : ''}</p>
  </figure>`
}

export function boardView(machine: Machine) {
  return `<section class="board">
    <div class="board-head">
      <div><p class="kicker">Measured on this computer</p><h1 id="finding"></h1><p id="scope"></p></div>
      ${liveView(machine,mainGpu(machine))}
    </div>
    <div id="ranking"></div>
    <section id="versus" aria-labelledby="versus-title"></section>
    <section id="films" aria-label="During the test"></section>
    <section id="untested"></section>
  </section>`
}

export class Board {
  private readonly live: Live
  private readonly estimates = new Map<string,Entry>()
  private readonly traces = new Map<string,Promise<Trace | null>>()
  private metric: Metric
  private pair: (string | undefined)[] = []
  private turn = 0

  constructor(private root: HTMLElement, private machine: Machine, private data: Measured, private index: Index | undefined) {
    for (const row of index?.rows ?? []) this.estimates.set(fileKey(row.setup.model).identity,row)
    this.live = new Live(root,mainGpu(machine))
    const saved = preference('rank') as Metric | null
    const has = {coding:data.rows.some(r => r.coding.length), answers:data.rows.some(r => r.answers),
      speed:data.rows.some(r => r.speed), memory:true}
    this.metric = saved && Object.hasOwn(metrics,saved) && has[saved] ? saved :
      (Object.keys(has) as Metric[]).find(k => has[k])!
    this.pair = this.ranked().slice(0,2).map(r => r.row.identity)
    root.addEventListener('click',this.click)
    root.addEventListener('pointermove',this.trace)
    root.addEventListener('pointerout',this.leave)
    this.render()
    this.sample(machine)
  }

  /** Records shown here, for the shared test details and replay. */
  get runs() {
    return this.data.rows.flatMap(r => r.speed ? [r.speed.run,...(r.speed.recording ? [r.speed.recording] : [])] : [])
  }

  dispose() {
    this.turn++
    this.root.removeEventListener('click',this.click)
    this.root.removeEventListener('pointermove',this.trace)
    this.root.removeEventListener('pointerout',this.leave)
  }

  private need = (row: Row) => memory(row,this.estimates.get(row.identity),this.machine.unified)
  private ranked() { return rank(this.data.rows,this.metric,this.need) }
  private find(id?: string) { return this.data.rows.find(r => r.identity === id) }

  private click = (event: Event) => {
    const el = (event.target as Element).closest<HTMLElement>('[data-rank],[data-pick],[data-span]')
    if (!el) return
    if (el.dataset.span) {
      this.reply = el.dataset.span === 'reply'
      this.draw()
      this.root.querySelector<HTMLElement>(`[data-span="${el.dataset.span}"]`)?.focus({preventScroll:true})
      return
    }
    const {rank:metric,pick,file} = el.dataset
    if (metric) {
      this.metric = metric as Metric
      savePreference('rank',metric)
    } else if (file) {
      const slot = pick === 'a' ? 0 : 1
      // Choosing the other side's setup swaps them instead of comparing it with itself.
      if (this.pair[1-slot] === file) this.pair[1-slot] = this.pair[slot]
      this.pair[slot] = file
    }
    const selector = metric ? `[data-rank="${metric}"]` : `[data-pick="${pick}"][data-file="${file}"]`
    this.render()
    this.root.querySelector<HTMLElement>(selector)?.focus({preventScroll:true})
  }

  private render() {
    const {rows,tests:count,elsewhere} = this.data
    const q = <T extends HTMLElement>(s: string) => this.root.querySelector<T>(s)!
    const gpu = mainGpu(this.machine)
    const hardware = [gpu && device(gpu.name),device(this.machine.cpu)].filter(Boolean).join(' · ')
    const other = elsewhere ? ` ${plural(elsewhere,'saved test')} came from other hardware and ${elsewhere === 1 ? 'isn’t' : 'aren’t'} ranked.` : ''
    if (!rows.length) {
      q('.kicker').textContent = 'Nothing measured yet'
      q('#finding').textContent = 'This kitchen hasn’t cooked anything.'
      q('#scope').textContent = `Every number below is an estimate from the file, not a test on this computer.${other}`
    } else {
      const ranked = this.ranked()
      q('#finding').innerHTML = finding(this.metric,ranked,this.need)
      q('#scope').textContent = `${plural(rows.length,'setup')}, ${plural(count,'saved test')}. ${hardware}.${other}`
      q('#ranking').innerHTML = this.table(ranked)
      this.compare()
    }
    q('#untested').innerHTML = this.untested()
  }

  private table(ranked: Ranked[]) {
    const scale = {speed:Math.max(0,...this.data.rows.map(r => r.speed?.writing.max ?? 0)),
      memory:Math.max(0,...this.data.rows.map(r => this.need(r)?.bytes ?? 0))}
    const columns = Object.keys(metrics) as Metric[]
    let divided = false
    const body = ranked.map(({row,place}) => {
      const parted = place === null && !divided
      if (parted) divided = true
      const data = cells(row,this.need(row),scale)
      const run = row.speed?.run
      const extra = row.speed?.otherSplits ? ` · ${plural(row.speed.otherSplits,'slower split')}` : ''
      const name = run ? `<button class="setup" data-action="record" data-id="${esc(run.id)}">${esc(row.title)}</button>` : `<b class="setup">${esc(row.title)}</b>`
      const pick = (side: 'a' | 'b', i: number) => `<button data-pick="${side}" data-file="${esc(row.identity)}" aria-pressed="${this.pair[i] === row.identity}" aria-label="Compare ${esc(row.title)} ${esc(row.quant)} as ${side.toUpperCase()}">${side.toUpperCase()}</button>`
      return `${parted && ranked[0]!.place !== null ? `<tr role="row" class="divider"><td role="cell" colspan="7">${this.metric === 'answers' ? 'Shorter test or none' : this.metric === 'speed' ? 'Timed another way or not at all' : `No ${metrics[this.metric].toLowerCase()} measurement`}</td></tr>` : ''}
        <tr role="row"><td role="cell" class="place">${place ?? ''}</td>
          <th role="rowheader" scope="row">${name}<small><b>${esc(row.quant)}</b>${run ? ' · '+placement(run)+extra : ''}</small></th>
          ${columns.map(m => cell(m,m === this.metric,data[m])).join('')}
          <td role="cell" class="picks">${pick('a',0)}${pick('b',1)}</td></tr>`
    }).join('')
    return `<div class="rank-bar"><h2 id="rank-label">Rank by</h2>
        <div class="segments" role="group" aria-labelledby="rank-label">${columns.map(m =>
          `<button data-rank="${m}" aria-pressed="${m === this.metric}">${metrics[m]}</button>`).join('')}</div>
        <p>${notes[this.metric]}</p></div>
      <table class="ranking" role="table"><thead role="rowgroup"><tr role="row">
        <th role="columnheader" scope="col"><span class="sr">Place</span></th><th role="columnheader" scope="col">Setup</th>
        ${columns.map(m => `<th role="columnheader" scope="col" ${m === this.metric ? `aria-sort="${m === 'memory' ? 'ascending' : 'descending'}"` : ''}>${metrics[m]}</th>`).join('')}
        <th role="columnheader" scope="col">Compare</th></tr></thead><tbody role="rowgroup">${body}</tbody></table>`
  }

  private compare() {
    const versus = this.root.querySelector<HTMLElement>('#versus')!
    const [a,b] = this.pair.map(id => this.find(id))
    if (!a || !b) {
      versus.innerHTML = '<h2 id="versus-title">A second setup unlocks the comparison</h2><p>Test another file from Home and it lands beside this one.</p>'
    } else {
      const name = (r: Row, side: string) => `<span class="side" data-side="${side}"><b>${side.toUpperCase()}</b> ${esc(r.title)} <small>${esc(r.quant)}</small></span>`
      versus.innerHTML = `<h2 id="versus-title">${name(a,'a')} <span class="against">against</span> ${name(b,'b')}</h2>${comparison(a,b,this.need)}`
    }
    void this.recordings([a,b])
  }

  private async recordings(rows: (Row | undefined)[]) {
    const turn = ++this.turn
    const runs = rows.map(r => r?.speed?.recording ?? undefined)
    const traces = await Promise.all(runs.map(run => {
      if (!run) return null
      let trace = this.traces.get(run.id)
      if (!trace) this.traces.set(run.id,trace = api.replay(run.id).catch(() => null))
      return trace
    }))
    if (turn !== this.turn) return
    this.shown = {rows,runs,traces:traces.map(t => t?.doneMs && t.samples.length ? t : null)}
    this.draw()
  }
  private shown: {rows: (Row | undefined)[], runs: (Run | undefined)[], traces: (Trace | null)[]} = {rows:[],runs:[],traces:[]}
  private reply = true
  private from(t: Trace) { return this.reply ? t.promptMs : 0 }

  private draw() {
    const films = this.root.querySelector<HTMLElement>('#films')!
    const {rows,runs,traces:shown} = this.shown
    const whole = Math.max(0,...shown.map(t => t ? t.doneMs-this.from(t) : 0))
    if (!whole) { films.replaceChildren(); return }
    films.innerHTML = `<div class="films-head"><h2>During the test</h2>
      <div class="segments" role="group" aria-label="Part of the test">
        <button data-span="reply" aria-pressed="${this.reply}">Reply only</button><button data-span="whole" aria-pressed="${!this.reply}">Whole test</button></div>
      <p class="key"><span data-key="use">GPU use, sampled</span><span data-key="held">${this.machine.unified ? 'Shared memory' : 'GPU memory'} in use</span><span data-key="token">Token written</span></p></div>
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
    const parts = this.shown.traces.flatMap((t,i) => {
      if (!t) return []
      const ms = past+this.from(t)
      const side = 'AB'[i]!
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
    if (!this.index || this.index.machine.unavailable) return '<p>Gauge couldn’t check which other files fit. Open Results again to retry.</p>'
    if (!rows.length) return ''
    return `<div class="films-head"><h2>Fits here, not tested</h2><p>No speed is shown until you run a test.</p></div>
      <ul class="waiting-list">${rows.map(({setup:s}) => {
        const cpu = !s.gpu || !s.layers
        const need = cpu || this.machine.unified ? s.ramNeeded : s.gpuNeeded
        return `<li><span><b>${esc(s.model.title)}</b><small>${esc(s.model.quant)}${s.installed ? ' · on disk' : ''}</small></span>
          <span class="need">${size(need)} ${tag(false,this.machine.unified ? 'shared memory' : cpu ? 'RAM' : 'GPU memory')}</span>
          <button class="link" data-action="board-pick" data-id="${esc(s.model.id)}" aria-label="Set up a test for ${esc(s.model.title)} ${esc(s.model.quant)}">Set up a test ${icon('next')}</button></li>`
      }).join('')}</ul>`
  }

  sample(m: Machine) { this.live.sample(m) }
  stale() { this.live.note('Sensor paused. These are the last readings.') }

  entry(id: string) { return [...this.estimates.values()].find(e => e.setup.model.id === id)?.setup.model }
}
