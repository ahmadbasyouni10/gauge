import { api } from './bridge.js'
import { appsBlocked, blocked, device, duration, esc, findGpu, graphicsBlocked, memorySize, number, rate, time } from './format.js'
import { icon } from './icons.js'
import { rows, sheet } from './panels.js'
import { changes, tests } from './prediction.js'
import type { Choices, Home, Run } from './types.js'

interface Reading {
  id: string
  at: number
  apps: string[]
  decode: number
  firstMs: number | null
  ramFree: number | null
  graphicsFree: number | null
  passed: number
  attempted: number
  expected: number
}

export type Comparison =
  | {kind:'unavailable', reason:Exclude<NonNullable<Run['environment']>['status'],'stable'>}
  | {kind:'single', selected:Reading}
  | {kind:'pair', fewer:Reading, more:Reading, shared:boolean, driverChecked:boolean}

const groups: Record<string,[label:string,phrase:string]> = {
  browser:['Browser','a browser'], 'voice chat':['Voice chat','a voice chat app'],
  editor:['Editor','an editor'], music:['Music','a music app'], rendering:['Rendering apps','a rendering app'],
  streaming:['Streaming apps','a streaming app'], game:['Game','a game'], inference:['AI runtime','an AI runtime'],
  'another inference app':['Second AI runtime','another AI runtime'],
}

function names(apps: string[]) {
  return apps.map(app => Object.hasOwn(groups,app) ? groups[app]![0] : 'Other').join(', ') || 'No recognized app groups'
}

const scope = 'Gauge checks for common browsers, editors, music, calls, games, streaming, rendering and AI apps. It saves categories locally. It can’t see tabs, tell how busy an app is or detect every program.'

export function openApps(h: Home) {
  const m = h.machine
  const issue = m.busy ? 'Wait until the game or heavy graphics work ends. Gauge won’t close anything.' :
    appsBlocked(h.setup.blocked) ? blocked(h) :
    !m.appsKnown || m.unavailable || h.setup.blocked === 'sensor' ? 'Gauge needs a reliable app reading to compare tests. Refresh Home to check again.' :
    m.apps.includes('inference') ? 'Another AI runtime is open. Wait for it to finish, then refresh Home.' : ''
  const run = h.history.find(r => r.checkLevel === h.choices.level && r.environment &&
    r.environment.platform === m.platform && r.environment.arch === m.arch && r.environment.threads === m.threads &&
    !changes(h.setup,r,m).length)
  const action = run ? `<button class="link" data-action="conditions" data-id="${esc(run.id)}">See the last ${tests[h.choices.level].title} test ${icon('next')}</button>` :
    issue ? '' : '<button class="link" data-action="close">Back to the recommendation</button>'
  sheet('How open apps affect speed', `<p class="app-caption" id="app-check">Last app check · ${stamp(m.at)}</p>
    <h3 id="app-groups">${esc(appGroups(h))}</h3>
    <p class="app-status" role="status">${issue || 'Test with your usual apps open. Then open or close one kind of app. Save your work before closing anything. In the result, choose “How open apps affect speed”.'}</p>
    <div class="app-space record-actions">${issue ? '<button class="primary" data-action="refresh">Refresh Home</button>' : ''}${action}</div>
    <details><summary>What Gauge can see</summary><p>${scope}</p>
    <p>The estimate uses memory free at the time of the check. Your current setting keeps ${memorySize(h.setup.reserveRam)} of ${m.unified?'shared memory':'RAM'}${h.setup.reserveGpu ? ` and ${memorySize(h.setup.reserveGpu)} on the graphics card` : ''} for other apps.</p></details>`)
}

function appGroups(h: Home) {
  const m = h.machine
  return m.appsKnown && !m.unavailable ? names(m.apps) : 'App activity unavailable'
}

