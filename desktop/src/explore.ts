import { api } from './bridge.js'
import { attempts } from './coding.js'
import { advanceDay, catalogList, catalogView, entries, folderPrompt, indexDate } from './explore-view.js'
import { checkIndexTask, days, eligible, matches, purpose, purposes, reviewLevel, skipped, trialFor, type Browse, type Filters, type Index, type Section } from './explore-data.js'
import { fileSheet, toolSheet } from './explore-detail.js'
import { IndexCheck } from './index-check.js'
import { esc, graphicsBlocked } from './format.js'
import { isChat } from './prediction.js'
import { fileKey, matchesFile, type FileKey } from './matching.js'
import { sheet } from './panels.js'
import { Publisher } from './publisher.js'
import { inView } from './visibility.js'
import { previewSheet, reportSheet } from './rigs.js'
import type { ChatLevel, Choices, Run } from './types.js'

type Pick = (choices: Choices, expected: FileKey) => void
const diskAction = '[data-index="folder"],.catalog-results [data-index="model"]'

export class Explorer {
  private data?: Index
  private filters: Filters = { section:'models', view:'all', search:'', job:'chat' }
  private readonly chatLevel: ChatLevel
  private pending?: Choices
  private afterSheet?: Choices
  private lifetime = new AbortController()
  private day = 0
  private midnight?: number
  private searchTimer?: number
  private serial = 0
  private readonly index: IndexCheck
  private readingStudy = false
  private readonly allFiles: boolean
  private disk?: 'ready'|'checking'
  private publisher: Publisher
  private sourceAttempt = 0
  private restoreFocus?: string
  private back?: {origin:'files'|'index', open:()=>void}

  constructor(private root: HTMLElement, private sheet: HTMLDialogElement, defaults: Choices,
    private history: Run[], private choose: Pick, private compare: () => void,
    initial: {section?: Section, chat?: ChatLevel, allFiles?: boolean, review?:string, disk?: boolean, newListings?: boolean, study?: boolean} = {}) {
    this.chatLevel = isChat(defaults.level) ? defaults.level : initial.chat ?? 'quick'
    this.filters.section = initial.section ?? 'models'
    this.allFiles = !!initial.allFiles
    this.readingStudy = !!initial.study
    if (initial.newListings) this.filters.view = 'new'
    if (initial.disk) this.disk = 'ready'
    const signal = this.lifetime.signal
    this.index = new IndexCheck(root,sheet,signal,(data,focus)=>{
      this.data = data
      if (sheet.open) this.restoreFocus = focus
      this.render(focus)
    })
    this.publisher = new Publisher(sheet,signal,(selected,expected)=>{
      const data = this.data
      if (!data) return
      const row = data.rows.find(row=>row.setup.model.id===selected)
      const level = row ? reviewLevel(data,row) : data.choices.level
      this.choose({...data.choices,selected,level,layers:null},expected)
    },automatic=>this.index.beforePublisher(automatic),()=>this.index.accept(this.restoreFocus ?? '[data-index="find"]') ?? this.data)
    document.addEventListener('click',e => this.click(e),{signal})
    document.addEventListener('visibilitychange',this.checkDay,{signal})
    window.addEventListener('pageshow',this.checkDay,{signal})
    window.addEventListener('focus',this.checkDay,{signal})
    root.addEventListener('input', e => this.search(e),{signal})
    root.addEventListener('change',e => this.change(e),{signal})
    sheet.addEventListener('close', () => {
      if (!sheet.open) {
        const restore = this.restoreFocus
        this.restoreFocus = undefined
        this.back = undefined
        if (this.afterSheet) {
          const focus = sheet.querySelector('.refresh-note') ? '[data-index="about"]' : this.diskFocus()
          void this.load(this.afterSheet,focus)
          return
        }
        this.index.dismiss()
        if (restore && (document.activeElement===document.body || sheet.contains(document.activeElement))) {
          this.target(restore)?.focus()
        }
        // A resized window can move the native dialog opener out of view.
        this.root.querySelector('[data-index]:focus')?.scrollIntoView({block:'nearest'})
        this.checkDay()
      }
    },{signal})
    void this.load(defaults,undefined,initial.review)
  }

