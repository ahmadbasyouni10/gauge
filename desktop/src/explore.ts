import { api } from './bridge.js'
import { attempts } from './coding.js'
import { advanceDay, catalogView, entries } from './explore-view.js'
import { days, eligible, matches, olderWeek, purpose, purposes, reviewLevel, skipped, trialFor, type Browse, type Filters, type Index, type Section } from './explore-data.js'
import { fileSheet, indexSheet, toolSheet } from './explore-detail.js'
import { esc, graphicsBlocked } from './format.js'
import { isChat } from './prediction.js'
import { fileKey, type FileKey } from './matching.js'
import { Publisher } from './publisher.js'
import { previewSheet, reportSheet } from './rigs.js'
import type { ChatLevel, Choices, Run } from './types.js'

type Pick = (choices: Choices, expected: FileKey) => void
type Mode = 'read' | 'refresh'
interface Refresh { id?: string, cancelled: boolean }

export class Explorer {
  private data?: Index
  private filters: Filters = { section:'models', view:'all', search:'', job:'chat' }
  private readonly chatLevel: ChatLevel
  private pending?: Choices
  private lifetime = new AbortController()
  private day = 0
  private midnight?: number
  private serial = 0
  private update?: Refresh
  private message = ''
  private readingStudy = false
  private readonly allFiles: boolean
  private publisher: Publisher
  private returnToFiles?: ()=>void

  constructor(private root: HTMLElement, private sheet: HTMLDialogElement, defaults: Choices,
    private history: Run[], private choose: Pick, private compare: () => void,
    initial: {section?: Section, chat?: ChatLevel, allFiles?: boolean} = {}) {
    this.chatLevel = isChat(defaults.level) ? defaults.level : initial.chat ?? 'quick'
    this.filters.section = initial.section ?? 'models'
    this.allFiles = !!initial.allFiles
    const signal = this.lifetime.signal
    this.publisher = new Publisher(sheet,signal,(selected,expected)=>{
      const data = this.data
      if (!data) return
      const row = data.rows.find(row=>row.setup.model.id===selected)
      const level = row ? reviewLevel(data,row) : data.choices.level
      this.choose({...data.choices,selected,level,layers:null},expected)
    })
    document.addEventListener('click',e => this.click(e),{signal})
    document.addEventListener('visibilitychange',this.checkDay,{signal})
    window.addEventListener('pageshow',this.checkDay,{signal})
    window.addEventListener('focus',this.checkDay,{signal})
    root.addEventListener('input', e => this.search(e),{signal})
    root.addEventListener('change',e => this.change(e),{signal})
    sheet.addEventListener('close', () => {
      if (!sheet.open) {
        this.returnToFiles = undefined
        this.abandon()
        this.checkDay()
      }
    },{signal})
    void this.load('read',defaults)
  }

  get coding() {
    return this.data?.coding
  }

  historyChanged(history: Run[]) {
    this.history = history
    // Supersede even an unfinished task or context change with a local read.
    const choices = this.pending ?? this.data?.choices
    if (choices) void this.load('read',choices)
  }

  dispose() {
    ++this.serial
    clearTimeout(this.midnight)
    this.lifetime.abort()
    this.abandon()
  }

  private abandon() {
    if (this.update) {
      ++this.serial
      void this.cancel()
      this.update = undefined
    }
  }