export function withdrawAppCheck(dialog: HTMLDialogElement, h: Home, message: string) {
  dialog.querySelector('#app-check')!.textContent = 'Last app check · '+stamp(h.machine.at)
  dialog.querySelector('#app-groups')!.textContent = appGroups(h)
  dialog.querySelector('.app-status')!.textContent = message
  const actions = dialog.querySelector('.app-space')!
  if (actions.querySelector('[data-action="refresh"]')) return
  // Keep focus on Back when present, or leave the saved test link in place.
  const button = actions.querySelector<HTMLButtonElement>('[data-action="close"]') ?? document.createElement('button')
  button.className = 'primary'
  button.dataset.action = 'refresh'
  button.textContent = 'Refresh Home'
  if (!button.isConnected) actions.prepend(button)
}

function stamp(at: number, withDay = true) {
  const clock = new Date(at).toLocaleTimeString('en-GB',{hour12:false})
  return withDay ? `${time(at,true)} · ${clock}` : clock
}

function finding(a: Reading, b: Reading) {
  const seconds = (r:Reading) => 500 / r.decode
  const extra = Math.abs(seconds(a)-seconds(b))
  if (duration(seconds(a)*1000)===duration(seconds(b)*1000)) {
    return `Same speed both times: about ${duration(seconds(a)*1000).replace(' ','\u00a0')} to write 500 tokens.`
  }
  if (extra < .1) return 'The estimates for 500 tokens differ by less than 0.1 s.'
  const difference = seconds(b) > seconds(a) ? 'longer' : 'less'
  const wait = extra < 90 ? `${number(extra)} s` : `${number(extra/60)} min`
  return `With more app groups open, a 500-token reply would take about ${wait} ${difference}.`
}

function pair(p: Extract<Comparison,{kind:'pair'}>, run: Run) {
  const {fewer:a,more:b} = p
  const values = [a,b]
  const original = values.find(row=>row.id===run.repeatOf)
  const daysDiffer = time(a.at,true)!==time(b.at,true)
  const selection = original ? `The test at ${stamp(run.at,daysDiffer)} repeated the one at ${stamp(original.at,daysDiffer)}.` :
    'Gauge picked the closest match within seven days.'
  const heading = (r: Reading) => `<th scope="col">${esc(names(r.apps))}<small>${stamp(r.at)}</small>
    ${r.id === run.id ? '<small class="selected">Selected test</small>' : ''}</th>`
  const line = (label:string, value:(r:Reading)=>string) => `<tr><th scope="row">${label}</th>
    ${values.map(r=>`<td>${esc(value(r))}</td>`).join('')}</tr>`
  const free = (n:number|null)=>n == null ? 'Unavailable' : memorySize(n)
  const later = (r:Reading) => `${r.passed} of ${r.attempted}${r.attempted < r.expected ? ` · ${r.expected-r.attempted} skipped` : ''}`
  return `<p class="app-finding">${finding(a,b)}</p>
    <p>Based on 128 tokens after startup. Other background activity can also change the result.</p>
    <table class="app-pair" aria-label="Two recorded writing tests">
      <thead><tr><th scope="col">App groups detected</th>${values.map(heading).join('')}</tr></thead>
      <tbody>${line('Writing',r=>rate(r.decode)+' tokens/s')}
        ${line('Reply starts after',r=>duration(r.firstMs))}
        ${line('500 tokens, est.',r=>duration(500_000/r.decode))}
        ${line(p.shared ? 'Shared memory free' : 'Free RAM',r=>free(r.ramFree))}
        ${run.layers && !p.shared ? line('Free GPU memory',r=>free(r.graphicsFree)) : ''}
        ${line('Checks passed',later)}
      </tbody>
    </table>
    <p class="app-caption">Memory was measured before loading. The answer checks ran after the writing test.</p>
    <details><summary>Why these tests match</summary>
      <p>Same computer, file, runtime, settings, prompt and test level. ${esc(selection)} One test had all the app groups in the other, plus at least one more.</p>
      ${!p.driverChecked && run.layers ? '<p>The graphics driver version was unavailable in both runs.</p>' : ''}
      <p>${scope}</p>
    </details>`
}