  get coding() {
    return this.data?.coding
  }

  historyChanged(history: Run[], source: HTMLButtonElement) {
    this.history = history
    const choices = this.pending ?? this.data?.choices
    if (!choices) return
    // Import can finish after the user opens a different sheet. That sheet
    // still owns its update controls and the exact rows its actions refer to.
    if (this.sheet.open && !this.sheet.contains(source)) this.afterSheet = choices
    else void this.load(choices)
  }

  dispose() {
    ++this.serial
    clearTimeout(this.midnight)
    clearTimeout(this.searchTimer)
    this.lifetime.abort()
    this.index.release()
  }

  private async load(choices: Choices, focus?: string, review?: string) {
    this.afterSheet = undefined
    this.index.reset()
    const ticket = ++this.serial
    const first = !this.data
    this.pending = choices
    const top = focus ? window.scrollY : undefined
    const search = focus==='input[type="search"]' ? this.root.querySelector<HTMLInputElement>(focus) : null
    this.root.innerHTML = '<p class="waiting" role="status">Checking which files fit…</p>'
    try {
      const data = await api.browse(choices)
      if (ticket!==this.serial) return
      checkIndexTask(data,choices)
      this.data = data
      this.pending = undefined
      if (!isChat(choices.level)) this.filters.job = choices.level
      else if (!data.coding || this.filters.job !== 'code') this.filters.job = 'chat'
      if (first && !this.allFiles && this.filters.section === 'models' && this.filters.view!=='new') {
        // A skipped task in an earlier chat explains why the personal list
        // is empty. A new user without that history needs files to try.
        const relevant = data.rows.some(r=>eligible(data,r,this.filters.job,false) ||
          (!isChat(choices.level) && (skipped(r,choices.level) || trialFor(r,choices.level)?.verdict)))
        if (relevant) this.filters.view = 'personal'
      }
      this.render(focus ?? (first && this.disk ? diskAction : undefined),top)
      // A folder check can finish in the middle of editing a search.
      if (search) this.root.querySelector<HTMLInputElement>('input[type="search"]:focus')
        ?.setSelectionRange(search.selectionStart,search.selectionEnd,search.selectionDirection ?? undefined)
      if (first && !review && !this.disk) this.index.daily(data)
      const listings = first && this.filters.view==='new'
      if ((review || listings) && !this.sheet.open && document.activeElement === this.root) {
        // The empty New list has its own Find button. Escape must return
        // there, even if a later review has changed the underlying list.
        this.target('[data-index="find"]')?.focus()
        this.publisher.find(data,review,listings ? 'recent' : 'trending')
      }
    } catch (error) {
      if (ticket!==this.serial) return
      const detail = error instanceof Error ? error.message : String(error)
      const reason = /^(?:The )?(?:local )?index (?:is )?unavailable\.?$/i.test(detail)
        ? 'Gauge needs the saved list to check which files fit on this computer.' : detail
      this.root.innerHTML = `<section class="focus"><h1 class="stage">Can’t open the model index</h1>
        <p class="reason" id="index-error">${esc(reason)}</p>
        <button class="secondary" data-index="retry" aria-describedby="index-error">Reopen the index</button></section>`
      if (!this.sheet.open && !document.activeElement?.closest('header,.skip')) {
        const retry = this.root.querySelector<HTMLElement>('[data-index="retry"]')!
        retry.focus()
        const rect = retry.getBoundingClientRect()
        if (rect.top<4 || rect.bottom>innerHeight-4) retry.scrollIntoView({block:'center'})
      }
    }
  }

  private diskFocus() {
    if (!this.disk) return
    const el = this.root.querySelector<HTMLElement>(':focus')
    if (!el) return
    const {index,id,filter} = el.dataset
    if (index==='folder') return this.filters.search ? 'input[type="search"]' : diskAction
    if (index) return `[data-index="${index}"]`+(id ? `[data-id="${CSS.escape(id)}"]` : '')
    if (filter) return `[data-filter="${filter}"]`
    if (el.matches('input[type="search"]')) return 'input[type="search"]'
  }

