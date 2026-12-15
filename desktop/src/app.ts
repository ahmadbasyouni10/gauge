import { api } from './bridge.js'
import type { Job, Status } from './bridge.js'
import { readings } from './instrument.js'
import { details, history, record } from './panels.js'
import type { Choices, Home, Priority, Run } from './types.js'
import { chat, header, notice, recommendation, result, working } from './views.js'

const root = document.querySelector<HTMLElement>('#workspace')!
const top = document.querySelector<HTMLElement>('#top')!
const announce = document.querySelector<HTMLElement>('#announce')!
const sheet = document.querySelector<HTMLDialogElement>('#sheet')!
let home: Home | undefined
let last: Run | null = null
let view: 'loading' | 'home' | 'test' | 'result' | 'chat' | 'message' = 'loading'
let epoch = 0
let light = localStorage.getItem('theme') === 'light'
const choices: Choices = {
  priority: (['balanced', 'speed', 'quality', 'quiet'].find(v => v === localStorage.getItem('priority')) || 'balanced') as Priority,
  reserve: localStorage.getItem('reserve') === 'true', context: 4096, selected: null, layers: null,
}

function tools() {
  document.documentElement.dataset.theme = light ? 'light' : 'dark'
  top.innerHTML = header(light, !home || view === 'test' || view === 'chat')
}

function show(page: typeof view, content: string, focus = true) {
  view = page
  tools()
  root.innerHTML = content
  root.removeAttribute('aria-busy')
  if (focus) root.focus({preventScroll: true})
  window.scrollTo({top: 0})
}

function fail(error: unknown, retry = false) {
  show('message', notice(retry ? 'Could not check this computer' : 'Could not finish', String(error), retry))
}

async function refresh(restoreFocus?: string) {
  const turn = ++epoch
  root.setAttribute('aria-busy', 'true')
  try {
    const h = await api.home(choices)
    if (epoch !== turn) return
    home = h
    show('home', recommendation(h), !restoreFocus && turn !== 1)
    readings(h.machine, h.setup)
    if (turn === 1) {
      await document.fonts.ready
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const title = root.querySelector('h1')
        const action = root.querySelector<HTMLButtonElement>('.primary')
        const visible = title?.textContent === h.setup.model.title && !!action?.getBoundingClientRect().height
        void api.rendered(visible)
      }))
    }
    if (restoreFocus) {
      root.querySelector<HTMLElement>(restoreFocus)?.focus({preventScroll: true})
      announce.textContent = `Recommendation updated. ${h.setup.model.title}.`
    }
  } catch (e) {
    if (turn === epoch) fail(e, true)
    if (turn === 1 && window.__TAURI__) void api.rendered(false)
  }
}

async function monitor() {
  if (home && view === 'home' && !document.hidden && !sheet.open) {
    const snapshot = home
    try {
      const machine = await api.sample()
      if (view === 'home' && home === snapshot) readings(machine, snapshot.setup)
    } catch {
      const stamp = document.querySelector('#sample')
      if (stamp) stamp.textContent = 'Sensor paused'
    }
  }
  window.setTimeout(monitor, 2000)
}

const initial: Status = {stage: 'preflight', fraction: null, output: '', run: null, error: null}
async function start(job: Job) {
  if (!home || view === 'test' || view === 'chat' || root.hasAttribute('aria-busy')) return
  const turn = ++epoch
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
        return show('result', result(last))
      case 'ready':
        if (view !== 'chat') show('chat', chat(home))
        else reply(state.output, true)
        root.querySelector('textarea')?.focus()
        return
      case 'reply': reply(state.output, false); break
      default: {
        const focus = document.activeElement?.matches('[data-action="cancel"]')
        const html = working(home, state)
        if (html !== displayed) {
          displayed = html
          root.innerHTML = html
          if (focus) root.querySelector<HTMLElement>('[data-action="cancel"]')?.focus()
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
  log.lastElementChild!.textContent = value || (done ? 'The model returned no text.' : 'Reading…')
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

document.addEventListener('click', async event => {
  const button = (event.target as Element).closest<HTMLElement>('[data-action]')
  if (!button) return
  const { action, value, index } = button.dataset
  switch (action) {
    case 'theme':
      light = !light
      localStorage.setItem('theme', light ? 'light' : 'dark')
      tools()
      top.querySelector<HTMLButtonElement>('[data-action="theme"]')?.focus()
      break
    case 'close': sheet.close(); break
    case 'history': if (home) history(home); break
    case 'setup': if (home) details(home); break
    case 'record': {
      const run = index === undefined ? last : home?.history[Number(index)]
      if (run) record(run)
      break
    }
    case 'priority':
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
