import { api } from './bridge.js'
import type { Job, Status } from './bridge.js'
import { answer } from './message.js'
import { Inspector, machineView } from './machine.js'
import { instrumentPanel } from './instrument.js'
import { details, history, record } from './panels.js'
import type { Choices, Home, Priority, Run } from './types.js'
import { chat, header, notice, recommendation, result, working } from './views.js'

const root = document.querySelector<HTMLElement>('#workspace')!
const top = document.querySelector<HTMLElement>('#top')!
const announce = document.querySelector<HTMLElement>('#announce')!
const sheet = document.querySelector<HTMLDialogElement>('#sheet')!
let inspector: Inspector | undefined
let panel: ReturnType<typeof instrumentPanel> | undefined
let home: Home | undefined
let last: Run | null = null
let view: 'loading' | 'home' | 'machine' | 'test' | 'result' | 'chat' | 'message' = 'loading'
let epoch = 0
let smokeTrial = false
let light = localStorage.getItem('theme') === 'light'
const choices: Choices = {
  priority: (['balanced', 'speed', 'quality', 'quiet'].find(v => v === localStorage.getItem('priority')) || 'balanced') as Priority,
  reserve: localStorage.getItem('reserve') === 'true', context: 4096, selected: null, layers: null,
}

function tools() {
  document.documentElement.dataset.theme = light ? 'light' : 'dark'
  top.innerHTML = header(light, !home || view === 'test' || view === 'chat')
}

function show(page: typeof view, content: string, focus = true, preserveScroll = false) {
  panel?.dispose()
  panel = undefined
  inspector?.dispose()
  inspector = undefined
  view = page
  tools()
  root.innerHTML = content
  root.removeAttribute('aria-busy')
  if (focus) root.focus({preventScroll: true})
  if (!preserveScroll) window.scrollTo({top: 0})
}

function fail(error: unknown, retry = false) {
  if (smokeTrial) void api.rendered(false, true, 'test')
  show('message', notice(retry ? 'Could not check this computer' : 'Could not finish', String(error), retry))
}

async function refresh(restoreFocus?: string) {
  const turn = ++epoch
  root.setAttribute('aria-busy', 'true')
  try {
    const h = await api.home(choices)
    if (epoch !== turn) return
    home = h
    show('home', recommendation(h), !restoreFocus && turn !== 1, !!restoreFocus)
    panel = instrumentPanel()
    panel.readings(h.machine, h.setup)
    if (turn === 1) {
      await document.fonts.ready
      requestAnimationFrame(() => requestAnimationFrame(() => {
        document.documentElement.dataset.ready = ''
        const title = root.querySelector('h1')
        const action = root.querySelector<HTMLButtonElement>('.primary')
        const visible = title?.textContent === h.setup.model.title && !!action?.getBoundingClientRect().height
        void api.rendered(visible).then(trial => {
          if (!trial || turn !== epoch) return
          smokeTrial = true
          if (action?.dataset.action === 'test' && ((h.setup.model.id === 'q25-05' && h.setup.layers === 0) || (h.setup.installed && !h.setup.runtimeBytes))) action.click()
          else void api.rendered(false, true, h.machine.busy ? 'busy' : h.setup.blocked ? 'blocked' : 'click')
        })
      }))
    }
    if (restoreFocus) {
      root.querySelector<HTMLElement>(restoreFocus)?.focus({preventScroll: true})
      announce.textContent = `Recommendation updated. ${h.setup.model.title}.`
    }
  } catch (e) {
    if (turn === epoch) fail(e, true)
    if (turn === 1 && window.__TAURI__) void api.rendered(false, false, 'profile')
  }
}

function inspect(h: Home, live = false, focus = '') {
  ++epoch
  show('machine', machineView(h, live))
  inspector = new Inspector(root,h,live,inspect,n => {
    choices.selected = h.setup.model.id
    choices.layers = n
    void refresh()
  })
  if (focus) root.querySelector<HTMLElement>(focus)?.focus({preventScroll: true})
}

