import { mark } from './steps.js'
import { Board, boardView } from './board.js'
import { attempts, coding, method, pick } from './coding.js'
import { ticket } from './ticket.js'
import { editor, reconnect } from './edit.js'
import { Explorer } from './explore.js'
import { importedSpeed } from './explore-data.js'
import { Xray, xrayView } from './xray.js'
import { api } from './bridge.js'
import type { Job, Status } from './bridge.js'
import { answer } from './message.js'
import { defaults, type Tuning } from './fluid.js'
import { Tuner, tuningPanel } from './tuning.js'
import { Playback, replayFailure, replayView } from './playback.js'
import { Inspector, machineView } from './machine.js'
import { instrumentPanel } from './instrument.js'
import { isChat, loadWarning, revisedBlock, tasks, testName, tests } from './prediction.js'
import { preference, savedLevel, savedPriority, savePreference } from './preferences.js'
import { result } from './results.js'
import { findGpu } from './format.js'
import { Live } from './live.js'
import { fileKey, matchesFile, type FileKey } from './matching.js'
import { localReview, smallerChoice } from './choice.js'
import { protectActivation } from './activation.js'
import { firstAction, inView, settled } from './visibility.js'
import { details, levels, record } from './panels.js'
import { TestHistory } from './history.js'
import { compareApps, openApps, repeatApps, repeatNote, repeatQuote, withdrawAppCheck } from './conditions.js'
import { remember } from './pulse.js'
import { openSearch } from './search.js'
import { Shell } from './shell.js'
import { tooltips } from './tip.js'
import type { ChatLevel, Choices, Home, Level, Machine, Priority, Run } from './types.js'
import { chat, disconnected, evidence, graphicsFailure, installedLabel, interrupted, jobStep, notice, recommendation, sessionCopy, working, wrongCopy, wrongEngine } from './views.js'

const root = document.querySelector<HTMLElement>('#workspace')!
const top = document.querySelector<HTMLElement>('#top')!
const shell = new Shell(top)
const search = document.querySelector<HTMLDialogElement>('#search')!
const announce = document.querySelector<HTMLElement>('#announce')!
const tuning = document.querySelector<HTMLElement>('#tuning')!
let tuner: Tuner | undefined
let settings: Tuning = {...defaults}
const sheet = document.querySelector<HTMLDialogElement>('#sheet')!
const saved = new TestHistory(sheet)
let graph: Xray | undefined
let active: Job | undefined
let sessionId: string | undefined
let launching: Promise<void> | undefined
let playback: Playback | undefined
let recording: {run: Run, model?: string, restore?: () => void} | undefined
let inspector: Inspector | undefined
let explorer: Explorer | undefined
let board: Board | undefined
let running: Live | undefined
let panel: ReturnType<typeof instrumentPanel> | undefined
let home: Home | undefined
type Selection = FileKey & {id?: string, localOnly?: boolean, repeat?: Run}
let selectedFile: Selection | undefined
let detailOffer: Home | undefined
let last: Run | null = null
let previousFailure: Run | undefined
let clearConversation: number | undefined
let view: 'board' | 'explore' | 'ended' | 'coding' | 'edit' | 'loading' | 'home' | 'machine' | 'replay' | 'xray' | 'unknown' | 'test' | 'result' | 'chat' | 'message' = 'loading'
let epoch = 0
let smokeTrial: 'measure' | 'test' | undefined
let light = preference('theme') === 'light'
const choices: Choices = {
  level: savedLevel(),
  priority: savedPriority(),
  reserve: preference('reserve') === 'true', context: 4096, selected: null, layers: null,
}

function rememberLevel(level: Level) {
  choices.level = level
  savePreference('level',level)
  if (isChat(level)) savePreference('chatDepth',level)
}

function chatDepth(): ChatLevel {
  const saved = preference('chatDepth') as Level | null
  return saved && isChat(saved) ? saved : 'quick'
}

// Leaving any of these would drop a running job, a private chat or a fixed simulation.
const held = new Set<string>(['loading','test','chat','ended','unknown','edit'])
const free = () => !!home && !held.has(view) && !inspector?.profile
const canLeave = () => free() && !root.hasAttribute('aria-busy')

function tools() {
  document.documentElement.dataset.theme = light ? 'light' : 'dark'
  // Explore makes its own request, so it can supersede a check that is still running.
  shell.update({view, light, busy:!canLeave(), explore:free(), coding:!!home?.coding, home})
}

function observed(machine: Machine) {
  remember(machine)
  shell.sample(machine)
  return machine
}

function show(page: typeof view, content: string, focus = true, preserveScroll = false) {
  const headerFocus = view === 'loading' && top.contains(document.activeElement) && focusAfterOffer('')
  const skipping = document.activeElement?.matches('.skip')
  window.clearTimeout(clearConversation)
  loadVisibility.disconnect()
  explorer?.dispose()
  explorer = undefined
  board?.dispose()
  board = undefined
  running = undefined
  panel?.dispose()
  panel = undefined
  graph?.dispose()
  graph = undefined
  playback?.dispose()
  playback = undefined
  recording = undefined
  inspector?.dispose()
  inspector = undefined
  if (page !== 'machine' && tuner) closePanel()
  if (page !== 'test' && page !== 'chat' && page !== 'unknown') {
    active = undefined
    sessionId = undefined
  }
  view = page
  announce.textContent = ''
  root.innerHTML = content
  root.removeAttribute('aria-busy')
  tools()
  if (headerFocus) restoreOfferFocus(headerFocus,'')
  else if (focus && !skipping) root.focus({preventScroll: true})
  if (!preserveScroll) window.scrollTo({top: 0})
}

function fail(error: unknown, retry = false) {
  if (smokeTrial) void api.rendered(false, true, 'test')
  const message = error instanceof Error ? error.message : String(error)
  if (retry && message === 'Cannot open saved tests.') {
    show('message',notice('Can’t open test history',
      'Gauge needs the saved tests to check which models already passed here.', 'check'))
    return
  }
  if (retry && home && choices.selected?.startsWith('hub-')) {
    show('message',notice('Can’t verify this Hugging Face file',message,selectedFile?.publisher ? 'publisher' : 'files',true))
    return
  }
  const title = retry ? choices.selected ? 'Could not check this file' : 'Could not check this computer' : active === 'xray' ? 'X-ray stopped'
    : active === 'chat' ? 'Chat couldn’t start' : 'Test stopped'
  show('message', notice(title, message, retry ? 'retry' : 'home', retry && !!choices.selected))
}

function acceptQuote(h:Home) {
  if (choices.repairEngine && !h.choices.repairEngine) choices.repairEngine = false
  home = h
}

function showOffer(h:Home, focus:boolean, preserveScroll:boolean, repeat?:Run) {
  if (sheet.open) sheet.close()
  acceptQuote(h)
  // A repeat can come from an older history page, outside the Home response.
  selectedFile = h.choices.selected ? {...fileKey(h.setup.model),repeat} : undefined
  show('home', recommendation(h,repeat && repeatNote(h,repeat)),focus,preserveScroll)
  watchLoadWarning(h)
  observed(h.machine)
  panel = instrumentPanel(h.machine)
  panel.readings(h.machine, h.setup)
}

// Describe the resolved offer, never the one a late reply tried to replace.
// When opening chat comes first, the duration belongs to the separate retest.
function announceOffer(h: Home) {
  const primary = root.querySelector<HTMLButtonElement>('.decision .primary')!
  const test = root.querySelector('#offer-test')?.textContent
  const reason = root.querySelector('#offer-reason')!.textContent
  const warning = root.querySelector('#offer-load')?.textContent
  const caution = primary.matches('[aria-describedby~="offer-reason"]') ? ` ${reason}` : ''
  const detail = primary.dataset.action === 'test' ? test + caution :
    primary.dataset.action === 'chat' || primary.dataset.action === 'harnesses'
      ? `${root.querySelector('#offer-answers')!.textContent} Retest. ${test}`
      : test ? `${reason} Retest. ${test}` : reason
  const {title, quant} = h.setup.model
  announce.textContent = `Recommendation updated. ${title}, ${quant}. ${primary.textContent}. ${detail}` + (warning ? ' ' + warning : '')
}

// Quoting replaces Home and its header. Respect a Tab press made while Rust was reading the machine.
function focusAfterOffer(fallback: string): string {
  const el = document.activeElement
  if (el === root || el?.matches('.skip')) return ''
  if (!(el instanceof HTMLElement) || !(root.contains(el) || top.contains(el))) return fallback
  if (el.id === 'task') return '#task'
  if (!el.dataset.action || el.matches(':disabled')) return fallback
  return el.localName + ['action','value','id'].map(key => {
    const value = el.dataset[key]
    return value === undefined ? '' : `[data-${key}="${CSS.escape(value)}"]`
  }).join('')
}

function restoreOfferFocus(selector: string, fallback: string) {
  const target = top.querySelector<HTMLElement>(selector) ?? root.querySelector<HTMLElement>(selector)
    ?? (fallback ? root.querySelector<HTMLElement>(fallback) : null) ?? root
  target.focus()
}

