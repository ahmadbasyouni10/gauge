import { api } from './bridge.js'
import type { Index } from './explore-data.js'
import { esc } from './format.js'
import { icon } from './icons.js'
import type { FileKey } from './matching.js'
import { sheet } from './panels.js'
import { beginDaily, changeDaily, dailyReminder, enabled, markAttempt } from './daily.js'
import { checkedOn, findForm, memoryRequest, queryFor, queryLabel, results, reviewLabel, type Feed, type Lookup, type MemoryRequest, type Publication } from './publisher-view.js'

type Choose = (id:string, key:FileKey)=>void
interface Page {
  query: Lookup
  data: Index
  report?: Publication
  listIndex?: Index
  updates?: Publication
  live?: boolean
  local?: Promise<Publication|null>
  localError?: string
  back?: ()=>void
  parent?: 'latest'|'review'|'index'
}
const reading = 'Looking for a saved copy…'
interface Request {
  id?: string
  cancelled: boolean
}

function sameList(a: Lookup, b: Lookup) {
  if (b.kind==='search') return a.kind==='search' && a.text===b.text
  return (b.kind==='recent' || b.kind==='trending') && a.kind===b.kind
}

export class Publisher {
  private page?: Page
  private request?: Request
  private revision = 0
  private input = ''
  private feed: Feed = 'trending'