function single(r: Reading, repeat:boolean, missingBaseline:boolean) {
  return `<p class="app-finding">${missingBaseline ? 'The test you chose no longer matches.' :
    repeat ? 'Run this test with different apps open.' : 'No matching test within seven days.'}</p>
    ${rows([['App groups detected',names(r.apps)],['Writing',rate(r.decode)+' tokens/s'],['Measured',stamp(r.at)]])}
    ${repeat ? `<p data-repeat-hint>Repeat this test within seven days. ${r.apps.length ?
      'Save your work and close one app group, or open a new one.' : 'Try opening a browser or your music player first.'}</p>
    <p data-repeat-hint>Leave the apps open through the test. Gauge won’t close them.</p>` : ''}`
}

const reasons = {
  changed:'The apps changed during this test. Run it again with the same apps open from start to finish.',
  conflict:'A game or another AI runtime was visible. Wait for it to finish before testing again.',
  device:'Gauge couldn’t verify the same graphics device and driver throughout this test. Run a fresh test on Home.',
  unknown:'Gauge couldn’t verify the apps throughout the writing test. Try again when the computer is idle.',
  missing:'This test doesn’t have a complete, comparable recording. Run a new test with answer checks.',
}

function modelId(h:Home,r:Run) {
  if (h.reviewable && Object.hasOwn(h.reviewable,r.id)) return h.reviewable[r.id]
  return h.setup.model.files.map(f=>f.sha256).join('.') === r.identity ? h.setup.model.id : undefined
}

export async function compareApps(h: Home, r: Run, dialog:HTMLDialogElement) {
  const title = 'How open apps affect speed'
  const back = `<button class="link" data-action="record" data-id="${esc(r.id)}">${icon('back')}Test details</button>`
  sheet(title, '<p data-comparing role="status">Checking saved recordings…</p>')
  const pending = dialog.querySelector('[data-comparing]')!
  try {
    const result = await api.compareApps(r.id)
    if (!dialog.open || !pending.isConnected) return
    const platform = r.environment?.platform
    const os = platform==='windows'?'Windows':platform==='macos'?'macOS':platform==='linux'?'Linux':''
    const label = [r.title, r.quant, tests[r.checkLevel!].title, device(r.gpu || r.cpu), os]
    const identity = `<p class="app-caption">${label.filter(Boolean).map(esc).join(' · ')}</p>`
    if (result.kind === 'unavailable') return sheet(title,`${identity}<p>${reasons[result.reason]}</p>${back}`)
    const selected = result.kind==='single' ? result.selected : [result.fewer,result.more].find(item=>item.id===r.id)
    if (selected?.id !== r.id || selected.at !== r.at || !Number.isFinite(selected.decode) ||
        Math.abs(selected.decode-r.decode) > r.decode * Number.EPSILON * 4 ||
        !sameGroups(selected.apps,r.apps)) throw new Error('The recording changed.')
    const repeat = !!modelId(h,r) && r.at <= Date.now() && Date.now()-r.at < 7*86400000
    const body = result.kind==='single' ? single(selected,repeat,!!r.repeatOf) : pair(result,r)
    sheet(title,`${identity}${body}
      ${repeat ? `<p class="app-status" role="status"></p><div class="app-space"><button class="${result.kind==='single'?'primary':'link'}" data-action="repeat-apps" data-id="${esc(r.id)}">Review repeat test ${icon('next')}</button>${back}</div>` :
        result.kind === 'single' ? `<p class="app-status">Choose a current setup on Home to start a new comparison.</p><div class="app-space"><button class="primary" data-action="home">Back to Home</button>${back}</div>` : back}`)
  } catch {
    if (dialog.open && pending.isConnected) sheet(title,`<p role="alert">Couldn’t compare the saved tests. Reopen Test history and try again.</p>${back}`)
  }
}

function subset(a:string[],b:string[]) { return a.every(s=>b.includes(s)) }
function sameGroups(a:string[],b:string[]) { return a.length===b.length && subset(a,b) }

type RepeatIssue = {issue:'setup'|'graphics'|'paused'|'groups', message:string}

