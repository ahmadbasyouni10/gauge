import { api } from './bridge.js'
import { beginDaily, changeDaily, markAttempt } from './daily.js'
import { olderWeek, type Index } from './explore-data.js'
import { indexSheet } from './explore-detail.js'

interface Request {
  automatic: boolean
  cancelled: boolean
  id?: string
}

const checking = 'Checking the published index on GitHub…'

// A completed daily check can change the order or identity of the rows.
// Hold that response until the next view change or a visit to the index sheet.
export class IndexCheck {
  private current?: Request
  private running?: Promise<void>
  private ready?: Index
  private note = ''
  private label = ''

  constructor(private root: HTMLElement, private sheet: HTMLDialogElement, signal: AbortSignal,
    private apply: (data: Index)=>void) {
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
    this.note = checking
    if (!automatic) this.showProgress()
    this.status('Checking GitHub…')
    void this.check(data,req)
  }

  private async check(data: Index, req: Request) {
    const active = () => this.current===req
    try {
      if (this.running) {
        await this.running
        if (!active()) return
        if (req.cancelled) return this.finish(data,'Update cancelled before contacting GitHub.')
      }
      const id = await api.reserveRefresh()
      if (!active() || req.cancelled || (!req.automatic && !this.sheet.open)) {
        await api.cancelRefresh(id)
        if (active()) this.finish(data,'Update cancelled before contacting GitHub.')
        return
      }
      req.id = id
      if (!req.automatic) markAttempt('index')
      const response = api.browse(data.choices,id)
      this.running = response.then(()=>{},()=>{})
      let next: Index
      try { next = await response }
      finally { this.running = undefined }
      if (!active()) return
      if (next.choices.level!==data.choices.level) throw 'The index returned a different test. Try again.'
      this.ready = next
      this.finish(data,req.cancelled ? 'The index was saved before the stop reached it.' :
        olderWeek(next.trends.through) ? 'Index checked. Only past activity is available.' :
        next.cache.activityCurrent ? 'Index and activity checked. See the dates below.' :
        'Index checked. No new activity readings were available.')
    } catch (error) {
      if (active()) this.finish(data,`${error} You can still browse your local copy.`)
    }
  }

  private finish(data: Index, note: string) {
    this.current = undefined
    this.note = note
    if (this.sheet.open && this.sheet.querySelector('.refresh-note')) this.open(data)
    else this.status(this.ready ? 'Index checked' : 'Check interrupted')
  }

  open(data: Index) {
    const next = this.take()
    if (next) this.apply(next)
    indexSheet(next ?? data,this.note)
    if (this.current) this.showProgress()
  }

  take() {
    const ready = this.ready
    this.ready = undefined
    if (!this.current) this.status('')
    return ready
  }

  private status(label: string) {
    this.label = label
    this.paint()
  }

  paint() {
    const trigger = this.root.querySelector<HTMLElement>('[data-index="about"]')
    const stamp = trigger?.querySelector<HTMLElement>('[data-index-date]')
    const status = trigger?.querySelector<HTMLElement>('[data-index-status]')
    if (status && stamp) {
      stamp.hidden = !!this.label
      status.textContent = this.label
    }
  }

  private showProgress() {
    const button = this.sheet.querySelector<HTMLButtonElement>('[data-index="update"]')!
    button.dataset.index = 'cancel'
    button.textContent = 'Cancel update'
    this.feedback(checking)
  }

  private feedback(text:string) {
    this.note = text
    const el = this.sheet.querySelector<HTMLElement>('.refresh-note')
    if (el) el.textContent = text
  }

  async cancel() {
    const request = this.current
    if (!request || request.cancelled) return
    request.cancelled = true
    const button = this.sheet.querySelector<HTMLButtonElement>('[data-index="cancel"]')
    if (button) {
      button.disabled = true
      this.feedback('Stopping the update…')
    }
    if (request.id) {
      try { await api.cancelRefresh(request.id) }
      catch {
        if (this.current===request) this.feedback('Couldn’t confirm the stop. Waiting for the update to finish.')
      }
    }
  }

  // The publisher and the catalog share one native request slot. A second
  // request can reserve it only after the first reader releases it.
  release() {
    if (!this.current) return this.running
    void this.cancel()
    this.current = undefined
    this.note = ''
    this.status('')
    return this.running
  }
}