  private async chooseFolder(button: HTMLButtonElement) {
    if (this.disk!=='ready' || this.sheet.open) return
    const status = this.root.querySelector<HTMLElement>('#disk-result')!
    const previous = status.textContent
    this.disk = 'checking'
    button.setAttribute('aria-disabled','true')
    status.textContent = folderPrompt
    const result = await api.folder('models').catch(()=>undefined)
    if (this.lifetime.signal.aborted) return
    this.disk = 'ready'
    if (!result?.added) {
      const picker = this.root.querySelector('[data-index="folder"]')
      if (picker) {
        const follow = document.activeElement===picker && inView(picker)
        picker.removeAttribute('aria-disabled')
        this.root.querySelector<HTMLElement>('#disk-result')!.textContent =
          result===null ? previous : result ? 'No complete GGUF match in that folder.' : 'Gauge couldn’t check for GGUF files. Choose a local folder.'
        if (follow) picker.scrollIntoView({block:'nearest'})
      }
      return
    }
    // A sheet still refers to the old rows. Keep them intact until it closes,
    // then read the local index with the reader's latest task and context.
    const choices = this.pending ?? this.data!.choices
    if (this.sheet.open) this.afterSheet = choices
    else void this.load(choices,this.diskFocus())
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

  private target(selector:string) {
    // Empty results supply their own Find button. The header copy is hidden,
    // and a new review may have removed the exact trigger altogether.
    return [...this.root.querySelectorAll<HTMLElement>(selector)].find(el=>el.getClientRects().length) ??
      this.root.querySelector<HTMLElement>('input[type="search"]')
  }

  private selectIndex(data: Index) {
    this.data = data
    if (this.filters.job==='code' && (!data.coding || !['personal','top'].includes(this.filters.view))) this.filters.job = 'chat'
    this.scheduleMidnight()
  }

  private render(focus?: string, top?: number) {
    const data = this.index.take() ?? this.data
    if (!data) return
    this.selectIndex(data)
    this.root.innerHTML = catalogView(data,this.filters,this.history,this.readingStudy,this.disk)
    this.index.paint()
    if (this.sheet.open || document.activeElement?.closest('header,.skip')) return
    if (!focus) return this.root.focus({preventScroll:true})
    // The short loading message can collapse a scrolled list. Keep a visible
    // control in place and bring it back into view if the layout changed.
    if (top !== undefined) window.scrollTo(0,top)
    const target = this.target(focus)
    if (focus===diskAction && target?.dataset.index==='model') target.setAttribute('aria-describedby','disk-result')
    target?.focus({preventScroll:true})
    target?.scrollIntoView({block:'nearest'})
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
    else void this.load(spec,focus)
  }

  private search(event: Event) {
    if (!this.data || !(event.target instanceof HTMLInputElement) || event.target.type!=='search') return
    this.filters.search = event.target.value
    // Announce just the final count, never each row or the typed query.
    clearTimeout(this.searchTimer)
    const field = event.target
    const status = this.root.querySelector<HTMLElement>('[data-search-status]')!
    this.searchTimer = window.setTimeout(()=>{
      if (document.activeElement !== field) return status.replaceChildren()
      const count = this.root.querySelectorAll('.catalog-results .catalog-row').length
      const empty = this.root.querySelector('.catalog-empty h2')
      const text = count ? `${count} ${count===1?'match':'matches'} in this list.` :
        empty ? empty.textContent+'.' : ''
      if (status.textContent !== text) status.textContent = text
    },250)
    const next = this.index.take()
    if (next) {
      // Keep the native search field, its selection and any IME composition.
      this.selectIndex(next)
      this.root.querySelector<HTMLElement>('[data-index-date]')!.textContent = indexDate(next,this.filters)
      this.root.querySelector('.catalog-list')!.innerHTML = catalogList(next,this.filters,this.disk)
      return
    }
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
    if (index === 'retry' && this.pending) return void this.load(this.pending)
    const data = this.data
    if (!data) return
    const f = this.filters
    switch (index) {
      case 'folder': void this.chooseFolder(button); return
      case 'find': case 'find-terms': {
        const current = this.index.accept(`[data-index="${index}"]`) ?? data
        this.publisher.find(current,index==='find-terms' ? f.search : '',f.view==='new' ? 'recent' : 'trending')
        return
      }
      case 'listing': {
        const back = this.back
        this.back = undefined
        back?.open()
        return
      }
      case 'addition': {
        const current = this.index.accept() ?? data
        const tool = button.dataset.entry==='tool' && current.directory.tools.find(t=>t.id===id)
        const row = button.dataset.entry==='file' && current.rows.find(r=>!r.publisherCheckedAt && r.setup.model.id===id)
        if (!id || (!row && !tool)) return
        const entry = tool?'tool':'file'
        this.back = {origin:'index',open:()=>{
          this.index.open(current)
          const trigger = this.sheet.querySelector<HTMLElement>(`[data-index="addition"][data-entry="${entry}"][data-id="${CSS.escape(id)}"]`)
          const group = trigger?.closest('details')
          if (group) group.open = true
          trigger?.focus()
        }}
        if (tool) toolSheet(current,tool,true)
        else if (row) fileSheet(current,row,'index')
        return
      }
      case 'sizes': {
        const row = data.rows.find(r=>r.setup.model.id===id)
        if (row) this.publisher.files(data,row.setup.model.repo,()=>{
          const latest = this.data ?? data
          const model = row.setup.model
          const copy = latest.rows.find(({setup})=>setup.model.id===model.id && setup.model.repo===model.repo &&
            matchesFile(fileKey(model),setup.model))
          if (!copy) return sheet(model.title,`<p>The updated index no longer includes this file.</p>
            <div class="actions"><button class="secondary" data-action="close">Back to Explore</button></div>`,model.quant)
          fileSheet(latest,copy,this.back?.origin)
          this.sheet.querySelector<HTMLElement>('[data-index="sizes"]')?.focus()
        },row.setup.model.revision)
        return
      }
      case 'release': {
        const tool = data.directory.tools.find(t=>t.id===id)
        if (tool?.repo) this.publisher.release(data,tool.id,()=>{
          toolSheet(data,tool,this.back?.origin==='index')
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
          // Switching versions inside the sheet keeps both its Back link and its opener.
          if (index==='from-publisher') {
            const open = this.publisher.keepListing(button.dataset.row)
            this.back = open ? {origin:'files',open} : undefined
          } else if (this.root.contains(button)) {
            this.back = undefined
            this.restoreFocus = `.catalog-results [data-index="model"][data-id="${CSS.escape(row.setup.model.id)}"]`
          }
          fileSheet(data,row,this.back?.origin)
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
        const links = button.closest('.source-links')
        const hint = links?.querySelector('.source-error') ?? links?.nextElementSibling
        if (url && hint?.matches('.source-error')) {
          const attempt = ++this.sourceAttempt
          hint.textContent = ''
          void api.openSource(url).catch(e=>{
            if (attempt!==this.sourceAttempt || !this.sheet.open || !button.isConnected) return
            const reveal = document.activeElement===button && inView(button)
            if (reveal) button.after(hint)
            else links?.after(hint)
            hint.textContent = `${e} ${url}`
            if (reveal && hint.getBoundingClientRect().bottom>innerHeight) hint.scrollIntoView({block:'nearest'})
          })
        }
        return
      }
      case 'counts': case 'about': this.index.open(data); return
      case 'recent': {
        const current = this.index.accept() ?? data
        this.publisher.find(current,'','recent',false,()=>{
          this.index.open(current)
          this.sheet.querySelector<HTMLButtonElement>('[data-index="recent"]')?.focus()
        })
        return
      }
      case 'update': this.index.start(data); return
      case 'cancel': void this.index.cancel(); return
      case 'comparison':
        if (this.sheet.open) this.sheet.close()
        this.compare()
        return
      case 'all': f.view = 'all'; break
      case 'clear': f.search = ''; this.render('input[type="search"]'); return
      default: return
    }
    this.render(`[data-index="${index==='section'?'section':'view'}"][data-id="${id??'all'}"]`)
  }
}