function fileChanged() {
  selectedFile = undefined
  choices.selected = choices.layers = null
  choices.repairEngine = false
  if (sheet.open) sheet.close()
  show('message', notice('File changed','The catalog no longer has the same file. Choose again before testing.'))
}

function pendingChoice(checkingFolder = false) {
  const label = root.querySelector<HTMLElement>('.decision .kicker')
  if (!home || !label) return
  const previous = home.choices
  const updated = choices.priority !== previous.priority
  const what = choices.level !== previous.level ? testName(choices.level)
    : updated ? choices.priority + ' mode'
    : choices.reserve !== previous.reserve ? 'memory for other apps' : 'this setup'
  label.textContent = checkingFolder ? 'Checking the model folder…' : `Checking ${what}…`
  announce.textContent = label.textContent
  for (const el of root.querySelectorAll('[data-action="priority"]')) {
    el.setAttribute('aria-pressed', String(el.getAttribute('data-value') === choices.priority))
  }
  const note = root.querySelector('#priority-note')
  if (note && updated) note.textContent = 'Checking which files fit with this preference…'
}

type FolderUpdate = {button: HTMLButtonElement, feedback: string, scroll: number}

// The new quote can insert an X-ray action or change the download explanation.
// Keep the reader's control at the same height, using only the new sheet's data.
function rememberSetup(pickerScroll: number) {
  const previous = detailOffer?.setup
  const opened = [...sheet.querySelectorAll('details[open] summary[id]')].map(el=>el.id)
  const focus = sheet.querySelector<HTMLElement>(':focus:not(:disabled)')
  const {action,id} = focus?.dataset ?? {}
  const selector = focus?.id ? '#'+focus.id : action ?
    `[data-action="${action}"]` + (id ? `[data-id="${CSS.escape(id)}"]` : '') : ''
  const offset = focus?.getBoundingClientRect().top
  const scroll = sheet.scrollTop
  return (h: Home) => {
    if (previous && matchesFile(fileKey(previous.model),h.setup.model)) {
      for (const id of opened) {
        const details = sheet.querySelector('#'+id)?.closest('details')
        if (details) details.open = true
      }
    }
    const target = selector && sheet.querySelector<HTMLElement>(selector)
    if (!target || offset===undefined) {
      if (scroll!==pickerScroll) {
        sheet.scrollTop = scroll
        return
      }
      sheet.querySelector<HTMLElement>('[data-action="models"]')!.focus()
      sheet.querySelector<HTMLElement>('.folder-status')!.scrollIntoView({block:'nearest'})
      return
    }
    target.focus({preventScroll:true})
    sheet.scrollTop = scroll
    sheet.scrollTop += target.getBoundingClientRect().top - offset
  }
}

function pauseOffer() {
  root.setAttribute('aria-busy', 'true')
  tools()
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('button:enabled:not([data-action="priority"])')]
  for (const button of buttons) button.disabled = true
  return buttons
}

async function refresh(restoreFocus?: string, reviewed?: Selection, folder?: FolderUpdate) {
  const turn = ++epoch
  // A retry or an overlapping preference change still means this exact file.
  selectedFile = choices.selected ? reviewed ?? selectedFile : undefined
  const expected = selectedFile
  const repeat = expected?.repeat?.checkLevel === choices.level ? expected.repeat : undefined
  if (view !== 'home' && view !== 'loading') {
    show('loading', expected?.localOnly
      ? '<p class="focus" role="status">Checking the saved copy…</p>'
      : '<p class="waiting" role="status">Checking this setup…</p>')
  }
  const origin = document.activeElement
  pauseOffer()
  const scans = api.pendingModelScans()
  if (view === 'home') pendingChoice(!!scans)
  if (!folder && sheet.open) sheet.close()
  // A folder scan can outlast its sheet, a preference change or even a trip
  // through Explore. Only a quote requested after the scan can enable a test.
  if (scans) void scans.then(()=>{
    if (epoch === turn) void refresh(focusAfterOffer(restoreFocus ?? '') || undefined, expected)
  })
  try {
    const h = repeat ? await repeatQuote(choices,repeat) : await api.review(choices,home)
    if (epoch !== turn) return
    if (scans) {
      // Show a provisional Auto choice on the way back from Explore. Leave
      // a specific file alone until the new location has been checked.
      if (view === 'loading' && !choices.selected && !('issue' in h)) {
        showOffer(h,true,false)
        pauseOffer()
        pendingChoice(true)
      }
      return
    }
    const restoreSetup = folder && sheet.open && sheet.contains(folder.button) && rememberSetup(folder.scroll)
    if (restoreSetup) sheet.close()
    if ('issue' in h) return show('message',notice('Can’t repeat this test',h.message,'retry',true))
    if (expected && (!matchesFile(expected,h.setup.model) || (expected.id && expected.id !== h.setup.model.id))) return fileChanged()
    if (choices.layers === 0 && (h.setup.layers !== 0 || h.setup.backend !== 'cpu' || h.setup.gpu != null)) {
      selectedFile = undefined
      choices.selected = choices.layers = null
      choices.repairEngine = false
      show('message',notice('Couldn’t confirm a processor-only setup','Check the choices on Home before testing this model.'))
      return
    }
    if (expected?.localOnly && (h.setup.modelBytes || h.setup.runtimeBytes || h.setup.localCopyBytes || !h.setup.installed)) {
      selectedFile = undefined
      choices.selected = choices.layers = null
      show('message',notice('This setup changed','The model or its engine needs another copy. Gauge didn’t start a download. Check the new choices on Home.'))
      return
    }
    const focus = restoreFocus && (document.activeElement === origin ? restoreFocus : focusAfterOffer(restoreFocus))
    showOffer(h,!restoreFocus && turn !== 1,!!restoreFocus,repeat)
    if (turn === 1) {
      await document.fonts.ready
      requestAnimationFrame(async () => {
        document.documentElement.dataset.ready = ''
        await settled()
        const test = turn === epoch && home === h && !sheet.open && firstAction(root,h)
        void api.rendered(!!test,false,h.machine.busy ? 'busy' : h.setup.blocked ? 'blocked' : undefined).then(mode => {
          if (!mode || turn !== epoch) return
          if (mode === 'explore' || mode === 'smallTrial' || mode === 'defaultTrial') {
            void checkPackage(mode,h,turn).catch(() => api.rendered(false,true,'explore'))
            return
          }
          if (mode === 'display') {
            void import('./display.js').then(m => m.measureDisplay(root))
              .then(report => api.rendered(true, true, 'display', report))
              .catch(() => api.rendered(false, true, 'display'))
            return
          }
          smokeTrial = 'measure'
          if (test && home === h && test === firstAction(root,h) && h.setup.installed && !h.setup.runtimeBytes) test.click()
          else void api.rendered(false, true, h.machine.busy ? 'busy' : h.setup.blocked ? 'blocked' : 'click')
        })
      })
    }
    if (focus && restoreFocus) {
      restoreOfferFocus(focus,restoreFocus)
    }
    if (restoreFocus || reviewed) announceOffer(h)
    if (folder && restoreSetup) {
      showDetails(h)
      const {model,modelBytes} = h.setup
      const outcome = modelBytes ? `${model.title} · ${model.quant} still needs a download.` : 'Gauge rechecked the fit on Home.'
      sheet.querySelector<HTMLElement>('.folder-status')!.textContent = folder.feedback + ' ' + outcome
      restoreSetup(h)
    }
  } catch (e) {
    if (turn === epoch && !scans) {
      if (folder && sheet.open && sheet.contains(folder.button)) sheet.close()
      fail(e, true)
    }
    if (turn === 1 && window.__TAURI__) void api.rendered(false, false, 'profile')
  }
}

async function checkPackage(mode: 'explore' | 'smallTrial' | 'defaultTrial', initial: Home, turn: number) {
  const { checkSelection, trialAction } = await import('./explore-smoke.js')
  if (turn !== epoch || initial !== home || !firstAction(root,initial)) return api.rendered(false,true,'click')
  if (mode !== 'defaultTrial') {
    if (!await checkSelection(root)) return api.rendered(false,true,'explore')
    // One navigation into Explore and one back to a freshly quoted Home.
    turn += 2
  }
  if (turn !== epoch || !home || view !== 'home' || sheet.open) return api.rendered(false,true,'explore')
  if (mode === 'explore') return api.rendered(!!firstAction(root,home) && home.choices.layers == null,true,'explore')
  const button = trialAction(root,home,mode === 'smallTrial')
  if (!button) return api.rendered(false,true,'click')
  smokeTrial = 'test'
  button.click()
}

function closePanel() {
  tuner?.dispose()
  tuner = undefined
  tuning.hidden = true
  tuning.replaceChildren()
}