async function monitor() {
  if (inspector?.live && !document.hidden && !sheet.open) {
    const current = inspector
    try {
      const machine = await api.sample()
      if (current === inspector) current.sample(machine)
    } catch {
      if (current === inspector) current.stale()
    }
  }
  if (home && view === 'home' && !document.hidden && !sheet.open) {
    const snapshot = home
    try {
      const machine = await api.sample()
      if (view === 'home' && home === snapshot) panel?.readings(machine, snapshot.setup)
    } catch {
      const stamp = document.querySelector('#sample')
      if (stamp) stamp.textContent = 'Sensor paused'
    }
  }
  if (view === 'chat') {
    const turn = epoch
    try {
      const st = await api.status()
      if (turn === epoch && st.stage === 'idle') await refresh()
      if (turn === epoch && st.stage === 'failed') fail(st.error || 'Local chat ended.')
    } catch { /* A send or stop still reports a command error. */ }
  }
  window.setTimeout(monitor, 2000)
}

const initial: Status = {stage: 'preflight', fraction: null, output: '', run: null, error: null}
async function start(job: Job) {
  if (!home || view === 'test' || view === 'chat' || root.hasAttribute('aria-busy')) return
  const turn = ++epoch
  displayed = initial.stage
  show('test', working(home, initial))
  try {
    await api.start(home, job)
    if (turn === epoch) await poll(turn, job)
  } catch (e) {
    if (turn === epoch) fail(e)
  }
}

async function poll(turn: number, job: Job) {
  if (turn !== epoch || !home) return
  try {
    const state = await api.status()
    if (turn !== epoch) return
    switch (state.stage) {
      case 'failed': return fail(state.error || 'The local runtime stopped. Check available memory and try again.')
      case 'idle': case 'cancelled':
        if (job === 'chat') return refresh()
        return show('message', notice('Test cancelled', 'No result was counted. Verified files stay on disk for next time.'))
      case 'complete':
        if (!state.run) return fail('The test finished without a measurement.')
        last = state.run
        home.history.unshift(last)
        home.setup.last = last
        show('result', result(last))
        if (smokeTrial) requestAnimationFrame(() => {
          const visible = !!root.querySelector<HTMLButtonElement>('[data-action="chat"]')?.offsetHeight
          void api.rendered(visible, true, 'result')
        })
        return
      case 'ready':
        if (view !== 'chat') show('chat', chat(home))
        else reply(state.output, true)
        root.querySelector('textarea')?.focus()
        return
      case 'reply': reply(state.output, false); break
      default: {
        const focus = document.activeElement?.matches('[data-action="cancel"]')
        if (state.stage !== displayed || view === 'chat') {
          displayed = state.stage
          root.innerHTML = working(home, state)
          announce.textContent = root.querySelector('h1')?.textContent || ''
          if (focus) root.querySelector<HTMLElement>('[data-action="cancel"]')?.focus()
        } else if (state.fraction !== null) {
          root.querySelector('progress')!.value = state.fraction
          root.querySelector('.reason')!.textContent = `${Math.floor(100 * state.fraction)}% complete`
        }
      }
    }
    window.setTimeout(() => void poll(turn, job), state.stage === 'reply' ? 70 : 240)
  } catch (error) {
    if (turn === epoch) fail(error)
  }
}

let displayed = ''
function reply(value: string, done: boolean) {
  const log = root.querySelector<HTMLElement>('#messages')!
  const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 60
  if (done && value) answer(log.lastElementChild!, value)
  else log.lastElementChild!.textContent = value || (done ? 'The model returned no text.' : 'Reading…')
  if (follow) log.scrollTop = log.scrollHeight
  root.querySelector<HTMLButtonElement>('#compose button')!.disabled = !done
}

