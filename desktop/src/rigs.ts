import { api } from './bridge.js'
import { day, type Index } from './explore-data.js'
import { sources } from './explore-detail.js'
import { duration, esc, expertRequest, number, rate } from './format.js'
import { testTimes } from './local-identities.js'
import { icon } from './icons.js'
import { logo } from './logos.js'
import { rows, sheet } from './panels.js'
import { matchesFile } from './matching.js'
import { isChat, question, tests } from './prediction.js'
import type { Level, Run } from './types.js'

interface Report {
  day: string
  model: string
  identity: string
  build: string
  hardware: {family:string, pool:'system'|'shared'|'graphics', memoryGiB:number|null}
  threads: number
  context: number
  layers: number
  cpuExperts: number
  cache: string
  output: number
  prompt: number
  decodeMilli: number
  firstMs: number | null
  level: Level
  checks: boolean[]
}
const warnings = {
  unusualRate:'The writing speed is outside the review range.',
  unusualDelay:'The reply took over five minutes to start.',
  outsidePeers:'Writing speed is over four times the median of comparable reports or below a quarter of it.',
}
type Flag = keyof typeof warnings | null
interface Observation {
  report: Report
  source: 'project'|'community'
  similarity: 'model'|'capacity'|'other'
  flag: Flag
}
export interface Reports {
  asOf: string, revision: string|null, checkNames: string[], reports: Observation[]
  taskNames?: Partial<Record<Level,string[]>>
}
export interface Preview {payload:string, flag:Flag, duplicate:boolean}

function hardware(r: Report) {
  const {family,pool,memoryGiB} = r.hardware
  const amount = memoryGiB === null ? 'Capacity unknown' : `${number(memoryGiB)}\u00a0GiB ${pool} memory`
  return `${family} · ${amount}`
}

function exactFile(data: Index, r: Report) {
  const model = data.rows.find(e=>e.setup.model.id === r.model)?.setup.model
  return model?.files.map(f=>f.sha256).join('.') === r.identity ? model : undefined
}

function tried(r: Report) {
  return `${r.checks.filter(Boolean).length} of ${tests[r.level].count} passed`
}

function group(data: Index, items: Observation[], source: Observation['source']) {
  const selected = items.filter(item => item.source === source)
  if (!selected.length) return ''
  const title = source === 'project' ? 'Gauge tests' : 'Community reports'
  const same = selected.every(i=>hardware(i.report)===hardware(selected[0]!.report))
  const when = selected.every(i=>i.report.day===selected[0]!.report.day)
  const first = selected[0]!.report
  const sharedLimit = selected.every(i=>i.report.context===first.context)
  return `<section class="rig-group"><div class="catalog-summary"><h3>${title}</h3>
    ${when?`<span class="rig-day">${day(first.day)} UTC</span>`:''}
    ${same?`<span>${esc(hardware(first))}</span>`:''}
    ${sharedLimit?`<span>${number(first.context)}-token limit</span>`:''}
    </div>
    <div class="catalog-results">${selected.map(item=>{
      const r = item.report
      const model = exactFile(data,r)
      if (!model) return ''
      const t = tests[r.level]
      const missed = t.count - r.checks.length
      const match = item.similarity==='capacity' ? 'Similar capacity' : ''
      const notes = [same?'':hardware(r),when?'':day(r.day)+' UTC',match,item.flag?warnings[item.flag]:''].filter(Boolean)
      return `<button class="catalog-row rig-row" data-index="report" data-id="${data.rigs.reports.indexOf(item)}" aria-haspopup="dialog">
        ${logo(model.title)}<span><strong>${esc(model.title)}</strong><small>${esc(model.quant)}${sharedLimit?'':` · ${number(r.context)}&nbsp;tokens`}</small>
          ${notes.length ? `<small>${esc(notes.join(' · '))}</small>` : ''}</span>
        <span>${rate(r.decodeMilli/1000)} tokens/s<small>${r.firstMs===null?'Start time unknown':duration(r.firstMs)+' to start'}</small></span>
        <span class="reading">${tried(r)}<small>${t.title} · ${missed?missed+' skipped':'All attempted'}</small></span>${icon('next')}</button>`
    }).join('')}</div></section>`
}

function groups(data: Index, items: Observation[]) {
  return group(data,items,'community') + group(data,items,'project')
}

function candidates(data: Index, history: Run[]) {
  return history.filter((r): r is Run & {checkLevel:Level} =>
    r.id.startsWith('local-') && r.hasTrace === true && !!r.checkLevel && !!r.verdict && r.verdict.grade!=='ungraded' &&
    data.rows.some(row=>matchesFile(r,row.setup.model)))
}