function motionPanel() {
  if (!inspector) return
  closePanel()
  tuning.innerHTML = tuningPanel(settings, inspector.profile)
  tuning.hidden = false
  tuner = new Tuner(tuning, next => {
    settings = next
    inspector?.tune(settings)
  }, async profile => {
    const current = inspector
    const owner = tuner
    if (!current || !home || !owner) return
    const turn = ++epoch
    try {
      const spec = {...home.choices, selected:home.setup.model.id, layers:null}
      const data = profile ? await api.simulate(profile,spec) : await api.review({...home.choices,selected:spec.selected},home)
      if (turn !== epoch || owner !== tuner || inspector !== current) return
      if (!profile && !matchesFile(fileKey(home.setup.model),data.setup.model)) return fileChanged()
      inspect(data, profile === 'hot' || current.live, '', profile)
    } catch {
      if (turn === epoch && owner === tuner && current === inspector) {
        const picker = tuning.querySelector('select')!
        picker.value = current.profile
        const shown = picker.selectedOptions[0]?.text
        const error = profile ? 'Couldn’t load that simulated computer.' : 'Couldn’t read this computer.'
        tuning.querySelector('[data-status]')!.textContent = error + (shown ? ` Still showing “${shown}”.` : '')
      }
    }
  }, () => {
    closePanel()
    if (inspector?.profile && home) void openInspector(home)
    else root.querySelector<HTMLElement>('[data-mode][aria-pressed="true"]')?.focus()
  })
  tuning.scrollIntoView({block:'nearest'})
  tuning.querySelector('select')!.focus()
}

document.addEventListener('keydown', event => {
  if (view !== 'machine' || sheet.open || !event.ctrlKey || !event.shiftKey || event.key.toLowerCase() !== 'd') return
  event.preventDefault()
  if (event.repeat) return
  if (tuner) tuning.querySelector<HTMLButtonElement>('[data-close]')!.click()
  else motionPanel()
})

async function openInspector(h: Home) {
  const turn = ++epoch
  show('loading', '<p class="waiting" role="status">Checking memory…</p>')
  try {
    // Home samples the driver without recalculating all possible placements.
    // Take a fresh, fixed baseline for the file the person chose to inspect.
    const quote = await api.review({...h.choices, selected:h.setup.model.id},h)
    if (turn !== epoch) return
    if (!matchesFile(fileKey(h.setup.model),quote.setup.model)) return fileChanged()
    inspect(quote)
  } catch (e) {
    if (turn === epoch) fail(e, true)
  }
}

function inspect(h: Home, live = false, focus = '', profile = '') {
  ++epoch
  const control = document.activeElement
  const tuningNow = control instanceof HTMLElement && tuning.contains(control)
  show('machine', machineView(h, live, profile), !tuningNow, tuningNow)
  inspector = new Inspector(root,h,live,(next,mode,selector) => inspect(next,mode,selector,profile),n => {
    if (profile) return
    choices.selected = h.setup.model.id
    choices.layers = n
    if (!h.choices.repairEngine) choices.repairEngine = false
    void refresh(undefined,fileKey(h.setup.model))
  },settings,profile)
  if (profile) tools()
  tuner?.showProfile(profile)
  if (tuningNow) control.scrollIntoView({block:'nearest'})
  else if (focus) root.querySelector<HTMLElement>(focus)?.focus()
}

async function replay(run: Run, source: Home) {
  const turn = ++epoch
  const origins = {result:'result', board:'board'} as const
  const back = view === 'result' || view === 'board' ? origins[view] : 'home'
  const model = source.reviewable && Object.hasOwn(source.reviewable,run.id) ? source.reviewable[run.id] : undefined
  const origin = {run,model,restore:saved.bookmark()}
  if (sheet.open) sheet.close()
  show('replay', '<p class="waiting" role="status">Reading the saved test…</p>')
  try {
    const trace = run.trace || await api.replay(run.id)
    if (turn !== epoch) return
    if (!trace?.doneMs || !trace.samples.length) return show('message', replayFailure(run))
    show('replay', replayView(run,trace,back,!!origin.restore))
    playback = new Playback(root,run,trace)
  } catch {
    if (turn === epoch) show('message', replayFailure(run))
  } finally {
    if (turn === epoch) recording = origin
  }
}

const terminal = (s: Status) => ['idle','complete','failed','cancelled'].includes(s.stage)

function recover(confirmed?: Status) {
  epoch++
  if (smokeTrial) void api.rendered(false,true,'test')
  show('unknown',disconnected(confirmed))
}

// An edit holds a separate reservation. An idle chat worker alone cannot
// prove that it is safe to leave recovery and offer a new test.
async function reconnectEdit(turn: number): Promise<boolean> {
  const running = await api.editStatus()
  if (turn !== epoch) return true
  if (!running) return false
  ++epoch
  show('edit', '')
  reconnect(root, running, () => void refresh())
  return true
}

async function boot() {
  if (!window.__TAURI__) return refresh()
  try {
    if (await reconnectEdit(epoch)) return
    const status = await api.status()
    if (!terminal(status)) {
      active = status.job ?? undefined
      sessionId = status.sessionId
      return recover(status)
    }
  } catch { return recover() }
  await refresh()
}

async function checkSession() {
  const turn = epoch
  try {
    if (await reconnectEdit(turn)) return
    const st = await api.status()
    if (turn !== epoch) return
    if (st.stage === 'failed') return workerFailed(st)
    if (terminal(st)) return refresh()
    sessionId = st.sessionId
    updateRecovery(st)
  } catch {
    if (turn === epoch) updateRecovery(undefined, 'Gauge is checking whether the model is still running. If Stop doesn’t respond, close Gauge.')
  }
}

function updateRecovery(status?: Status, warning?: string) {
  const [title,reason,action] = sessionCopy(status)
  const heading = root.querySelector('h1')
  const message = root.querySelector<HTMLElement>('[role="status"]')
  const stop = root.querySelector<HTMLButtonElement>('[data-action="end-session"]')
  if (stop && (status || !stop.hidden)) {
    stop.hidden = !action
    if (stop.textContent !== action) stop.textContent = action
  }
  if (!status && stop?.hidden) warning = 'Waiting for the local engine to report its status.'
  if (heading && heading.textContent !== title) heading.textContent = title
  if (message && message.textContent !== (warning ?? reason)) message.textContent = warning ?? reason
}

async function monitor() {
  try { await sampleCurrentView() }
  finally { window.setTimeout(monitor, 2000) }
}

function homeVisible() {
  if (view !== 'home' || document.hidden || root.hasAttribute('aria-busy')) return false
  return !sheet.open || !!sheet.querySelector('#app-check') || (home === detailOffer && !!sheet.querySelector('#setup-reason'))
}

// In a short window the sticky heading can cover the reason above the
// focused action. Keep both in view when possible, then favor the action.
function revealPass(button: Element) {
  const note = sheet.querySelector('#xray-note')
  if (!note) return
  const top = sheet.querySelector('.sheet-head')!.getBoundingClientRect().bottom + 8
  const bottom = sheet.getBoundingClientRect().bottom - 8
  const above = note.getBoundingClientRect().top - top
  const below = button.getBoundingClientRect().bottom - bottom
  sheet.scrollTop += Math.max(below,Math.min(above,0))
}

sheet.addEventListener('focusin',event=>{
  const el = event.target
  if (el instanceof HTMLElement && el.matches('[aria-describedby="xray-note"]:focus-visible')) revealPass(el)
})

function withdrawPass(h: Home, message: string) {
  detailOffer = h
  const active = sheet.querySelector('[aria-describedby="xray-note"]:focus')
  const reading = inView(active)
  sheet.querySelector('#setup-reason')!.textContent = message
  // After the first withdrawal this note describes Check again. A game
  // can still supersede the earlier warning while that button has focus.
  const note = sheet.querySelector('#xray-note')
  if (note) note.textContent = message
  const button = sheet.querySelector<HTMLButtonElement>('[data-action="xray"]')
  if (button) {
    button.dataset.action = 'refresh'
    button.textContent = 'Check again'
  }
  if (reading) revealPass(active)
}

// Updating Home replaced the original dialog trigger. Keep the reading
// position in the sheet and restore that control only on dismissal.
function withdrawOffer(h: Home, message: string) {
  const apps = !!sheet.querySelector('#app-check')
  if (apps) withdrawAppCheck(sheet,h,message)
  else withdrawPass(h,message)
  sheet.addEventListener('close',()=>{
    const focus = document.activeElement
    if (home===h && view==='home' && !sheet.open && (focus===document.body || sheet.contains(focus))) {
      root.querySelector<HTMLElement>(apps?'[data-action="open-apps"]':'[data-action="setup"]')?.focus()
    }
  }, {once:true})
}

// At high zoom the whole warning can be above an offer still on screen.
// Observe both edges so scrolling back to the full explanation retires the
// short visual cue. The action's accessible description always uses the full text.
// Anything behind the title bar is out of sight too.
const barEdge = () => top.querySelector('#bar')!.getBoundingClientRect().bottom
const loadVisibility = new IntersectionObserver(entries=>{
  for (const entry of entries) entry.target.classList.toggle('clipped',entry.intersectionRatio < 1)
},{threshold:1,rootMargin:`-${barEdge()}px 0px 0px`})

