import { api } from './bridge.js'
import { beginDaily, changeDaily, dailyReminder, markAttempt } from './daily.js'
import { checkIndexTask, olderWeek, type Entry, type Index } from './explore-data.js'
import { indexAdditions, indexDates, indexSheet } from './explore-detail.js'
import { fileKey } from './matching.js'
import { number } from './format.js'
import { inView } from './visibility.js'

interface Request {
  automatic: boolean
  cancelled: boolean
  id?: string
  done?: Promise<void>
}

const checking = 'Checking the published index on GitHub…'

export function additions(previous: Index, next: Index) {
  const reviewed = (row: Entry) => row.publisherCheckedAt==null
  const key = (row: Entry) => {
    const {identity,quant} = fileKey(row.setup.model)
    return quant+':'+identity
  }
  const prior = new Set(previous.rows.filter(reviewed).map(key))
  const models = next.rows.filter(r=>reviewed(r) && !prior.has(key(r))).map(r=>r.setup.model)
  const tools = next.directory.tools.filter(t=>!previous.directory.tools.some(old=>
    old.id===t.id || (t.repo && t.repo.toLowerCase()===old.repo?.toLowerCase() && t.kind===old.kind)))
  return [...models,...tools]
}

function receipt(next: Index, cancelled: boolean) {
  const result = cancelled ? 'The index was saved before the stop reached it.' :
    olderWeek(next.trends.through) ? 'Index checked. Only past activity is available.' :
    next.cache.activityCurrent ? 'Index and activity checked.' :
    'Index checked. No new activity readings were available.'
  if (!next.rigs) return result+' Rig reports are unavailable.'
  return result+(next.rigs.revision!==next.cache.revision ? ' Showing earlier rig reports.' : '')
}

// A completed daily check can change the order or identity of the rows.
// Hold that response until the next view change or a visit to the index sheet.
export class IndexCheck {
  private current?: Request
  private ready?: Index
  private added: ReturnType<typeof additions> = []
  private note = ''
  private label = ''
  private failed = false

  constructor(private root: HTMLElement, private sheet: HTMLDialogElement, signal: AbortSignal,
    private apply: (data: Index, focus: string)=>void) {
    sheet.addEventListener('input', e=>{
      const field = e.target
      if (!(field instanceof HTMLInputElement) || field.dataset.daily!=='index') return
      changeDaily('index',field,sheet)
      if (!field.checked && this.current?.automatic) void this.cancel()
    },{signal})
  }

  daily(data: Index) {
    if (beginDaily('index',data.cache.checkedAt)) this.start(data,true)
  }

  start(data: Index, automatic = false) {
    if (this.current) return
    const req: Request = {automatic,cancelled:false}
    this.current = req
    this.failed = false
    this.note = checking
    if (!automatic) this.progress(true)
    this.status('Checking GitHub…')
    req.done = this.check(data,req)
  }

  // Wait through reservation as well as the native read. An explicit
  // lookup takes priority, but two daily checks should both get a turn.
  beforePublisher(automatic: boolean) {
    if (!automatic) void this.cancel()
    return this.current?.done ?? api.pendingRefresh()
  }

  private async check(data: Index, req: Request) {
    const active = () => this.current===req
    const stopped = () => req.cancelled || (!req.automatic && !this.inSheet())
    try {
      const pending = api.pendingRefresh()
      if (pending) {
        await pending
        if (!active()) return
        if (stopped()) return this.finish('Update cancelled before contacting GitHub.')
      }
      const id = await api.reserveRefresh()
      if (!active() || stopped()) {
        await api.cancelRefresh(id)
        if (active()) this.finish('Update cancelled before contacting GitHub.')
        return
      }
      req.id = id
      if (!req.automatic) markAttempt('index')
      const next = await api.browse(data.choices,id)
      if (!active()) return
      checkIndexTask(next,data.choices)
      this.added = additions(this.ready ?? data,next)
      this.finish(receipt(next,req.cancelled),next)
    } catch (error) {
      if (active()) this.finish(`${error instanceof Error ? error.message : error} You can still browse your local copy.`)
    }
  }

  private inSheet() {
    return this.sheet.open && !!this.sheet.querySelector('.refresh-note')
  }