export function rigView(data: Index, history: Run[]) {
  const all = data.rigs.reports
  const regular = all.filter(i=>!i.flag)
  const matches = regular.filter(i=>i.similarity!=='other')
  const exact = matches.filter(i=>i.similarity==='model').length
  const others = regular.filter(i=>i.similarity==='other')
  const flagged = all.filter(i=>i.flag)
  const only = others[0]?.report
  const missing = only && others.every(i=>hardware(i.report)===hardware(only)) ?
    `No close match yet. Reports so far cover ${esc(hardware(only))}.` :
    'No close match yet. A comparison needs the same kind of memory and a similar capacity.'
  const share = candidates(data,history).length > 0
  const intro = !all.length ? 'No reviewed reports yet.' + (share ? ' Preview your own test before deciding whether to share it.' : '') :
    data.machine.unavailable ? 'Gauge couldn’t match your hardware. You can still read the reports.' :
    !regular.length ? 'Every report has a reading outside the comparison range.' :
    !matches.length ? missing :
    exact===matches.length ? 'The GPU model and memory size match yours. Your speed may differ.' :
    'These computers have similar memory capacity. The processors may differ.'
  const extra = (title:string, rows:Observation[])=>rows.length ?
    `<details class="rig-more"><summary>${title} · ${number(rows.length)}</summary>${groups(data,rows)}</details>` : ''
  return `${share?'<button class="secondary" data-index="preview" aria-haspopup="dialog">Preview my result</button>':''}</div>
    <p class="catalog-why">${intro}</p>
    ${data.rigs.revision!==data.cache.revision?`<p class="rig-note">No updated reports. Showing the copy from ${day(data.rigs.asOf)}.</p>`:''}
    ${groups(data,matches)}
    ${extra(data.machine.unavailable ? 'Reports' : 'Other hardware',others)}
    ${extra('Unusual readings kept separate',flagged)}
    <p class="rig-note">${!all.some(i=>i.source==='community') && all.length?'No community reports yet. ':''}${share ?
      'Only your own tests count toward your verdict.' :
      'Run a test on Home to preview a report. Sharing is optional.'}</p>
    ${share?'':`<button class="link" data-action="home">Back to Home ${icon('next')}</button>`}`
}

export function reportSheet(data: Index, index: number) {
  const item = data.rigs.reports[index]
  if (!item) return
  const r = item.report
  const model = exactFile(data,r)
  if (!model) return
  const t = tests[r.level]
  const names = isChat(r.level) ? data.rigs.checkNames.slice(0,t.count) : data.rigs.taskNames?.[r.level]
  const from = item.source==='project' ? 'Gauge test' : 'Community report'
  const reason = item.similarity==='model' ? 'Same GPU model and rounded capacity. Drivers and open apps can change the result.' :
    item.similarity==='capacity' ? 'Memory sizes are within one eighth of the smaller total. The processor may differ.' :
    'Gauge couldn’t confirm a close hardware match.'
  const count = t.count - r.checks.length
  const next = data.choices.context===r.context ? 'Check the fit on your computer before testing.' :
    `Your estimate uses your current limit of ${number(data.choices.context)}\u00a0tokens.`
  sheet(model.title,`<p>${from} · ${day(r.day)} UTC</p>
    <h3>${esc(hardware(r))}</h3>
    <p>${item.flag?warnings[item.flag]:reason}</p>
    ${rows([['Writing speed',rate(r.decodeMilli/1000)+' tokens/s'],['Reply starts after',duration(r.firstMs)],['Conversation limit',number(r.context)+' tokens']])}
    <h3>${t.title} checks · ${tried(r)}</h3>
    ${count?`<p>Testing stopped after ${r.checks.filter(pass=>!pass).length} misses. ${count} skipped.</p>`:''}
    ${item.flag?'':`<p>This report won’t count toward your verdict. ${next}</p>
    <div class="actions"><button class="primary" data-index="model" data-id="${esc(r.model)}">Check fit here ${icon('next')}</button></div>`}
    ${names?.length === t.count ? `<dl>${names.map((name,i)=>`<div><dt>${esc(question(name))}</dt>
      <dd${r.checks[i]===false?' class="obstacle"':''}>${i>=r.checks.length?'Skipped':r.checks[i]?'Passed':'Missed'}</dd></div>`).join('')}</dl>` :
      '<p>Individual question names are unavailable for this test.</p>'}
    <details><summary>Test settings and file hash</summary>
      ${rows([['llama.cpp',r.build],['Processor threads',String(r.threads)],['GPU layers requested',String(r.layers)],
        ['CPU expert request',expertRequest(r.cpuExperts)],['Cache',r.cache.toUpperCase()],
        ['Writing sample',`${r.prompt} tokens in · ${r.output} out`]])}
      <p class="hash">${esc(r.identity)}</p>
    </details>`, model.quant)
}