function watchLoadWarning(h: Home, machine = h.machine) {
  loadVisibility.disconnect()
  const note = root.querySelector<HTMLElement>('#offer-load')
  const cue = root.querySelector('.load-cue')
  const button = root.querySelector<HTMLElement>('.decision .primary')
  if (!note || !cue || !button || machine.ramAvailable == null || !h.setup.loadingRam) return
  if (note.hidden) {
    delete note.dataset.side
    delete button.dataset.load
    cue.textContent = ''
    return
  }
  // Keep the heading in place. Only use space above the actions if the
  // heading has scrolled away and the full note would run off the bottom.
  // Hold that choice across resizes and changes in wording.
  if (!note.dataset.side) {
    const pastTitle = root.querySelector('#offer-file')!.getBoundingClientRect().bottom <= barEdge()
    note.dataset.side = pastTitle && note.getBoundingClientRect().bottom > innerHeight ? 'above' : 'below'
  }
  const reserve = machine.ramAvailable >= h.setup.loadingRam
  cue.textContent = reserve ? 'Loading may use your reserve' : 'Low RAM while loading'
  button.dataset.load = reserve ? 'May use reserve' : 'Low RAM at load'
  loadVisibility.observe(note)
  loadVisibility.observe(cue)
}

function updateLoadWarning(note: HTMLElement, warning: string, h: Home, machine: Home['machine']) {
  // Read the current target after the poll. A Tab, a scroll away or an open
  // sheet takes precedence over the control the reader was on at the start.
  const focus = root.querySelector<HTMLElement>(':focus-visible')
  const hover = root.querySelector<HTMLElement>('button:hover, select:hover, .check:hover')
  const active = inView(focus) ? focus : inView(hover) ? hover : null
  const primary = root.querySelector<HTMLElement>('.decision .primary')
  const target = sheet.open ? null : active ?? (inView(primary) ? primary : null)
  const before = target?.getBoundingClientRect().top
  const decision = note.parentElement!
  const controls = decision.querySelector<HTMLElement>('.test')!
  const above = note.dataset.side === 'above'
  decision.style.marginBlock = decision.style.paddingBlockEnd = ''
  if (above || !target) controls.style.paddingBlockStart = ''
  note.hidden = !warning
  note.textContent = warning
  watchLoadWarning(h,machine)
  if (!target || before === undefined) return
  const shift = () => target.getBoundingClientRect().top - before
  const delta = shift()
  if (!delta) return
  // A reader who has scrolled away still owns the current viewport.
  if (active && (window.scrollY || !decision.contains(active))) window.scrollBy(0,delta)

  const left = shift()
  if (Math.abs(left) < 1 || !active || !decision.contains(target)) return
  // At the end of the page there is nothing left to scroll. Hold the room
  // the warning had, so a shorter page can’t pull the action down.
  if (left > 0) {
    const offer = decision.parentElement!
    const spare = offer.parentElement!.getBoundingClientRect().bottom - offer.getBoundingClientRect().bottom
    decision.style.paddingBlockEnd = Math.max(0,spare)+left+'px'
    window.scrollBy(0,left)
  }
  // After a resize the title may be back in view. Keep the vacated space
  // where the warning was instead of pushing the title down with the action.
  else if (above && controls.contains(target)) controls.style.paddingBlockStart = -left+'px'
  else decision.style.marginBlockStart = -left+'px'
}

async function sampleHome(snapshot: Home) {
  const reading = await api.sample().catch(() => null)
  if (home !== snapshot || !homeVisible() || !panel) return
  const paused = !reading || reading.unavailable
  const machine = paused ? panel.latest : reading
  const changed = paused
    ? !snapshot.setup.blocked && !snapshot.machine.busy && 'sensor'
    : revisedBlock(snapshot, machine)
  if (changed) {
    // Withdraw the exact offer. A recovered reading cannot authorize a new one.
    const fallback = root.querySelector('.decision')?.contains(document.activeElement) ? '.decision .primary' : ''
    const readingAction = fallback && inView(document.activeElement)
    const focus = focusAfterOffer(fallback)
    const origin = panel.origin
    home = {...snapshot, machine, setup:{...snapshot.setup, blocked:changed}}
    show('home', recommendation(home), false, true)
    panel = instrumentPanel(origin)
    const reason = root.querySelector('#offer-reason')!
    const message = reason.textContent
    if (sheet.open) withdrawOffer(home,message)
    else announce.textContent = message
    if (focus) restoreOfferFocus(focus,fallback)
    // At high zoom a shorter decision can leave only “Check again” in view.
    // Reveal its reason as far as the focused action will allow.
    const retry = root.querySelector('.decision .primary:focus')
    if (readingAction && retry) {
      const above = reason.getBoundingClientRect().top-barEdge()
      if (above < 0) window.scrollBy(0,Math.min(0,Math.max(above-8,retry.getBoundingClientRect().bottom+8-innerHeight)))
    }
  } else if (!paused && snapshot.setup.loadingRam) {
    // File caching can cross the reserve while the working buffers still fit.
    const note = root.querySelector<HTMLElement>('#offer-load')
    const warning = loadWarning(snapshot,machine) ?? ''
    if (note && note.textContent !== warning) {
      updateLoadWarning(note,warning,snapshot,machine)
      announce.textContent = warning || 'The estimated loading memory fits again, including the reserve.'
    }
  }
  observed(machine)
  if (!paused || changed) panel.readings(machine,snapshot.setup)
  panel.pause(!!paused)
}

async function sampleCurrentView() {
  if (view === 'unknown') await checkSession()
  if (inspector?.live && !inspector.profile && !document.hidden && !sheet.open) {
    const current = inspector
    try {
      const machine = observed(await api.sample())
      if (current === inspector) current.sample(machine)
    } catch {
      if (current === inspector) current.stale()
    }
  }
  if (board && !document.hidden && !sheet.open) {
    const current = board
    try {
      const machine = observed(await api.sample())
      if (current === board) current.sample(machine)
    } catch {
      if (current === board) current.stale()
    }
  }
  // Nothing is loaded or timed in these steps, so another reading is free.
  if (running && !document.hidden && ['runtime','file','verify'].includes(displayed.stage)) {
    const current = running
    const machine = await api.sample().catch(() => null)
    if (machine && current === running) current.sample(observed(machine))
  }
  // These pages load nothing, so the sidebar can stay live beside them.
  if (!document.hidden && ['explore','coding','replay','result','message','xray'].includes(view)) {
    const machine = await api.sample().catch(() => null)
    if (machine) observed(machine)
  }
  if (home && homeVisible()) await sampleHome(home)
  // A matching worker reply can arrive before send returns. Whichever sees
  // delivery first owns the reply poll, even if the other call stalls.
  const form = view === 'chat' && root.querySelector<HTMLFormElement>('#compose')
  if (form && form.dataset.delivery !== 'reply') {
    const turn = epoch
    const phase = form.dataset.delivery
    const current = () => turn === epoch && view === 'chat' && form.dataset.delivery === phase
    try {
      const st = await api.status()
      if (!current()) return
      if (st.stage === 'idle' || st.stage === 'cancelled') return refresh()
      if (st.sessionId !== sessionId) return recover()
      if (st.stage === 'failed') return workerFailed(st)
      if (phase === 'sending' && st.replyId === turn && (st.stage === 'reply' || st.stage === 'ready')) {
        form.dataset.delivery = 'reply'
        return poll(turn, 'chat', st)
      }
      chatConnection(true,st.interruption==='game',st.stage==='ready' && st.idleWarning)
    } catch { if (current()) chatConnection(false) }
  }
}

const initial: Status = {stage: 'preflight', fraction: null, output: '', run: null, error: null}
let displayed: Pick<Status, 'stage' | 'fraction'> = initial

function showProgress(h: Home, state: Status, job: Job) {
  const {stage,fraction} = state
  // The recorder already reads the sensors while a model loads. Draw its
  // reading here, then leave the page alone until the reply has been timed.
  if (state.machine) running?.sample(observed(state.machine))
  if (view === 'test' && displayed.stage === stage && displayed.fraction === fraction) return
  displayed = {stage,fraction}
  if (view !== 'test') {
    show('test',working(h,state,job))
    if (job === 'test') {
      running = new Live(root,findGpu(h.machine,h.setup))
      running.sample(h.machine)
    }
    return
  }
  if (stage === 'prompt' || stage === 'generate' || stage === 'check') shell.paused()
  if (stage === 'prompt' || stage === 'generate') running?.note('Readings are being recorded. The graph waits so it can’t slow the reply.')
  if (stage === 'check') running?.note('These readings are from before the reply. The full recording comes with the result.')

  // A pointer or Space key may still be down on Cancel when the next step arrives.
  const {title,detail,cancellable} = jobStep(h,state,job)
  const heading = root.querySelector('h1')!
  if (heading.textContent !== title) heading.textContent = announce.textContent = title
  const bar = root.querySelector('progress')!
  if (fraction == null) bar.removeAttribute('value')
  else bar.value = fraction
  const reason = root.querySelector('.reason')!
  if (reason.textContent !== detail) reason.textContent = detail
  if (!cancellable) root.querySelector('[data-action="cancel"]')?.remove()
  mark(root,stage)
}