  constructor(private dialog: HTMLDialogElement, signal: AbortSignal, private choose: Choose,
    private waitForIndex: (automatic:boolean)=>Promise<void>|undefined, private currentIndex: ()=>Index|undefined) {
    dialog.addEventListener('click',event => this.click(event),{signal})
    const reveal = (item: Element|null) => {
      if (!dialog.open || !item?.matches('.publisher-item[open],.memory-method[open]')) return
      // The queued toggle can arrive after Back restored a button or focus moved on.
      const focus = document.activeElement
      if (focus && dialog.contains(focus) && !item.contains(focus)) return
      const edge = dialog.querySelector('.sheet-head')!.getBoundingClientRect().bottom
      const tall = item.getBoundingClientRect().height > dialog.getBoundingClientRect().bottom - edge - 32
      if (tall && focus && item.contains(focus) && focus!==item.querySelector('summary')) {
        return focus.scrollIntoView({block:'nearest'})
      }
      item.scrollIntoView({block:tall || item.matches('.memory-method')?'start':'nearest'})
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
      const next:Page = sameList(current.query,query) ? current :
        {data:current.data,query,back:current.back,parent:current.parent}
      if (next.updates) {
        const report = next.updates
        next.updates = undefined
        this.show(next,report,true)
        this.note('Showing the latest Hugging Face list.')
        this.dialog.querySelector<HTMLElement>('[data-outcome]')!.textContent = ''
        this.revealList()
        return
      }
      this.page = next
      void this.fetch(next,{submitted:true})
    },{signal})
    dialog.addEventListener('input',event=>{
      const input = event.target
      if (!(input instanceof HTMLInputElement) || !input.closest('.publisher-search')) return
      if (input.name==='daily') {
        changeDaily(this.feed,input,this.dialog)
        return
      }
      this.input = input.value
      if (this.page) this.findAction(this.page)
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

  find(data: Index, initial = '', feed:Feed='trending', refresh = false, back?:()=>void) {
    this.feed = feed
    this.input = queryFor(initial) ? initial.trim() : ''
    const page: Page = {query:{kind:feed},data,back,parent:back ? 'index' : undefined}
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
      page.data = this.currentIndex() ?? page.data
      this.open(page)
      this.dialog.querySelector<HTMLElement>(index==null ? 'input[type="search"]'
        : `[data-publish="project"][data-row="${index}"]`)?.focus()
    }
  }

  private open(page: Page) {
    this.leave()
    this.page = page
    const {query} = page
    const label = page.parent==='latest' ? 'Back to publisher files' : page.parent==='review' ? 'Back to review' :
      page.parent==='index' ? 'Back to index' : 'Back'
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
      head = findForm(this.input,this.feed)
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

  private note(text: string, reveal = false) {
    const message = this.dialog.querySelector<HTMLElement>('.publisher-status p')
    if (!message) return
    message.textContent = text
    if (text && (reveal || !this.request || !this.dialog.querySelector('.publisher-list'))) message.parentElement?.scrollIntoView({block:'nearest'})
  }

  private findAction(page: Page) {
    const query = queryFor(this.input,this.feed)
    const message = this.dialog.querySelector<HTMLElement>('.publisher-status p')!
    const hint = message.querySelector<HTMLElement>('[data-daily-reminder]')
    if (hint) {
      if (query?.kind!==this.feed) hint.hidden = true
      else if (hint.hidden) {
        hint.remove()
        dailyReminder(this.feed,page.report?.checkedAt,message)
      }
    }
    const listed = !!query && sameList(page.query,query) && !!page.report
    const submit = this.dialog.querySelector('button[type="submit"]')!
    submit.textContent = listed && page.updates ? 'Show updated list' : queryLabel(this.input,this.feed,listed)
    submit.className = listed && !page.updates && query.kind===this.feed ? 'secondary' : 'primary'
    if (!page.updates || !page.report) return
    const description = listed ? 'Showing the previous Hugging Face list.' : page.query.kind==='search'
      ? 'Return to the previous search to see its update.' : 'Clear the search to return to this update.'
    if (message.firstChild?.textContent===description) return
    message.textContent = description
    if (listed) {
      const stamp = document.createElement('time')
      stamp.textContent = checkedOn(page.updates,true)
      message.append(stamp)
    }
    this.dialog.querySelector<HTMLElement>('[data-list-date]')!.textContent = checkedOn(page.report,false,true)
  }

  private revealList(onlyIfClipped = false) {
    const heading = this.dialog.querySelector<HTMLElement>('.publisher-results h3')
    if (!heading) return
    const summary = heading.nextElementSibling ?? heading
    if (onlyIfClipped && summary.getBoundingClientRect().bottom <= this.dialog.getBoundingClientRect().bottom) return
    heading.tabIndex = -1
    heading.focus({preventScroll:true})
    const first = this.dialog.querySelector('[data-list-date]') ?? heading
    first.scrollIntoView({block:'start'})
  }

  // The visible buttons and the response they address must change together.
  // A check time alone can advance without rebuilding any of the buttons.
  private compareList(page: Page, report: Publication) {
    const old = page.report?.data
    const next = report.data
    if (old?.kind!=='projects' || !old.value.length || next.kind!=='projects') return false
    const previous = page.listIndex
    const same = old.value.length===next.value.length && old.value.every((item,i)=>{
      const row = next.value[i]!
      return item.repo===row.repo && item.revision===row.revision &&
        item.updated===row.updated && item.created===row.created &&
        (!previous || previous===page.data || reviewLabel(item,previous)===reviewLabel(row,page.data))
    })
    page.updates = same ? undefined : report
    if (same) {
      page.report = report
      page.live = true
      this.dialog.querySelector<HTMLElement>('[data-list-date]')!.textContent = checkedOn(report,true)
    }
    this.findAction(page)
    if (same) this.note('No changes to this Hugging Face list.')
    return true
  }

  private show(page: Page, report?: Publication, live = false) {
    page.report = report
    page.live = live
    if (report?.data.kind==='files') {
      // Even a saved publisher response is classified against today's
      // reviewed files. Keep the original repository and revision pinned.
      page.data = this.currentIndex() ?? page.data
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
    // Keep the original publisher visible beside offers to review another copy.
    if (report?.data.kind==='files' && out.querySelector('.publisher-item [data-index="from-publisher"]')) {
      const owner = document.createElement('small')
      owner.className = 'publisher-owner'
      owner.textContent = report.data.value.repo.split('/')[0]!
      this.dialog.querySelector('#heading')!.append(owner)
    }
    if (report?.data.kind==='projects') {
      page.listIndex = page.data
      this.findAction(page)
    }
  }

  private saved(page: Page) {
    page.local = api.discover(page.query).catch(e=>{
      page.localError = String(e)
      return null
    })
    return page.local
  }

  private async read(page: Page, online:boolean) {
    if (online) return this.fetch(page)
    const revision = this.revision
    const optedIn = page.query.kind===this.feed && enabled(this.feed)
    const current = () => this.active(page) && this.revision===revision
    const slow = setTimeout(()=>{ if (current() && !this.input) this.note(reading) },200)
    const saved = await this.saved(page)
    clearTimeout(slow)
    if (!current()) return
    if (page.localError) this.note(page.localError)
    else if (this.dialog.querySelector('.publisher-status p')?.textContent===reading) this.note('')
    if (optedIn && !this.input) dailyReminder(this.feed,saved?.checkedAt,this.dialog.querySelector<HTMLElement>('.publisher-status p')!)
    if (saved) this.show(page,saved)
    // A queued check must not lock the search box or spend today's attempt
    // if the person starts a search or leaves before its turn.
    const pending = optedIn && this.waitForIndex(true)
    if (pending) {
      // Give the saved rows their final position before the next check can
      // add Cancel or a result. The other check may finish after a click.
      const status = this.dialog.querySelector<HTMLElement>('.publisher-status p:empty')
      if (status && saved?.data.kind==='projects' && saved.data.value.length) status.textContent = 'Showing the saved Hugging Face list.'
      await pending
    }
    if (optedIn && !this.input && current() && beginDaily(this.feed,saved?.checkedAt,this.dialog)) {
      await this.fetch(page)
    }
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
    } else list.inert = on && !panel.querySelector('.publisher-search')
    const cancel = panel.querySelector<HTMLButtonElement>('[data-publish="cancel"]')!
    cancel.hidden = !on
    cancel.disabled = false
  }

  private async fetch(page:Page, {memory,submitted}: {memory?:MemoryRequest, submitted?:boolean} = {}) {
    ++this.revision
    const req: Request = {cancelled:false}
    this.request = req
    const active = ()=>this.active(page) && this.request===req
    const focused = this.dialog.querySelector<HTMLElement>('.publisher-head :focus')
    const restore = focused ?? this.dialog.querySelector<HTMLElement>('.publisher-head button')
    this.dialog.querySelector<HTMLElement>('[data-outcome]')!.textContent = ''
    if (!memory && page.report?.data.kind!=='projects') this.show(page,page.report)
    this.busy(true,!!memory)
    this.note(memory ? 'Checking model settings…' : page.query.kind==='release' ? 'Checking GitHub…' : 'Checking Hugging Face…',!!focused)
    if (focused || memory) this.dialog.querySelector<HTMLElement>('[data-publish="cancel"]')?.focus({preventScroll:true})
    let failed = false
    try {
      // A stop can reach GitHub's reader after it has saved a new review.
      // Keep its reply and wait before asking even for a saved file listing.
      const pending = this.waitForIndex(false)
      if (pending) await pending
      if (!active() || req.cancelled) {
        if (active()) this.note('Cancelled before the request started.')
        return
      }
      if (page.query.kind!=='release') {
        page.data = this.currentIndex() ?? page.data
      }
      if (!page.report) {
        if (!page.local && (page.query.kind==='files' || page.query.kind===this.feed)) this.saved(page)
        if (page.local) void this.restore(page)
      }
      const id = await api.reserveRefresh()
      if (!active() || req.cancelled) {
        await api.cancelRefresh(id)
        if (active()) this.note('Cancelled before the request started.')
        return
      }
      req.id=id
      if (page.query.kind===this.feed) markAttempt(this.feed)
      const report = await api.discover(page.query,id,memory)
      if (!active()) return
      if (!report) throw page.query.kind==='release' ? 'GitHub didn’t return a release.' :
        memory ? 'Hugging Face didn’t return the model settings.' : 'Hugging Face didn’t return a listing.'
      if (memory) {
        const result = memoryRequest(page.query,report)
        if (!report.memory || result?.checkedAt!==memory.checkedAt || result.revision!==memory.revision || result.source!==memory.source) {
          throw 'The file listing changed. Check the latest files again.'
        }
      }
      const compared = this.compareList(page,report)
      if (!compared) this.show(page,report,!memory || page.live)
      const d = report.data
      const detail = memory ? 'Processor memory estimated.' :
        d.kind==='files' ? `${d.value.files.length} file ${d.value.files.length===1?'set':'sets'}.` : d.kind==='projects' ?
        `${d.value.length} ${d.value.length===1?'repository':'repositories'}.` : 'Checked the GitHub release.'
      if (req.cancelled || !compared) this.note(req.cancelled ? 'The response arrived before cancellation.' : '')
      this.dialog.querySelector<HTMLElement>('[data-outcome]')!.textContent = page.updates ? 'Choose Show updated list to see the changes.' : detail
    } catch (e) {
      failed = true
      if (active()) this.note((e instanceof Error ? e.message : String(e))+(memory ? page.report?.memory ? ' Keeping the previous estimate.' : '' :
        page.report && page.report.data.kind!=='release'?' Showing the last successful check.':''))
    } finally {
      if (active()) {
        const focus = document.activeElement===document.body || document.activeElement?.matches('[data-publish="cancel"]')
        this.request = undefined
        this.busy(false,!!memory)
        if (focus) {
          const note = this.dialog.querySelector<HTMLElement>('.publisher-status p')!
          const edge = this.dialog.querySelector('.sheet-head')!.getBoundingClientRect().bottom
          // Fit the final error after Cancel disappears. A normal refresh
          // must leave the same switch under the pointer.
          if (failed && !memory && note.textContent) note.parentElement?.scrollIntoView({block:'nearest'})
          if (memory) {
            const target = note.textContent ? note : this.dialog.querySelector<HTMLElement>('.memory-heading')
            target?.focus()
          } else if (note.textContent && restore && (restore.getBoundingClientRect().top < edge+4 ||
            restore.getBoundingClientRect().bottom > innerHeight-4)) {
            note.focus({preventScroll:true})
          } else {
            // The focus scroll margin includes the cost of a new check.
            // Reapplying it here can hide the outcome we just revealed.
            restore?.focus({preventScroll:failed && !!note.textContent})
            if (submitted && !note.textContent) this.revealList(true)
          }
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
    if (this.request && publish!=='project') {
      if (publish==='cancel') void this.cancel(this.request)
      return
    }
    if (publish==='refresh') return void this.fetch(page)
    if (publish==='estimate') {
      const request = memoryRequest(page.query,page.report)
      if (request) void this.fetch(page,{memory:request})
      return
    }
    if (publish==='switch' && !this.input.trim()) {
      return this.find(page.data,'',this.feed==='trending'?'recent':'trending',true,page.back)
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
      this.choose(choice.id,{quant:item.quant,identity:item.files.map(p=>p.sha256).join('.'),publisher:d.value.repo})
    }
  }
}
