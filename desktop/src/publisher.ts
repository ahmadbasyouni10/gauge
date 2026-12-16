import { api } from './bridge.js'
import { days, type Index } from './explore-data.js'
import { esc } from './format.js'
import { icon } from './icons.js'
import type { FileKey } from './matching.js'
import { sheet } from './panels.js'
import { preference, savePreference } from './preferences.js'
import { checkedOn, findForm, memoryRequest, queryFor, queryLabel, results, type Feed, type Lookup, type MemoryRequest, type Publication } from './publisher-view.js'

type Choose = (id:string, key:FileKey)=>void
interface Page {
  query: Lookup
  data: Index
  report?: Publication
  live?: boolean
  local?: Promise<Publication|null>
  localError?: string
  back?: ()=>void
  parent?: 'latest'|'review'
}
const feeds = {
  trending: {daily:'hubDaily', attempt:'hubAttempt'},
  recent: {daily:'hubRecentDaily', attempt:'hubRecentAttempt'},
} as const
const reading = 'Looking for a saved copy…'

function dueToday(attempt:string|null, checkedAt?:number) {
  const now = Date.now()
  // A corrected clock must not block an opted-in refresh for months.
  const valid = (at:number) => Number.isSafeInteger(at) && at<=now+600_000 ? at : 0
  return now-Math.max(valid(Number(attempt)),valid(checkedAt??0))>=days
}
interface Request {
  id?: string
  cancelled: boolean
}

export class Publisher {
  private page?: Page
  private request?: Request
  private revision = 0
  private input = ''
  private feed: Feed = 'trending'

  constructor(private dialog: HTMLDialogElement, signal: AbortSignal, private choose: Choose) {
    dialog.addEventListener('click',event => this.click(event),{signal})
    const reveal = (item: Element|null) => {
      if (!dialog.open || !item?.matches('.publisher-item[open],.memory-method[open]')) return
      const edge = dialog.querySelector('.sheet-head')!.getBoundingClientRect().bottom
      const tall = item.getBoundingClientRect().height > dialog.getBoundingClientRect().bottom - edge - 32
      item.scrollIntoView({block:tall?'start':'nearest'})
    }
    dialog.addEventListener('toggle',event=>{
      if (event.target instanceof HTMLDetailsElement) reveal(event.target)
    },{signal,capture:true})
    window.addEventListener('resize',()=>reveal(dialog.querySelector('.publisher-item[open]:focus-within,.memory-method[open]:focus-within')),{signal})
    dialog.addEventListener('close',()=>{ if (!dialog.open) this.leave() },{signal})
    signal.addEventListener('abort',()=>this.leave(),{once:true})
    dialog.addEventListener('submit',event=>{
      if (!(event.target instanceof HTMLFormElement) || !event.target.matches('.publisher-search form')) return
      event.preventDefault()
      const current = this.page
      if (!current || this.request) return
      const query = queryFor(this.input,this.feed)
      if (!query) return this.note('Use a public model name up to 80 characters or publisher/repository. Clear the text to browse.')
      if (query.kind==='files') return this.files(current.data,query.repo,this.returnTo(current))
      const next = current.query.kind===query.kind && (query.kind!=='search' ||
        current.query.kind==='search' && current.query.text===query.text) ? current : {data:current.data,query}
      this.page = next
      // A cleared search returns to the public feed. Recover its own
      // dated copy on failure, never the preceding query's search hits.
      if (query.kind===this.feed && !this.page.local && !this.page.report) {
        this.page.local = api.discover(query).catch(()=>null)
      }
      void this.fetch(next)
    },{signal})
    dialog.addEventListener('input',event=>{
      const input = event.target
      if (!(input instanceof HTMLInputElement) || !input.closest('.publisher-search')) return
      if (input.name==='daily') {
        const saved = savePreference(feeds[this.feed].daily,input.checked?'yes':'no')
        const status = this.dialog.querySelector<HTMLElement>('[data-preference]')!
        status.hidden = saved
        status.textContent = saved ? '' : input.checked ? 'Daily checks are on for this window only. Gauge couldn’t save this preference.'
          : 'Checks are off here. Gauge couldn’t save this change. Check the setting next time you open Gauge.'
        if (!saved) status.scrollIntoView({block:'nearest'})
        return
      }
      this.input = input.value
      this.dialog.querySelector('button[type="submit"]')!.textContent=queryLabel(this.input,this.feed)
      this.dialog.querySelector<HTMLButtonElement>('[data-publish="switch"]')!.hidden=!!this.input.trim()
    },{signal})
  }

  private leave() {
    ++this.revision
    this.page = undefined
    const req = this.request
    this.request = undefined
    if (req) void this.cancel(req)
  }