// Review the same recording on each quote, including after changing folders.
// Native review verifies the recording. The app also needs a different, nested
// set of app groups before it can offer to run the comparison.
export async function repeatQuote(choices:Choices, r:Run):Promise<Home|RepeatIssue> {
  const next = await api.home(choices,r.id)
  if (!next) return {issue:'setup',message:'Gauge couldn’t verify the same setup. Start a new comparison on Home.'}
  const {setup:s,machine:m} = next
  const reason = blocked(next)
  if (reason) return {issue:graphicsBlocked(s.blocked) ? 'graphics' : 'paused',message:reason}
  if (!m.appsKnown || m.unavailable) return {issue:'paused',message:'Gauge can’t check open apps right now.'}
  if (m.apps.includes('inference')) return {issue:'paused',message:'Another AI runtime is open. Wait for it to finish.'}
  const env = r.environment
  const device = s.gpu ? findGpu(m,s) : undefined
  if (!env || changes(s,r).length || next.choices.level!==r.checkLevel || m.arch!==env.arch ||
      m.platform!==env.platform || m.cpu!==r.cpu || m.threads!==env.threads ||
      (s.gpu && (!device || device.driver!==env.driver))) {
    return {issue:'setup',message:'This computer or the setup has changed. Start a new comparison on Home.'}
  }
  if (sameGroups(m.apps,r.apps)) {
    return {issue:'groups',message:'Still the same app groups. Open or close one kind of app and check again.'}
  }
  if (!subset(m.apps,r.apps) && !subset(r.apps,m.apps)) {
    return {issue:'groups',message:`${names(m.apps)} now. Keep the earlier groups open and add one, or close one without adding another.`}
  }
  return {...next,repeatOf:r.id}
}

export async function repeatApps(h:Home, r:Run, button:HTMLButtonElement, dialog:HTMLDialogElement):Promise<Home|undefined> {
  const id=modelId(h,r)
  const env = r.environment
  const message=dialog.querySelector<HTMLElement>('.app-status')
  if (!id || !r.checkLevel || !r.context || !env || !message || button.disabled) return
  const current = ()=>dialog.open && message.isConnected && button.isConnected
  const unavailable = (reason:string, useAuto=false)=>{
    const hints=dialog.querySelectorAll('[data-repeat-hint]')
    if (hints.length) {
      dialog.querySelector('.app-finding')!.textContent='Can’t repeat these test settings'
      hints.forEach(el=>el.remove())
    }
    message.textContent=reason
    button.textContent=useAuto ? 'Use Auto on Home' : 'Back to Home'
    button.dataset.action=useAuto ? 'reset' : 'home'
  }
  const regular = Math.min(12, Math.ceil(env.threads/2))
  const choices:Choices = {...h.choices, repairEngine:false, selected:id, layers:r.layers, level:r.checkLevel, context:r.context,
    priority:r.threads===regular ? (h.choices.priority==='quiet' ? 'balanced' : h.choices.priority) : 'quiet'}
  button.disabled = true
  message.textContent = 'Checking memory, apps and the model file…'
  try {
    const next=await repeatQuote(choices,r)
    if (!current()) return
    if (!('issue' in next)) return next
    dialog.querySelectorAll<HTMLElement>('[data-repeat-hint]').forEach(el=>el.hidden=next.issue==='paused')
    if (next.issue==='setup' || next.issue==='graphics') unavailable(next.message,next.issue==='graphics')
    else message.textContent=next.message
  } catch {
    if (current()) message.textContent='Couldn’t check the setup again. Reopen Home to check the available models.'
  } finally {
    if (current()) {
      button.disabled=false
      if (message.textContent) button.parentElement?.scrollIntoView({block:'nearest'})
    }
  }
}

export function repeatNote(h:Home, r:Run) {
  const list = new Intl.ListFormat('en')
  const seen = (apps:string[]) => list.format(apps.map(app=>Object.hasOwn(groups,app) ? groups[app]![1] : 'another app')) ||
    'no recognized apps'
  return `Repeat the ${tests[h.choices.level].title} test from ${stamp(r.at)}. Gauge saw ${seen(r.apps)} then. Now it sees ${seen(h.machine.apps)}.`
}