  private async load(mode: Mode, choices: Choices, focus?: string) {
    if (this.update) {
      if (mode==='refresh') return
      this.abandon()
    }
    const ticket = ++this.serial
    const first = !this.data
    const request: Refresh | undefined = mode==='refresh' ? {cancelled:false} : undefined
    const active = () => ticket === this.serial
    this.message = ''
    if (request) {
      this.update = request
      const button = this.sheet.querySelector<HTMLButtonElement>('[data-index="update"]')!
      button.dataset.index = 'cancel'
      button.textContent = 'Cancel update'
      this.feedback('Checking the published index on GitHub…')
    } else {
      this.pending = choices
      this.root.innerHTML = '<p class="waiting" role="status">Checking which files fit…</p>'
    }
    try {
      if (request) {
        const id = await api.reserveRefresh()
        if (!active() || request.cancelled || !this.sheet.open) {
          await api.cancelRefresh(id)
          if (active() && this.sheet.open) indexSheet(this.data!, 'Update cancelled before contacting GitHub.')
          return
        }
        request.id = id
      }
      const data = await api.browse(choices,request?.id ?? null)
      if (!active()) return
      if (data.choices.level !== choices.level) throw 'The index returned a different test. Try again.'
      this.data = data
      if (!isChat(choices.level)) this.filters.job = choices.level
      else if (!data.coding || this.filters.job !== 'code') this.filters.job = 'chat'
      if (first && !this.allFiles && this.filters.section === 'models') {
        // A skipped task in an earlier chat explains why the personal list
        // is empty. A new user without that history needs files to try.
        const relevant = data.rows.some(r=>eligible(data,r,this.filters.job,false) ||
          (!isChat(choices.level) && (skipped(r,choices.level) || trialFor(r,choices.level)?.verdict)))
        if (relevant) this.filters.view = 'personal'
      }
      if (request) {
        this.message = request.cancelled ? 'The index was saved before the stop reached it.' :
          olderWeek(data.trends.through) ? 'Index checked. Only past activity is available.' :
          data.cache.activityCurrent ? 'Index and activity checked. See the dates below.' :
          'Index checked. No new activity readings were available.'
        if (this.sheet.open && this.sheet.querySelector('.refresh-note')) indexSheet(data,this.message)
      }
      this.render(focus)
      this.pending = undefined
    } catch (error) {
      if (!active()) return
      if (!request) {
        this.root.innerHTML = `<section class="focus"><h1 class="stage">Couldn’t read the index</h1>
          <p class="reason">${esc(error)}</p><button class="secondary" data-index="retry">Try again</button></section>`
        if (!this.sheet.open && !document.activeElement?.closest('header')) {
          this.root.querySelector<HTMLElement>('[data-index="retry"]')?.focus()
        }
        return
      }
      this.message = `${error} You can still browse your local copy.`
      if (this.sheet.open && this.sheet.querySelector('.refresh-note')) indexSheet(this.data!,this.message)
    } finally {
      if (active()) this.update = undefined
    }
  }

  private feedback(text: string) {
    const el = this.sheet.querySelector<HTMLElement>('.refresh-note')
    if (el) el.textContent = text
  }