async function start(job: Job) {
  if (!home || view === 'test' || view === 'chat' || root.hasAttribute('aria-busy')) return
  if (home.setup.blocked || home.machine.busy) return
  if (job === 'xray' && (!sheet.open || detailOffer !== home)) return
  const turn = ++epoch
  active = job
  sessionId = undefined
  if (sheet.open) sheet.close()
  showProgress(home,initial,job)
  try {
    launching = api.start(home, job)
    try { await launching } finally { launching = undefined }
    if (turn === epoch) await poll(turn, job)
  } catch (e) {
    if (turn !== epoch) return
    try {
      const state = await api.status()
      if (turn === epoch) {
        if (terminal(state)) fail(e)
        else recover(state)
      }
    } catch { if (turn === epoch) recover() }
  }
}

async function requestStop(turn: number) {
  const id = sessionId ?? (await api.status()).sessionId
  if (turn === epoch && id) await api.stop(id)
}

async function stopWorker(turn: number) {
  const pending = launching
  if (pending) {
    // A stop can reach Rust before a queued start. Ask now, then once more
    // after dispatch. An idle slot in between cannot confirm cancellation.
    await Promise.allSettled([pending,requestStop(turn)])
    if (turn !== epoch) return
  }
  await requestStop(turn)
}

function workerFailed(state: Status) {
  if (view === 'chat') return endChat(state.error, state.interruption==='game')
  if (smokeTrial) return fail(state.error)
  if (state.interruption==='game' && state.error) {
    return show('message',notice('Game detected',state.error))
  }
  if (home && state.interruption==='modelCopy') return show('message',wrongCopy(home))
  if (home && state.interruption==='graphics' && home.setup.layers>0) {
    return show('message',graphicsFailure(home, state.error))
  }
  if (home && state.interruption==='runtimeCopy') return show('message',wrongEngine(home))
  if (home && active==='test' && state.retryDownload && state.error) {
    return show('message', interrupted(home, state.error))
  }
  return fail(state.error || 'The local engine stopped. Check free memory before loading this model again.')
}

async function poll(turn: number, job: Job, observed?: Status) {
  if (turn !== epoch || !home) return
  try {
    const state = observed ?? await api.status()
    if (turn !== epoch) return
    if (!terminal(state)) {
      if (!state.sessionId || (sessionId && sessionId !== state.sessionId)) return recover()
      sessionId = state.sessionId
    }
    switch (state.stage) {
      case 'failed': return workerFailed(state)
      case 'idle': case 'cancelled':
        if (smokeTrial) return fail('The installed trial stopped before saving a result.')
        if (job === 'chat') return refresh()
        if (job === 'xray') return show('message', notice('X-ray cancelled','The model has stopped. No graph was saved.'))
        return show('message', notice('Test cancelled', 'No result was counted. Verified files stay on disk for next time.'))
      case 'complete':
        if (!state.sessionId || (sessionId && sessionId !== state.sessionId)) {
          return fail('The completed trial belongs to a different session.')
        }
        if (job === 'xray') {
          if (!state.graph) return fail('The runtime did not return an operation graph.')
          show('xray',xrayView(home,state.graph))
          graph = new Xray(root,home,state.graph)
          return
        }
        if (!state.run) return fail('The test finished without a measurement.')
        if (selectedFile?.repeat) selectedFile = fileKey(home.setup.model)
        last = state.run
        previousFailure = state.previousFailure
        if (previousFailure && !home.history.some(run => run.id === previousFailure?.id)) {
          home.history.unshift(previousFailure)
        }
        home.history.unshift(last)
        home.setup.last = last
        for (const record of [last,previousFailure]) {
          if (!record || !matchesFile(record,home.setup.model)) continue
          home.reviewable ??= {}
          home.reviewable[record.id] = home.setup.model.id
        }
        show('result', result(last,previousFailure,home.setup.localCopyBytes,home.history))
        // Focus can stay on main for the entire test. An earlier failure can change the displayed verdict.
        const label = last.checkLevel ? testName(last.checkLevel) : 'Writing test'
        announce.textContent = `${label} complete. ${root.querySelector('h1')!.textContent}. ${root.querySelector('.reason')!.textContent}`
        if (smokeTrial === 'test') {
          const check = await import('./explore-smoke.js')
          const visible = await check.checkResult(root,home,state.run).catch(()=>false)
          void api.rendered(visible && turn === epoch, true, 'result', undefined, state.run.id)
        } else if (smokeTrial === 'measure') requestAnimationFrame(() => {
          const visible = !!root.querySelector<HTMLButtonElement>('[data-action="chat"]')?.offsetHeight
          void api.rendered(visible, true, 'result')
        })
        return
      case 'ready':
        if (view !== 'chat') {
          show('chat', chat(home))
          const draft = root.querySelector('textarea')!
          draft.focus()
          keepDraftVisible(draft)
        } else {
          chatConnection(true)
          if (state.replyId === turn) reply(state.output, true, state.truncated)
          else reply('Couldn’t confirm delivery. Gauge didn’t resend your message.', true, false, 'notice')
        }
        return
      case 'reply':
        if (state.replyId === turn && view === 'chat') {
          chatConnection(true)
          reply(state.output, false)
        }
        break
      default:
        if (view === 'chat' && state.interruption === 'game') {
          chatConnection(true,true)
          break
        }
        showProgress(home,state,job)
    }
    window.setTimeout(() => void poll(turn, job), state.stage === 'reply' ? 70 : 240)
  } catch {
    if (turn !== epoch) return
    if (view !== 'chat') return recover()
    chatConnection(false)
    window.setTimeout(() => void poll(turn, job), 1000)
  }
}

function chatConnection(connected: boolean, stopping = false, expiring = false) {
  const status = root.querySelector<HTMLElement>('.chat-status')!
  const message = stopping ? 'Game detected. Stopping the model…' :
    expiring ? 'Chat and drafts clear within a minute. Copy anything you need.' :
    connected ? '' : 'Lost contact with the model. Reconnecting…'
  if (status.textContent === message && status.hidden === !message) return
  status.hidden = !message
  status.textContent = message
  const form = root.querySelector<HTMLFormElement>('#compose')!
  form.inert = stopping
  const field = form.querySelector('textarea')!
  field.readOnly = !connected || stopping
  checkDraft(field)
  keepDraftVisible(field)
  if (stopping) {
    const bar = root.querySelector<HTMLElement>('.chat-bar')!
    bar.querySelector('p')!.textContent = 'Stopping · Your messages stay here to copy.'
    bar.querySelector('button')!.textContent = 'Clear & close'
  }
}

function endChat(error: string | null, game: boolean) {
  const turn = ++epoch
  view = 'ended'
  active = undefined
  const log = root.querySelector<HTMLElement>('#messages')!
  const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 60
  const last = log.lastElementChild
  const readingStream = document.activeElement === log && follow && last?.hasAttribute('aria-hidden')
  if (last?.hasAttribute('data-pending')) last.remove()
  else if (last?.hasAttribute('aria-hidden')) {
    last.removeAttribute('aria-hidden')
    offerSelection(log, last)
    const note = document.createElement('p')
    note.className = 'note'
    note.textContent = 'The reply was interrupted.'
    log.append(note)
  }
  const status = root.querySelector<HTMLElement>('.chat-status')!
  status.hidden = false
  status.textContent = error || 'The local model stopped.'
  const bar = root.querySelector<HTMLElement>('.chat-bar')!
  bar.querySelector('p')!.textContent = game
    ? 'Copy what you need before closing. This chat clears in 10 minutes.'
    : 'Copy what you need before starting over or closing. This chat clears in 10 minutes.'
  const close = bar.querySelector('button')!
  close.textContent = 'Clear & close'
  close.dataset.action = 'home'
  close.disabled = false
  const form = root.querySelector<HTMLFormElement>('#compose')!
  // A game can make the composer inert and move focus to the document.
  // Leave a reader who moved to the conversation or another control there.
  const composing = form.contains(document.activeElement) || (form.inert && document.activeElement === document.body)
  form.inert = false
  form.dataset.ended = ''
  delete form.dataset.delivery
  const field = form.querySelector('textarea')!
  draftWarning(field, '')
  field.hidden = !field.value
  field.readOnly = true
  field.setAttribute('aria-label','Unsent draft')
  if (field.value) {
    const label = document.createElement('span')
    label.className = 'note'
    label.textContent = 'Unsent draft · Copy it before closing.'
    form.prepend(label)
  }
  const start = form.querySelector('button')!
  start.type = 'button'
  start.removeAttribute('aria-label')
  start.dataset.action = 'chat'
  start.textContent = 'New chat'
  start.disabled = false
  if (follow) log.scrollTop = log.scrollHeight
  if (game) {
    start.remove()
    if (!field.value) form.remove()
  }
  // A delayed Enter from typing must never start over or erase this chat.
  status.tabIndex = -1
  if (field.value) {
    if (composing) field.focus({preventScroll:true})
    keepDraftVisible(field)
  } else if (composing || readingStream) status.focus()
  clearConversation = window.setTimeout(() => {
    if (turn === epoch && view === 'ended') void refresh()
  }, 600_000)
}