  find(data: Index, initial = '', feed:Feed='trending', refresh = false) {
    this.feed = feed
    this.input = queryFor(initial) ? initial.trim() : ''
    const page: Page = {query:{kind:feed},data}
    this.open(page)
    if (initial) {
      this.dialog.querySelector<HTMLInputElement>('input[type="search"]')?.focus()
      if (!this.input) this.note('Enter a short public name or publisher/repository. The text you typed stays in Gauge.')
      return
    }
    if (refresh) this.dialog.querySelector<HTMLButtonElement>('button[type="submit"]')?.focus()
    void this.read(page,refresh)
  }

  files(data: Index, repo: string, back: ()=>void, revision?:string, parent?:Page['parent']) {
    const query:Lookup = revision ? {kind:'revision',repo,revision} : {kind:'files',repo}
    const page: Page = {data,query,back,parent}
    this.open(page)
    void this.read(page,!revision)
  }

  release(data: Index, tool: string, back: ()=>void) {
    const repo = data.directory.tools.find(t=>t.id===tool)?.repo
    if (!repo) return
    const page: Page = {data,query:{kind:'release',tool,repo},back}
    this.open(page)
    void this.read(page,false)
  }

  keepListing(row?:string) {
    const page = this.page
    if (!page || !this.active(page) || this.request) return
    this.leave()
    return ()=>{
      this.open(page)
      const button = this.dialog.querySelector<HTMLElement>(row==null ? '[data-index="from-publisher"]' :
        `[data-index="from-publisher"][data-row="${Number(row)}"]`)
      const item = button?.closest('details')
      if (item) item.open = true
      button?.focus()
    }
  }

  private returnTo(page: Page, index?:number) {
    return ()=>{
      this.open(page)
      this.dialog.querySelector<HTMLElement>(index==null ? 'input[type="search"]'
        : `[data-publish="project"][data-row="${index}"]`)?.focus()
    }
  }

  private open(page: Page) {
    this.leave()
    this.page = page
    const {query} = page
    const label = page.parent==='latest' ? 'Back to publisher files' : page.parent==='review' ? 'Back to review' : 'Back'
    const back = page.back ? `<button class="link study-back" data-publish="back">${icon('next')} ${label}</button>` : ''
    let head: string
    if (query.kind==='release' || query.kind==='files' || query.kind==='revision') {
      const github = query.kind==='release'
      const repo = query.repo
      const review = query.kind==='revision'
      const title = `<p class="publisher-title">${esc(repo)}</p>`
      head = github ? `${title}
        <p class="before-check">Check GitHub for a published version of this tool. Up to 1 MiB. No installation.</p>
        <div class="publisher-check"><span class="publisher-date"></span>
          <button class="primary" data-publish="refresh">Check GitHub</button></div>` :
        `${title}<p class="publisher-scope">${review?'Reviewed version · '+esc(query.revision.slice(0,8)):'Publisher files'}</p>
        <div class="publisher-date"></div>
        <p class="publisher-limit">Hugging Face · Up to 1 MiB per check. No model download.</p>
        <div class="publisher-check">
          <button class="primary" data-publish="refresh">${review?'Check reviewed files':'Check latest files'}</button>
          ${review && !page.parent ? `<button class="link" data-publish="latest">Check latest files ${icon('next')}</button>` : ''}
        </div>`
    } else {
      head = findForm(this.input,preference(feeds[this.feed].daily)==='yes',this.feed)
    }
    const title = query.kind==='release'?'GitHub release':query.kind==='revision'
      ? this.fileTitle(page.data,query.repo,query.revision) : 'Hugging Face'
    sheet(title,`<section class="publisher">
      ${back}<div class="publisher-head">${head}</div>
      <div class="publisher-status"><p role="status" tabindex="-1"></p><button class="link" data-publish="cancel" hidden>Cancel</button></div>
      <div class="sr" role="status" data-outcome></div>
      <div class="publisher-results"></div>
    </section>`)
    if (page.report) this.show(page,page.report)
    else if (page.local) void this.restore(page)
  }

  // Back can arrive on either side of the original disk read. Resume only
  // that read. A later manual check owns its result, even on the same page.
  private async restore(page:Page) {
    const revision = this.revision
    const saved = await page.local
    if (!this.active(page) || revision!==this.revision || page.report) return
    if (saved) this.show(page,saved)
    else if (page.localError && !this.request && !this.dialog.querySelector('.publisher-status p')?.textContent) this.note(page.localError)
  }

  private active(page:Page) {
    return page===this.page && this.dialog.open && !!this.dialog.querySelector('.publisher')
  }