const form = 'https://github.com/ahmadbasyouni10/gauge/issues/new?template=rig.yml'

function showPreview(area: HTMLElement, preview: Preview, data: Index, run: Run, stamp: string) {
  const {payload,duplicate,flag} = preview
  const r: Report = JSON.parse(payload)
  const m = exactFile(data,r)
  if (!m || r.identity!==run.identity || r.level!==run.checkLevel || r.decodeMilli!==Math.round(run.decode*1000) ||
      r.day!==new Date(run.at).toISOString().slice(0,10) || r.checks.length!==run.checks.length ||
      r.checks.some((pass,i)=>pass!==run.checks[i]?.passed)) {
    throw new Error('This test changed. Reopen Models before sharing.')
  }
  const warning = duplicate ? 'This exact report is already in the index.' : flag ? warnings[flag]+' Check the measurement before sharing.' : ''
  area.innerHTML = `<h3>${esc(m.title)} · ${esc(m.quant)}</h3>
    <p>${esc(stamp)} local<br>${tests[r.level].title} · ${tried(r)} · ${rate(r.decodeMilli/1000)} tokens/s</p>
    <p>Includes hardware, settings, speed and checks. No usernames, paths or chat text. Nothing is sent.</p>
    <textarea readonly spellcheck="false" aria-label="Exact report in JSON"></textarea>
    ${warning?`<p>${warning}</p>`:`<div class="actions"><button class="primary">${icon('copy')} Copy report</button></div>
      <p role="status" class="folder-status"></p>
      <h3>To submit for review</h3><p>Paste just this report into the blank form. GitHub shows your username beside the public report.</p>
      ${sources([{title:'Open GitHub form',url:form}])}`}`
  const field = area.querySelector('textarea')!
  field.value = payload
  const button = area.querySelector<HTMLButtonElement>('.primary')
  button?.addEventListener('click',async ()=>{
    const note = area.querySelector<HTMLElement>('.folder-status')!
    const following = () => document.activeElement===button || document.activeElement===document.body
    button.disabled = true
    try {
      await navigator.clipboard.writeText(payload)
      if (!field.closest('dialog[open]')) return
      note.textContent = 'Report copied. Nothing was submitted to GitHub.'
      if (following()) note.scrollIntoView({block:'nearest'})
    } catch {
      if (!field.closest('dialog[open]')) return
      if (!following()) {
        note.textContent = 'Gauge couldn’t copy the report. Select the report and copy it manually.'
        return
      }
      // Keep the shortcut beside the selection on short screens.
      const {platform} = data.machine
      const shortcut = platform==='macos' ? '⌘C' : platform==='windows' || platform==='linux' ? 'Ctrl+C' : ''
      field.after(note)
      note.textContent = 'Gauge couldn’t copy the report. ' + (shortcut ? `Press ${shortcut} to copy the selection.` : 'Copy the selected report.')
      field.focus({preventScroll:true})
      field.select()
      field.scrollIntoView({block:'nearest'})
      note.scrollIntoView({block:'nearest'})
    } finally {
      button.disabled = false
      if (field.closest('dialog[open]') && following()) button.focus({preventScroll:true})
    }
  })
}

export function previewSheet(data: Index, history: Run[], dialog: HTMLDialogElement) {
  const runs = candidates(data,history)
  if (!runs.length) return
  const times = testTimes(runs)
  sheet('Preview my result',`<label class="rig-pick">Completed test
    <select>${runs.map((r,i)=>{
      // Keep the difference in sight even if the native picker clips the end.
      const {stamp,repeated} = times[i]!
      const name = `${tests[r.checkLevel].title} · ${r.title} · ${r.quant}`
      return `<option value="${i}">${esc(repeated ? stamp+' · '+name : name+' · '+stamp)}</option>`
    }).join('')}</select></label>
    <div class="rig-preview"></div>`)
  const select = dialog.querySelector('select')!
  const area = dialog.querySelector<HTMLElement>('.rig-preview')!
  let serial = 0
  const load = async ()=>{
    const index = select.selectedIndex
    const run = runs[index]
    if (!run) return
    const turn = ++serial
    const active = () => turn === serial && dialog.open && area.isConnected
    area.innerHTML = '<p role="status">Checking this test against the recording…</p>'
    try {
      const preview = await api.previewRig(run.id)
      if (active()) showPreview(area,preview,data,run,times[index]!.stamp)
    } catch (e) {
      if (active()) area.innerHTML = `<p role="alert">${esc(e instanceof Error ? e.message : e)}</p>`
    }
  }
  select.addEventListener('change',load)
  void load()
}