function messageLine(speaker: string) {
  const line = document.createElement('p')
  line.setAttribute('role','group')
  line.setAttribute('aria-label',speaker)
  return line
}

// Keep a single action outside the live log. Select the rendered reply in
// place, without storing another copy or including a delivery or limit note.
function offerSelection(log: HTMLElement, line: Element) {
  if (!line.textContent?.trim()) return
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'link select-reply'
  button.textContent = 'Select the reply'
  button.addEventListener('click', () => window.getSelection()?.selectAllChildren(line))
  log.after(button)
}

function reply(value: string, done: boolean, truncated = false, kind: 'answer' | 'notice' = 'answer') {
  const log = root.querySelector<HTMLElement>('#messages')!
  const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 60
  if (done) {
    // Announce the completed answer once, without reading every partial prefix.
    const line = messageLine(kind === 'notice' ? 'Gauge' : home!.setup.model.title)
    if (kind === 'notice') {
      line.className = 'delivery'
      line.textContent = value
    } else if (value) {
      answer(line, value)
      offerSelection(log, line)
    } else line.textContent = 'The model returned no text.'
    log.lastElementChild!.replaceWith(line)
  } else {
    const partial = log.lastElementChild!
    partial.toggleAttribute('data-pending', !value)
    if (value) answer(partial, value)
    else partial.textContent = `Waiting for ${home!.setup.model.title}…`
  }
  if (done && truncated) {
    const note = document.createElement('p')
    note.className = 'note'
    note.textContent = `${home!.setup.model.title} reached the reply limit. Ask it to continue.`
    log.append(note)
  }
  if (follow) log.scrollTop = log.scrollHeight
  if (done) {
    const field = root.querySelector('textarea')!
    delete field.form!.dataset.delivery
    checkDraft(field)
    keepDraftVisible(field)
  }
}

// A warning can push the focused draft below a short window. Leave the
// conversation in place if the reader has moved to the log or Stop.
function keepDraftVisible(field: HTMLTextAreaElement) {
  const notes = [...root.querySelectorAll('#chat-status:not([hidden]), #draft-warning:not([hidden])')]
  const description = [...notes.map(note=>note.id),'chat-retention'].join(' ')
  if (field.getAttribute('aria-describedby') !== description) field.setAttribute('aria-describedby',description)
  if (document.activeElement === field) field.form!.scrollIntoView({block:'nearest'})
}

function draftWarning(field: HTMLTextAreaElement, problem: string, overLimit = false) {
  const note = field.form!.querySelector<HTMLElement>('#draft-warning')!
  if (note.textContent === problem) return
  note.textContent = problem
  // The description has the current count. Announce only the kind of problem.
  const alert = overLimit ? 'Message too long. The limit is 4,000 characters.' : problem
  if (announce.textContent !== alert) announce.textContent = alert
  if (note.hidden === !problem) return
  note.hidden = !problem
  if (problem) field.setAttribute('aria-invalid','true')
  else field.removeAttribute('aria-invalid')
  keepDraftVisible(field)
}

function checkDraft(field: HTMLTextAreaElement) {
  const form = field.form!
  const send = form.querySelector('button')!
  if (field.hasAttribute('data-composing')) {
    send.disabled = true
    return ''
  }
  // Match Rust str::trim and chars(). JS trim differs at U+0085 and U+FEFF,
  // and maxlength counts a supplementary character twice.
  const value = field.value
  let start = 0, end = value.length
  while (start < end && /\p{White_Space}/u.test(value[start]!)) start++
  while (end > start && /\p{White_Space}/u.test(value[end-1]!)) end--
  const message = value.slice(start,end)
  let count = 0
  for (const _ of message) count++
  const extra = count - 4000
  const problem = extra > 0 ?
    `Remove ${extra.toLocaleString('en-US')} character${extra === 1 ? '' : 's'} to fit the 4,000-character limit.` :
    /\p{Surrogate}/u.test(message) ? 'Replace the incomplete character before sending.' : ''
  draftWarning(field, problem, extra > 0)
  send.disabled = !message || !!problem || field.readOnly || !!form.dataset.delivery
  return send.disabled ? '' : message
}

// Tell the worker someone is writing, at most every 20 seconds.
let typedAt = -Infinity
function typing() {
  const now = performance.now()
  if (!sessionId || now-typedAt < 20_000) return
  typedAt = now
  void api.typing(sessionId).catch(() => {})
}

for (const type of ['input','compositionstart','compositionend']) {
  root.addEventListener(type,event=>{
    const field = event.target
    if (view !== 'chat' || !(field instanceof HTMLTextAreaElement)) return
    if (type !== 'input') field.toggleAttribute('data-composing',type === 'compositionstart')
    checkDraft(field)
    typing()
  })
}

root.addEventListener('submit', async event => {
  event.preventDefault()
  const form = event.target
  if (view !== 'chat' || !sessionId || !(form instanceof HTMLFormElement) || form.id !== 'compose' || form.inert) return
  const field = form.querySelector('textarea')!
  const message = checkDraft(field)
  if (!message) return
  form.dataset.delivery = 'sending'
  const log = root.querySelector<HTMLElement>('#messages')!
  log.querySelector('.waiting')?.remove()
  root.querySelector('.select-reply')?.remove()
  const user = messageLine('You')
  user.className = 'mine'
  user.textContent = message
  const partial = messageLine(home!.setup.model.title)
  partial.setAttribute('aria-hidden','true')
  partial.setAttribute('data-pending','')
  log.append(user, partial)
  log.scrollTop = log.scrollHeight
  field.value = ''
  const send = form.querySelector('button')!
  if (document.activeElement === send) field.focus()
  send.disabled = true
  const turn = ++epoch
  // Either a rejected message or a lost acknowledgement can reject this
  // promise. Only the matching worker reply can prove delivery.
  try { await api.send(sessionId, message, turn) } catch { /* Check the turn below. */ }
  if (turn !== epoch || form.dataset.delivery !== 'sending') return
  form.dataset.delivery = 'reply'
  await poll(turn, 'chat')
})