  private fileTitle(data:Index,repo:string,revision:string) {
    const known = data.rows.find(({setup:{model:m}})=>m.repo===repo && m.revision===revision)?.setup.model.title
    return known && known.length<=22 ? known : 'Hugging Face'
  }

  private note(text: string) {
    const message = this.dialog.querySelector<HTMLElement>('.publisher-status p')
    if (!message) return
    message.textContent = text
    if (text) message.parentElement?.scrollIntoView({block:'nearest'})
  }

  private show(page: Page, report?: Publication, live = false) {
    page.report = report
    page.live = live
    if (report?.data.kind==='files') {
      const {repo,revision}=report.data.value
      this.dialog.querySelector<HTMLElement>('.publisher-title')!.textContent=repo
      this.dialog.querySelector<HTMLElement>('#heading')!.textContent=this.fileTitle(page.data,repo,revision)
      if (page.query.kind==='files') {
        const scope = live ? 'Latest publisher files' : 'Saved publisher listing'
        this.dialog.querySelector<HTMLElement>('.publisher-scope')!.textContent=scope+' · '+revision.slice(0,8)
      }
    }
    const button = this.dialog.querySelector<HTMLButtonElement>('[data-publish="refresh"]')
    if (report && button) {
      if (page.query.kind==='release') {
        this.dialog.querySelector<HTMLElement>('.before-check')!.hidden = true
        button.textContent = 'Refresh · up to 1 MiB'
      }
      button.className = 'link'
      this.dialog.querySelector<HTMLElement>('.publisher-date')!.textContent=checkedOn(report,live)
    }
    const out = this.dialog.querySelector<HTMLElement>('.publisher-results')!
    const pending = out.querySelector('.publisher-status')
    if (pending) out.before(pending)
    out.innerHTML = report ? results(report,page.data,page.query,live,page.parent==='review') : ''
  }

  private async read(page: Page, online:boolean) {
    const revision = this.revision
    const current = () => this.active(page) && this.revision===revision
    page.local = api.discover(page.query).catch(e=>{
      page.localError = String(e)
      return null
    })
    if (online) return this.fetch(page)
    const slow = setTimeout(()=>{ if (current() && !this.input) this.note(reading) },200)
    const saved = await page.local
    clearTimeout(slow)
    if (!current()) return
    if (page.localError) this.note(page.localError)
    else if (this.dialog.querySelector('.publisher-status p')?.textContent===reading) this.note('')
    if (saved) this.show(page,saved)
    const {daily,attempt} = feeds[this.feed]
    const due = page.query.kind===this.feed && !this.input && preference(daily)==='yes' &&
      dueToday(preference(attempt),saved?.checkedAt)
    if (due && savePreference(attempt, String(Date.now()))) await this.fetch(page)
  }

  private busy(on:boolean, memory = false) {
    const panel = this.dialog.querySelector<HTMLElement>('.publisher')!
    for (const el of panel.querySelectorAll<HTMLButtonElement|HTMLInputElement>('.publisher-head button,.publisher-head input,[data-publish="estimate"]')) {
      el.disabled = on
    }
    const list = panel.querySelector<HTMLElement>('.publisher-results')!
    const estimate = list.querySelector<HTMLButtonElement>('[data-publish="estimate"]')
    if (memory && estimate) {
      // Keep Cancel in the space occupied by the estimate action. A moved
      // target is especially easy to miss on a short screen.
      const progress = panel.querySelector<HTMLElement>('.publisher-status')!
      if (on) estimate.before(progress)
      else if (list.contains(progress)) list.before(progress)
      estimate.hidden = on
      for (const el of list.querySelectorAll<HTMLElement>('summary,button:not([data-publish="cancel"])')) el.inert = on
    } else list.inert = on
    const cancel = panel.querySelector<HTMLButtonElement>('[data-publish="cancel"]')!
    cancel.hidden = !on
    cancel.disabled = false
  }