  private async cancel() {
    const request = this.update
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
        if (this.update === request) this.feedback('Couldn’t confirm the stop. Waiting for the update to finish.')
      }
    }
  }

  private scheduleMidnight() {
    clearTimeout(this.midnight)
    const now = Date.now()
    this.day = Math.floor(now/days)
    this.midnight = window.setTimeout(this.checkDay,days-now%days+1)
  }

  private checkDay = () => {
    if (!this.data || this.pending || document.hidden || this.sheet.open) return
    if (this.day!==Math.floor(Date.now()/days)) advanceDay(this.root,this.data,this.filters)
    this.scheduleMidnight()
  }

  private render(focus?: string) {
    if (!this.data) return
    if (this.filters.job === 'code' && !['personal','top'].includes(this.filters.view)) this.filters.job = 'chat'
    this.root.innerHTML = catalogView(this.data,this.filters,this.history,this.readingStudy)
    this.scheduleMidnight()
    if (this.sheet.open || document.activeElement?.closest('header')) return
    if (focus) this.root.querySelector<HTMLElement>(focus)?.focus({preventScroll:true})
    else this.root.focus({preventScroll:true})
  }

  private change(event: Event) {
    const el = event.target
    if (!this.data || !(el instanceof HTMLSelectElement)) return
    const spec = {...this.data.choices}
    if (el.dataset.filter==='section') {
      this.readingStudy = false
      this.filters = {...this.filters, section:el.value as Section,search:'',view:'all'}
      this.render('select[data-filter="section"]')
      return
    }
    if (el.dataset.filter==='job') {
      if (!Object.hasOwn(purposes,el.value)) return
      this.filters.job = el.value
      spec.level = purpose(el.value).level ?? this.chatLevel
    } else if (el.dataset.filter==='context') spec.context = Number(el.value)
    else return
    const focus = `select[data-filter="${el.dataset.filter}"]`
    if (spec.level===this.data.choices.level && spec.context===this.data.choices.context) this.render(focus)
    else void this.load('read',spec,focus)
  }

  private search(event: Event) {
    if (!this.data || !(event.target instanceof HTMLInputElement) || event.target.type!=='search') return
    this.filters.search = event.target.value
    if (this.day!==Math.floor(Date.now()/days)) {
      this.checkDay()
      if (this.filters.view==='hot' || this.filters.view==='new') return
    }
    this.root.querySelector('.catalog-results')!.innerHTML = entries(this.data,this.filters)
  }

  private click(e: MouseEvent) {
    const button = (e.target as Element).closest<HTMLButtonElement>('button[data-index]')
    if (!button || !(this.root.contains(button) || this.sheet.contains(button))) return
    const {index,id} = button.dataset
    if (index === 'retry' && this.pending) return void this.load('read',this.pending)
    const data = this.data
    if (!data) return
    const f = this.filters
    switch (index) {
      case 'find': case 'find-terms':
        this.publisher.find(data,index==='find-terms' ? f.search : '',f.view==='new' ? 'recent' : 'trending')
        return
      case 'listing': {
        const back = this.returnToFiles
        this.returnToFiles = undefined
        back?.()
        return
      }
      case 'sizes': {
        const row = data.rows.find(r=>r.setup.model.id===id)
        if (row) this.publisher.files(data,row.setup.model.repo,()=>{
          fileSheet(data,row,!!this.returnToFiles)
          this.sheet.querySelector<HTMLElement>('[data-index="sizes"]')?.focus()
        },row.setup.model.revision)
        return
      }
      case 'release': {
        const tool = data.directory.tools.find(t=>t.id===id)
        if (tool?.repo) this.publisher.release(data,tool.id,()=>{
          toolSheet(data,tool)
          this.sheet.querySelector<HTMLElement>('[data-index="release"]')?.focus()
        })
        return
      }
      case 'report': reportSheet(data,Number(id)); return
      case 'preview': previewSheet(data,this.history,this.sheet); return
      case 'study':
        this.readingStudy = true
        this.render('#study-title')
        window.scrollTo(0,0)
        return
      case 'benchmarks':
        this.readingStudy = false
        this.render('[data-index="study"]')
        this.root.querySelector('[data-index="study"]')?.scrollIntoView({block:'nearest'})
        return
      case 'section':
        this.readingStudy = false
        f.section = id as Section
        f.search = ''
        f.view = 'all'
        break
      case 'view': f.view = id as Browse; break
      case 'repair': {
        const c = data.coding
        const row = data.rows.find(r=>r.setup.model.id===id)
        const item = row && c?.advice.order.find(i=>{
          const pair = c.report.study.rows[i]
          return pair && matches(row,pair)
        })
        if (c && item!=null) attempts(c,item)
        return
      }
      case 'model': case 'from-publisher': case 'choose': {
        const row = data.rows.find(r=>r.setup.model.id===id)
        if (row && index!=='choose') {
          if (index==='from-publisher') this.returnToFiles = this.publisher.keepListing(button.dataset.row)
          if (this.root.contains(button)) this.returnToFiles = undefined
          fileSheet(data,row,!!this.returnToFiles)
        }
        if (row && index==='choose' && !data.machine.busy) {
          const {blocked} = row.setup
          const processor = graphicsBlocked(blocked)
          if (blocked && !processor && blocked!=='modelCopy' && blocked!=='runtimeCopy') return
          this.sheet.close()
          this.choose({...data.choices,level:reviewLevel(data,row),selected:row.setup.model.id,layers:processor ? 0 : null},fileKey(row.setup.model))
        }
        return
      }
      case 'tool': {
        const tool = data.directory.tools.find(x=>x.id===id)
        if (tool) toolSheet(data,tool)
        return
      }
      case 'source': {
        const url = button.dataset.url
        const hint = this.sheet.querySelector<HTMLElement>('.source-error')
        if (url && hint) void api.openSource(url).catch(e=>{ hint.textContent = `${e} ${url}` })
        return
      }
      case 'counts': case 'about': this.abandon(); indexSheet(data,this.message); return
      case 'update': void this.load('refresh', data.choices,'[data-index="about"]'); return
      case 'cancel': void this.cancel(); return
      case 'comparison':
        if (this.sheet.open) this.sheet.close()
        this.compare()
        return
      case 'all': f.view = 'all'; f.search = ''; break
      case 'clear': f.search = ''; this.render('input[type="search"]'); return
      default: return
    }
    this.render(`[data-index="${index==='section'?'section':'view'}"][data-id="${id??'all'}"]`)
  }
}