root.addEventListener('submit', async event => {
  event.preventDefault()
  const field = root.querySelector('textarea')
  const send = root.querySelector<HTMLButtonElement>('#compose button')
  if (view !== 'chat' || !field || !send || send.disabled || !field.value.trim()) return
  const message = field.value.trim()
  send.disabled = true
  const log = root.querySelector<HTMLElement>('#messages')!
  log.querySelector('.waiting')?.remove()
  const user = document.createElement('p')
  user.className = 'mine'
  user.textContent = message
  log.append(user, document.createElement('p'))
  log.scrollTop = log.scrollHeight
  field.value = ''
  const turn = ++epoch
  try {
    await api.send(message)
    if (turn === epoch) await poll(turn, 'chat')
  } catch (e) {
    if (turn === epoch) reply(String(e), true)
  }
})

root.addEventListener('keydown', e => {
  if (e.target instanceof HTMLTextAreaElement && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    e.target.form?.requestSubmit()
  }
})

async function selectFolder(source: 'models' | 'results', button: HTMLButtonElement) {
  const status = sheet.querySelector<HTMLElement>('.folder-status')!
  button.disabled = true
  status.textContent = 'Choose a folder…'
  try {
    const response = await api.folder(source)
    if (!response) { status.textContent = ''; return }
    const {added, duplicates, skipped} = response
    const feedback = source === 'results'
      ? `${added} measurements added · ${duplicates} already saved · ${skipped} incomplete or unknown reports.`
      : added ? `Found ${added} matching file set${added === 1 ? '' : 's'}. Home has been updated.`
        : 'No complete file matches. Choose the folder that contains the GGUF files.'
    status.textContent = feedback
    if (added > 0 && home) {
      const updated = await api.home(choices)
      if (view === 'home') {
        home = updated
        panel?.dispose()
        root.innerHTML = recommendation(home)
        panel = instrumentPanel()
        panel.readings(home.machine, home.setup)
      } else {
        home.history = updated.history
      }
      if (sheet.open && sheet.contains(button)) {
        if (source === 'results') history(home)
        else details(home)
        sheet.querySelector<HTMLElement>('.folder-status')!.textContent = feedback
        sheet.querySelector<HTMLElement>(`[data-action="${source}"]`)?.focus()
      }
    }
  } catch (e) {
    status.textContent = String(e)
  } finally {
    button.disabled = false
  }
}

document.addEventListener('click', async event => {
  const button = (event.target as Element).closest<HTMLElement>('[data-action]')
  if (!button) return
  const { action, value, index } = button.dataset
  switch (action) {
    case 'machine':
      if (home && view === 'home') inspect(home)
      break
    case 'reset':
      choices.selected = choices.layers = null
      await refresh()
      break
    case 'theme':
      light = !light
      localStorage.setItem('theme', light ? 'light' : 'dark')
      tools()
      top.querySelector<HTMLButtonElement>('[data-action="theme"]')?.focus()
      break
    case 'close': sheet.close(); break
    case 'history': if (home) history(home); break
    case 'setup': if (home) details(home); break
    case 'models': case 'results': await selectFolder(action, button as HTMLButtonElement); break
    case 'record': {
      const run = index === undefined ? last : home?.history[Number(index)]
      if (run) record(run, run.identity === home?.setup.last?.identity ? home : undefined)
      break
    }
    case 'priority':
      if (choices.priority === value) break
      choices.selected = choices.layers = null
      choices.priority = value as Priority
      localStorage.setItem('priority', choices.priority)
      await refresh(`[data-value="${choices.priority}"]`)
      break
    case 'reserve':
      choices.reserve = (button as HTMLInputElement).checked
      localStorage.setItem('reserve', String(choices.reserve))
      await refresh('[data-action="reserve"]')
      break
    case 'home': case 'refresh': await refresh(); break
    case 'test': case 'chat': await start(action); break
    case 'cancel': {
      const job = view === 'chat' ? 'chat' : 'test'
      const turn = ++epoch
      button.setAttribute('disabled', '')
      try {
        await api.stop()
        await poll(turn, job)
      } catch (e) { fail(e) }
      break
    }
  }
})

tools()
void refresh()
void monitor()