  private finish(note: string, next?: Index) {
    const stopped = this.current?.cancelled
    this.current = undefined
    this.failed = !next && !stopped
    this.note = note
    if (next) this.ready = next
    const saved = this.added.length ? number(this.added.length)+' added to index' : 'GitHub checked'
    this.status(next ? saved : stopped ? 'Check cancelled' : 'GitHub check failed')
    if (!this.inSheet()) return
    if (next) {
      this.sheet.querySelector<HTMLElement>('[data-index-dates]')!.innerHTML = indexDates(next)
      const revision = this.sheet.querySelector<HTMLDetailsElement>('[data-index-revision]')!
      revision.hidden = !next.cache.revision
      revision.querySelector('.hash')!.textContent = next.cache.revision ?? ''
    }
    this.progress(false,!!next)
  }

  open(data: Index) {
    const shown = this.ready ?? data
    indexSheet(shown)
    this.progress(!!this.current,true)
    dailyReminder('index',shown.cache.checkedAt,this.sheet.querySelector<HTMLElement>('.refresh-note')!)
  }

  dismiss() {
    if (!this.sheet.querySelector('.refresh-note')) return
    this.release()
    this.accept()
  }

  accept(focus = '[data-index="about"]') {
    const next = this.take()
    if (next) this.apply(next,focus)
    return next
  }

  reset() {
    this.release()
    this.take()
    this.status('')
    this.added = []
    this.note = ''
  }

  take() {
    const ready = this.ready
    this.ready = undefined
    if (ready && !this.current) this.status('')
    return ready
  }

  private status(label: string) {
    this.label = label
    this.paint()
  }

  paint() {
    const status = this.root.querySelector<HTMLElement>('[data-index-status]')
    if (status) status.textContent = this.label
  }

  private progress(busy: boolean, update = false) {
    const button = this.sheet.querySelector<HTMLButtonElement>('[data-index="update"]')!
    const cancel = this.sheet.querySelector<HTMLButtonElement>('[data-index="cancel"]')!
    const focus = document.activeElement
    this.feedback(this.note)
    const choices = this.sheet.querySelector<HTMLElement>('[data-index-additions]')!
    if (update) choices.innerHTML = indexAdditions(this.added)
    choices.inert = busy
    this.sheet.querySelector<HTMLButtonElement>('[data-index="recent"]')!.disabled = busy
    const note = this.sheet.querySelector<HTMLElement>('.refresh-note')!
    if (!busy && this.added.length) note.setAttribute('aria-describedby','added-label')
    else note.removeAttribute('aria-describedby')
    cancel.hidden = !busy
    cancel.disabled = !!this.current?.cancelled
    button.disabled = busy
    if (busy && focus===button) {
      if (note.getBoundingClientRect().bottom>innerHeight) note.scrollIntoView({block:'nearest'})
      cancel.focus({preventScroll:true})
      cancel.scrollIntoView({block:'nearest'})
    }
  }

  private feedback(text:string) {
    this.note = text
    const el = this.sheet.querySelector<HTMLElement>('.refresh-note')
    if (el) {
      // Keep a manual stop and its eventual result visible. A reader who
      // moved to the dates or the daily preference owns that position.
      const focus = document.activeElement
      const following = focus===el || focus?.matches('[data-index="cancel"]')
      const reveal = following && inView(focus)
      el.toggleAttribute('data-failed',this.failed)
      el.textContent = text
      if (following) el.focus({preventScroll:true})
      if (reveal && el.getBoundingClientRect().bottom>innerHeight) el.scrollIntoView({block:'nearest'})
    }
  }

  async cancel() {
    const request = this.current
    if (!request || request.cancelled) return
    request.cancelled = true
    const button = this.sheet.querySelector<HTMLButtonElement>('[data-index="cancel"]')
    if (button) {
      this.feedback('Stopping the update…')
      button.disabled = true
    }
    if (request.id) {
      try { await api.cancelRefresh(request.id) }
      catch {
        if (this.current===request) this.feedback('Couldn’t confirm the stop. Waiting for the update to finish.')
      }
    }
  }

  release() {
    if (!this.current) return
    void this.cancel()
    this.current = undefined
    this.note = ''
    this.status('')
  }
}