root.addEventListener('keydown', e => {
  if (e.target instanceof Element && e.target.matches('#messages, .select-reply') &&
      (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
    e.preventDefault()
    root.querySelector<HTMLButtonElement>('.select-reply')?.click()
  }
  if (view === 'chat' && e.target instanceof HTMLTextAreaElement && e.key === 'Enter' &&
      !e.shiftKey && !e.isComposing && e.keyCode !== 229 && !e.target.hasAttribute('data-composing')) {
    e.preventDefault()
    e.target.form?.requestSubmit()
  }
})

function showDetails(h: Home) {
  detailOffer = h
  details(h)
}

// A disabled picker can leave focus on the body. Follow its reply only if
// the reader stayed with it, including when they scrolled without tabbing.
function restorePicker(button: HTMLButtonElement, status: HTMLElement) {
  if (document.activeElement!==document.body && document.activeElement!==button) return
  button.focus({preventScroll:true})
  if (status.textContent) status.scrollIntoView({block:'nearest'})
}

async function replaceCopy(button: HTMLButtonElement) {
  if (!home || (view!=='message' && view!=='home') || button.disabled || !root.contains(button)) return
  const turn = epoch
  const {model} = home.setup
  const expected = fileKey(model)
  const status = root.querySelector<HTMLElement>('.folder-status')!
  button.disabled = true
  status.textContent = `Choose a folder with another copy of ${model.title} · ${model.quant}…`
  const scroll = window.scrollY
  try {
    const result = await api.folder('models', home, expected.identity)
    if (turn!==epoch || !root.contains(button)) return
    if (!result) {
      status.textContent = ''
      return
    }
    if (!result.added) {
      status.textContent = `No complete copy of ${model.title} · ${model.quant} found. Choose a folder with all the files.`
      return
    }
    // The native scan can finish while someone is reading another test.
    // Leave that sheet in place and let a new selection supersede this repair.
    if (sheet.open) status.textContent = 'Folder saved.'
    while (sheet.open && turn===epoch && root.contains(button)) {
      await new Promise<void>(resolve=>sheet.addEventListener('close',()=>resolve(),{once:true}))
    }
    if (turn!==epoch || !root.contains(button)) return
    const repeat = selectedFile?.repeat
    if (choices.selected !== model.id && !choices.repairEngine && !repeat) choices.layers = null
    choices.selected = model.id
    await refresh(focusAfterOffer('') || undefined, {...expected,repeat})
  } catch (e) {
    status.textContent = String(e)
  } finally {
    button.disabled = false
    if (turn===epoch && !sheet.open && root.contains(button) && window.scrollY===scroll) restorePicker(button,status)
  }
}

// Reopening the sheet can start a second read without leaving the page.
let folderRead = 0
function reportSummary(added: number, duplicates: number, skipped: number) {
  const lines = []
  if (added) lines.push(`${added} measurement${added === 1 ? '' : 's'} added`)
  if (duplicates) lines.push(`${duplicates} already saved`)
  if (skipped) lines.push(`${skipped} incomplete or unknown report${skipped === 1 ? '' : 's'}`)
  return lines.length ? `${lines.join(' · ')}.` : 'No Gauge reports found in this folder.'
}

// Keep the live offer and its controls. An import only adds a speed sample
// for the same ordered files. It can never replace a local measurement.
function importedSample(h: Home, updated: Home) {
  const {model, last, checkRunId, timing} = h.setup
  if (!matchesFile(fileKey(model),updated.setup.model)) return
  const run = updated.setup.last
  if (!run || !importedSpeed(run) || !matchesFile(run,model) || checkRunId || timing || h.otherSetupId ||
      (last && (!importedSpeed(last) || last.id === run.id))) return
  const sample = root.querySelector<HTMLElement>('#file-sample')
  if (!sample) return
  const focused = sample.contains(document.activeElement)
  h.setup.last = run
  h.history = updated.history
  h.reviewable = updated.reviewable
  h.measured = updated.measured
  h.imported = updated.imported
  const disk = root.querySelector('#offer-disk')
  if (disk) disk.textContent = installedLabel(h)
  sample.innerHTML = evidence(h,false)
  if (focused) sample.querySelector('button')?.focus({preventScroll:true})
}

async function selectFolder(source: 'models' | 'results', button: HTMLButtonElement) {
  if (!sheet.open || !sheet.contains(button) || button.disabled) return
  const turn = epoch
  const status = sheet.querySelector<HTMLElement>('.folder-status')!
  // The scan result can add or remove lines above the file identifiers.
  const notify = (message: string) => {
    const reader = status.parentElement?.querySelector('#setup-files:focus, .history:focus-within')
    const top = reader?.getBoundingClientRect().top
    status.textContent = message
    if (reader && top!==undefined) sheet.scrollTop += reader.getBoundingClientRect().top - top
  }
  // The native picker can finish scanning after Setup details is dismissed.
  // Keep the old price withdrawn until cancellation or a fresh quote.
  const paused = source === 'models' ? pauseOffer() : undefined
  if (paused) {
    const xray = sheet.querySelector<HTMLButtonElement>('[data-action="xray"]')
    if (xray) { xray.disabled = true; paused.push(xray) }
  }
  button.disabled = true
  status.textContent = source === 'models' ? 'Choose a folder with GGUF model files…' : 'Choose a folder with earlier Gauge results…'
  const scroll = sheet.scrollTop
  const imported = source==='results' ? saved.importing(button,scroll) : undefined
  try {
    const response = await api.folder(source, home)
    if (!response) return notify('')
    const {added, duplicates, skipped} = response
    if (source === 'models') {
      if (turn !== epoch || view !== 'home') return
      if (!added) return notify('No matching model here. Choose the folder with all its files, including every part.')
      const found = `Found ${added} matching file set${added === 1 ? '' : 's'}.`
      notify('Checking the setup with this folder…')
      return await refresh('[data-action="setup"]', undefined, {button,feedback:found,scroll})
    }
    const feedback = reportSummary(added,duplicates,skipped)
    if (!added && !duplicates) return notify(feedback)
    const page = imported?.(feedback,!!home && turn===epoch)
    if (!home || turn !== epoch) return
    // The import is committed. Read its page independently of the recommendation,
    // including when another import has already saved these measurements.
    const read = added ? ++folderRead : folderRead
    const offer = home
    const reading = panel?.latest
    const quote = added ? api.review(choices,home).catch(()=>null) : undefined
    const trigger = await page
    if (!quote) return
    const updated = await quote
    if (read !== folderRead || epoch !== turn || root.hasAttribute('aria-busy')) return
    if (!updated) {
      const note = sheet.querySelector<HTMLElement>('.folder-status')
      if (trigger && sheet.open && sheet.contains(trigger) && note?.textContent === feedback) {
        const message = document.createElement('span')
        message.className = 'history-note'
        message.textContent = 'Gauge couldn’t refresh Home. Open a saved test to check its setup.'
        note.append(document.createElement('br'), message)
      }
      return
    }
    // An imported speed sample can update history, never replace an
    // explicitly reviewed comparison with an ordinary recommendation.
    if (view === 'home' && !home.repeatOf) {
      if (home !== offer) return
      if (selectedFile && !matchesFile(selectedFile,updated.setup.model)) {
        if (panel?.latest === reading && (!sheet.open || (trigger && sheet.contains(trigger)))) fileChanged()
        return
      }
      importedSample(home,updated)
      // The offer still points at its own tests. The sidebar needs the new ones too.
      const kept = home.history.filter(run => !updated.history.some(other => other.id===run.id))
      home.history = [...updated.history,...kept].sort((a,b) => b.at-a.at)
      home.reviewable = {...home.reviewable,...updated.reviewable}
    } else {
      home.history = updated.history
      home.reviewable = updated.reviewable
      explorer?.historyChanged(home.history,trigger ?? button)
    }
    tools()
  } catch (e) {
    notify(String(e))
  } finally {
    button.disabled = false
    if (paused && turn === epoch) {
      root.removeAttribute('aria-busy')
      tools()
      for (const el of paused) el.disabled = false
      if (!sheet.open && document.activeElement===document.body) restoreOfferFocus('[data-action="setup"]','')
    }
    if (turn===epoch && sheet.open && sheet.contains(button) && sheet.scrollTop===scroll) {
      restorePicker(button,status)
    }
  }
}

// Ranking reads saved results and one sensor sample. It never loads a model.
async function openBoard() {
  const turn = ++epoch
  show('loading','<p class="waiting" role="status">Reading your saved tests…</p>')
  try {
    // One sensor read at a time. Two at once can leave the second without an
    // answer. An unreadable catalog only removes the estimates.
    const data = await api.board()
    if (turn !== epoch) return
    const index = await api.browse(choices).catch(() => undefined)
    if (turn !== epoch) return
    const machine = await api.sample()
    if (turn !== epoch) return
    observed(machine)
    show('board',boardView(machine))
    board = new Board(root,machine,data,index)
  } catch (e) {
    if (turn === epoch) show('message',notice('Couldn’t open Results',e instanceof Error ? e.message : String(e)))
  }
}

async function openCoding() {
  const turn = ++epoch
  show('loading','<p class="waiting" role="status">Checking the measured setup…</p>')
  try {
    const h = await api.review(choices,home)
    if (turn !== epoch) return
    acceptQuote(h)
    if (!h.coding) return show('message',notice('No matching study','The saved runs no longer match this computer.'))
    show('coding',coding(h.coding,h.machine))
  } catch (e) {
    if (turn === epoch) show('message',notice('Couldn’t check the coding study',String(e)))
  }
}

root.addEventListener('change', async event => {
  const select = event.target
  if (view !== 'home' || sheet.open || !home || !(select instanceof HTMLSelectElement) || select.id !== 'task') return
  const level = select.value === 'chat' ? chatDepth() : tasks.find(t=>t===select.value)
  if (!level || level === choices.level) return
  if (isChat(choices.level)) savePreference('chatDepth', choices.level)
  rememberLevel(level)
  choices.repairEngine = false
  choices.selected = choices.layers = null
  await refresh('#task')
})

document.addEventListener('click', async event => {
  const button = (event.target as Element).closest<HTMLElement>('[data-action]')
  if (!button) return
  const { action, value, id } = button.dataset
  if (search.contains(button)) search.close()
  if (top.contains(button) || search.contains(button)) {
    if (action !== 'theme' && !(action === 'explore' ? free() : canLeave())) return
    if (sheet.open && action !== 'theme') sheet.close()
  }
  // History can be reopened over a replay. Its new page must not take
  // ownership of the original recording’s details or return position.
  if (!sheet.contains(button)) {
    saved.clear()
    if (action === 'record' && recording?.run.id === id) recording?.restore?.()
  }
  let context = home && id ? saved.context(home,id) : home
  if (context && id && board?.runs.some(r => r.id === id) && !sheet.contains(button)) context = {...context, history:board.runs}
  if (context && id && recording?.run.id === id && !context.history.some(r=>r.id===id)) {
    context = {...context, history:[recording.run],reviewable:recording.model ? {[id]:recording.model} : {}}
  }
  if (root.hasAttribute('aria-busy') && ['setup','history','record','xray','coding','edit','open-apps','conditions','repeat-apps'].includes(action ?? '')) return
  switch (action) {
    case 'publisher':
    case 'files':
    case 'new-listings':
    case 'explore':
    case 'burnt-pile':
    case 'harnesses': {
      const tools = action === 'harnesses', study = action === 'burnt-pile'
      const files = action === 'files' || action === 'publisher'
      const review = action === 'publisher' ? selectedFile?.publisher : undefined
      if (!home || (root.hasAttribute('aria-busy') && action !== 'explore')) return
      if (files ? view !== 'message' || !root.contains(button) : action === 'explore' || study ? !free() : view !== 'home' && !(tools && view === 'result')) return
      if (action === 'explore' && view === 'explore') break
      if (files && choices.selected?.startsWith('hub-')) {
        selectedFile = undefined
        choices.selected = choices.layers = null
      }
      ++epoch
      show('explore','')
      choices.repairEngine = false
      explorer = new Explorer(root,sheet,{...choices},home.history,(spec,expected) => {
        Object.assign(choices,spec)
        rememberLevel(spec.level)
        void refresh(undefined,expected)
      },()=>void openCoding(),{
        section:tools ? 'harness' : study ? 'benchmark' : 'models',study,chat:chatDepth(),allFiles:files,review,
        disk:button.hasAttribute('data-on-disk'),newListings:action==='new-listings'
      })
      break
    }
    case 'board':
      if (view === 'board' || !canLeave()) break
      await openBoard()
      break
    case 'search':
      if (home && canLeave() && !search.open) openSearch(search,home,light)
      break
    case 'pick-file': {
      const file = home?.projection.files.find(f => f.id === id)
      if (!file) break
      Object.assign(choices,{selected:file.id,layers:null,repairEngine:false})
      await refresh(undefined,file)
      break
    }
    case 'board-pick': {
      const model = id && board?.entry(id)
      if (!model) break
      Object.assign(choices,{selected:model.id,layers:null,repairEngine:false})
      await refresh(undefined,fileKey(model))
      break
    }
    case 'coding': {
      if (!home?.coding || view === 'coding' || (view !== 'edit' && !canLeave())) break
      await openCoding()
      break
    }
    case 'pick-code': {
      const row = view === 'coding' && home?.coding ? pick(home.coding) : undefined
      if (!row) break
      Object.assign(choices,{selected:row.modelId,layers:null,repairEngine:false})
      await refresh(undefined,{identity:row.identity,quant:row.quant})
      break
    }
    case 'method':
      if (view === 'coding' && home?.coding) method(home.coding)
      break
    case 'attempts':
    case 'ticket': {
      if (action === 'ticket' && (!sheet.open || !sheet.contains(button))) break
      if (action === 'ticket' && id) {
        if (context?.history.some(r => r.id === id)) await ticket(sheet, {kind:'run',id})
        break
      }
      const comparison = view === 'explore' ? explorer?.coding : view === 'coding' ? home?.coding : null
      const row = Number(value)
      if (!comparison?.report.study.rows[row]) break
      if (action === 'attempts') attempts(comparison,row)
      else await ticket(sheet, {kind:'coding',id:comparison.report.study.id,row})
      break
    }
    case 'edit':
      if (view === 'coding' && home?.coding && !sheet.open) {
        ++epoch
        show('edit','')
        editor(root,home.coding,() => void refresh())
      }
      break
    case 'replay': {
      const run = id ? context?.history.find(r => r.id === id) : last
      if (run && context) await replay(run,context)
      break
    }
    case 'result':
      if (last) show('result',result(last,previousFailure,home?.setup.localCopyBytes,home?.history))
      break
    case 'machine':
      if (home && view !== 'machine' && canLeave()) await openInspector(home)
      break
    case 'reset':
      choices.repairEngine = false
      choices.selected = choices.layers = null
      await refresh()
      break
    case 'theme':
      light = !light
      savePreference('theme', light ? 'light' : 'dark')
      tools()
      break
    case 'close': sheet.close(); break
    case 'history':
      if (home) await (id ? saved.back(id) : saved.open(button.dataset.imported))
      break
    case 'history-return': await saved.back(); break
    case 'newer': case 'older': await saved.move(action); break
    case 'open-apps':
      if (home && view === 'home') openApps(home)
      break
    case 'conditions': case 'repeat-apps': {
      const run=context?.history.find(r=>r.id===id)
      if (!context || !run?.checkLevel || !run.environment) break
      if (action === 'conditions') await compareApps(context,run,sheet)
      else if (sheet.open && sheet.contains(button)) {
        const turn = epoch
        const next=await repeatApps(context,run,button as HTMLButtonElement,sheet)
        if (!next || turn !== epoch || !sheet.open || !sheet.contains(button)) break
        ++epoch
        Object.assign(choices,next.choices)
        showOffer(next,true,false,run)
      }
      break
    }
    case 'setup': if (home) showDetails(home); break
    case 'levels':
      if (view === 'home' && home && !root.hasAttribute('aria-busy')) levels(home)
      break
    case 'retest':
      if (!home || (view !== 'result' && view !== 'home') || !value || !Object.hasOwn(tests,value)) break
      choices.selected = home.setup.model.id
      choices.layers = home.setup.layers
      rememberLevel(value as Level)
      await refresh(undefined,fileKey(home.setup.model))
      break
    case 'level':
      if (!sheet.open || view !== 'home' || !value || !Object.hasOwn(tests,value)) break
      rememberLevel(value as Level)
      await refresh('[data-action="levels"]')
      break
    case 'replace-copy': await replaceCopy(button as HTMLButtonElement); break
    case 'smaller': {
      if (!home || view !== 'home' || sheet.open || root.hasAttribute('aria-busy') || !root.contains(button)) break
      const file = smallerChoice(home)
      if (!file) break
      const layers = home.choices.layers === 0 ? 0 : null
      Object.assign(choices,home.choices,{selected:file.id,layers,repairEngine:false})
      await refresh(undefined,file)
      break
    }
    case 'processor':
    case 'repair-engine': {
      if (!home || (view !== 'home' && view !== 'message') || root.hasAttribute('aria-busy') || !root.contains(button)) break
      const {model,layers} = home.setup
      const repair = action === 'repair-engine'
      Object.assign(choices,home.choices,{selected:model.id,layers:repair ? layers : 0,repairEngine:repair})
      show('loading',`<p class="waiting" role="status">${repair ? 'Checking space for a separate engine…' : 'Checking processor and memory…'}</p>`)
      await refresh(undefined,fileKey(model))
      break
    }
    case 'models': case 'results': await selectFolder(action, button as HTMLButtonElement); break
    case 'record': {
      const run = id === undefined ? last : context?.history.find(r => r.id === id)
      if (run && context) {
        const canReview = !!context.reviewable && Object.hasOwn(context.reviewable,run.id)
        record(run, matchesFile(run,context.setup.model) ? context : undefined, canReview, view === 'home')
      }
      break
    }
    case 'local-review':
    case 'review': {
      const localOnly = action === 'local-review'
      if (!context?.reviewable || !id || !Object.hasOwn(context.reviewable,id) || root.hasAttribute('aria-busy')) break
      if (localOnly ? (view !== 'home' && view !== 'message') || sheet.open || !root.contains(button) : !sheet.open || !sheet.contains(button)) break
      const run = localOnly ? localReview(context) : context.history.find(r => r.id === id)
      const model = context.reviewable[id]
      if (run?.id !== id || !model) break
      choices.selected = model
      choices.layers = null
      choices.repairEngine = false
      if (run.checkLevel) choices.level = run.checkLevel
      await refresh(undefined,{identity:run.identity,quant:run.quant,localOnly})
      break
    }
    case 'priority':
      if (choices.priority === value) break
      choices.repairEngine = false
      choices.selected = choices.layers = null
      choices.priority = value as Priority
      savePreference('priority', choices.priority)
      await refresh(`[data-value="${choices.priority}"]`)
      break
    case 'reserve':
      choices.reserve = (button as HTMLInputElement).checked
      savePreference('reserve', String(choices.reserve))
      await refresh('[data-action="reserve"]')
      break
    case 'home': case 'refresh':
      if (action === 'home' && view === 'home' && top.contains(button)) break
      await refresh()
      break
    case 'test': case 'chat': case 'xray': await start(action); break
    case 'end-session':
      if (view !== 'unknown') break
      button.setAttribute('disabled','')
      try { await requestStop(epoch) } catch { /* Retry below. */ }
      button.removeAttribute('disabled')
      if (view === 'unknown') await checkSession()
      break
    case 'cancel': {
      const job = active || 'test'
      const turn = ++epoch
      button.setAttribute('disabled', '')
      // An explicit stop clears private text before the worker acknowledges it,
      // even if automatic shutdown won the race on the other side of the bridge.
      if ((view === 'chat' || launching) && home) {
        showProgress(home,{...initial, stage:'stopping'},job)
      }
      try {
        await stopWorker(turn)
        await poll(turn, job)
      } catch { if (turn === epoch) recover() }
      break
    }
  }
})

document.addEventListener('keydown', event => {
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'k') return
  event.preventDefault()
  if (search.open) search.close()
  else top.querySelector<HTMLButtonElement>('.find')!.click()
})

protectActivation()
tooltips()
tools()
void boot()
void monitor()