  private async fetch(page:Page, memory?: MemoryRequest) {
    ++this.revision
    const req: Request = {cancelled:false}
    this.request = req
    const active = ()=>this.active(page) && this.request===req
    const focused = this.dialog.querySelector<HTMLElement>('.publisher-head :focus')
    const restore = focused ?? this.dialog.querySelector<HTMLElement>('.publisher-head button')
    this.dialog.querySelector<HTMLElement>('[data-outcome]')!.textContent = ''
    if (!memory) this.show(page,page.report)
    this.busy(true,!!memory)
    this.note(memory ? 'Checking model settings…' : page.query.kind==='release' ? 'Checking GitHub…' : 'Checking Hugging Face…')
    if (!page.report && page.local) void this.restore(page)
    if (focused || memory) this.dialog.querySelector<HTMLElement>('[data-publish="cancel"]')?.focus({preventScroll:true})
    try {
      const id = await api.reserveRefresh()
      if (!active() || req.cancelled) {
        await api.cancelRefresh(id)
        if (active()) this.note('Cancelled before the request started.')
        return
      }
      req.id=id
      if (page.query.kind===this.feed) savePreference(feeds[this.feed].attempt,String(Date.now()))
      const report = await api.discover(page.query,id,memory)
      if (!active()) return
      if (!report) throw new Error('No publisher response.')
      if (memory) {
        const result = memoryRequest(page.query,report)
        if (!report.memory || result?.checkedAt!==memory.checkedAt || result.revision!==memory.revision || result.source!==memory.source) {
          throw 'The file listing changed. Check the latest files again.'
        }
      }
      this.show(page,report,!memory || page.live)
      const d = report.data
      const detail = memory ? 'Processor memory estimated.' :
        d.kind==='files' ? `${d.value.files.length} file ${d.value.files.length===1?'set':'sets'}.` : d.kind==='projects' ?
        `${d.value.length} ${d.value.length===1?'repository':'repositories'}.` : 'Release checked.'
      this.note(req.cancelled ? 'The response arrived before cancellation.' : '')
      this.dialog.querySelector<HTMLElement>('[data-outcome]')!.textContent = detail
    } catch (e) {
      if (active()) this.note(String(e)+(memory ? page.report?.memory ? ' Keeping the previous estimate.' : '' :
        page.report && page.report.data.kind!=='release'?' Showing the last successful check.':''))
    } finally {
      if (active()) {
        const focus = document.activeElement===document.body || document.activeElement?.matches('[data-publish="cancel"]')
        this.request = undefined
        this.busy(false,!!memory)
        if (focus) {
          const note = this.dialog.querySelector<HTMLElement>('.publisher-status p')!
          const edge = this.dialog.querySelector('.sheet-head')!.getBoundingClientRect().bottom
          if (memory) {
            const target = note.textContent ? note : this.dialog.querySelector<HTMLElement>('.memory-heading')
            target?.focus()
          } else if (note.textContent && restore && restore.getBoundingClientRect().top < edge) {
            note.focus({preventScroll:true})
          } else restore?.focus()
        }
      }
    }
  }

  private async cancel(req:Request) {
    if (req.cancelled) return
    req.cancelled = true
    if (this.request===req) {
      this.dialog.querySelector<HTMLButtonElement>('[data-publish="cancel"]')!.disabled = true
      this.note('Stopping the check…')
    }
    if (req.id) try { await api.cancelRefresh(req.id) }
    catch { if (this.request===req) this.note('Couldn’t confirm the stop. Waiting for a response.') }
  }

  private click(event:MouseEvent) {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-publish]')
    const page = this.page
    if (!button || !page || !this.active(page)) return
    const {publish,row} = button.dataset
    if (publish==='back' && page.back) {
      this.leave()
      page.back()
      return
    }
    if (this.request) {
      if (publish==='cancel') void this.cancel(this.request)
      return
    }
    if (publish==='refresh') return void this.fetch(page)
    if (publish==='estimate') {
      const request = memoryRequest(page.query,page.report)
      if (request) void this.fetch(page,request)
      return
    }
    if (publish==='switch' && !this.input.trim()) {
      return this.find(page.data,'',this.feed==='trending'?'recent':'trending',true)
    }
    if (publish==='latest' && page.query.kind==='revision' && !page.parent) {
      return this.files(page.data,page.query.repo,()=>{
        this.open(page)
        this.dialog.querySelector<HTMLElement>('[data-publish="latest"]')?.focus()
      },undefined,'review')
    }
    const d = page.report?.data
    const index = Number(row)
    if (publish==='project' && d?.kind==='projects') {
      const hit = d.value[index]
      if (hit) this.files(page.data,hit.repo,this.returnTo(page,index))
    }
    if (publish==='pinned' && d?.kind==='files') {
      const model=page.data.rows.find(r=>r.setup.model.id===button.dataset.id)?.setup.model
      if (model?.repo===d.value.repo) this.files(page.data,model.repo,()=>{
        this.open(page)
        this.dialog.querySelector<HTMLElement>('[data-publish="pinned"]')?.focus()
      },model.revision,'latest')
    }
    if (publish==='choose' && d?.kind==='files') {
      const choice = page.report?.choices?.[index]
      const item = d.value.files[index]
      if (!choice || choice.kind==='listed' || !item) return
      this.leave()
      this.dialog.close()
      this.choose(choice.id,{quant:item.quant,identity:item.files.map(p=>p.sha256).join('.')})
    }
  }
}
