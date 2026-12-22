import { api } from './bridge.js'
import { esc, number, rate, testDevice } from './format.js'
import { testTimes } from './local-identities.js'
import { icon } from './icons.js'
import { logo } from './logos.js'
import { sheet } from './panels.js'
import { importedSpeed } from './explore-data.js'
import { testTitle } from './prediction.js'
import { grades } from './results.js'
import type { HistoryPage, Home, Run } from './types.js'

const title = 'Test history'

function scope(r: Run) {
  if (r.verdict && r.checkLevel) return grades[r.verdict.grade] + ' · ' + testTitle(r.checkLevel)
  const label = importedSpeed(r) ? 'Imported speed test' : 'Speed only'
  return r.depth ? `${label} · ${number(r.depth)} prior tokens` : label
}

function row(r: Run, stamp: string) {
  const hardware = testDevice(r)
  return `<button data-action="record" data-id="${esc(r.id)}">
    ${logo(r.title)}<span><b>${esc(r.title)}</b><small>${esc(r.quant)} · ${scope(r)}</small></span>
    <strong>${rate(r.decode)}<small>tokens/s</small></strong>${icon('next')}
    <small><time>${esc(stamp)}</time>${hardware ? ' · ' + esc(hardware) : ''}</small></button>`
}

function contents({runs, next, skipped}: HistoryPage, first: boolean) {
  const importTests = `<button class="link" data-action="results">Import earlier Gauge results ${icon('next')}</button>`
  const status = '<p role="status" class="folder-status"></p>'
  if (!runs.length && !skipped && first && !next) {
    return `<h3>Nothing on the stove.</h3><p>Completed tests stay on this computer.</p>
      ${importTests}${status}`
  }
  const newer = `<button class="link" data-action="newer">${icon('back')}Newer tests</button>`
  const older = `<button class="link" data-action="older">Older tests ${icon('next')}</button>`
  const issue = skipped === 1 ? '1 saved test couldn’t be read.' : `${number(skipped)} saved tests couldn’t be read.`
  const times = testTimes(runs)
  return `<div class="history-pages">${first ? importTests : newer}${next ? older : ''}</div>
    ${first ? status : ''}
    ${skipped ? `<p class="history-note">${issue} The records on disk are unchanged.</p>` : ''}
    ${runs.length ? `<div class="history">${runs.map((r,i)=>row(r,times[i]!.stamp)).join('')}</div>` : skipped ? '' : '<p>No earlier tests remain.</p>'}`
}

type Position = {page: HistoryPage, path: (string|null)[], top: number, update?: string}

// Only keep one page of summaries. The recommendation carries different
// evidence, including older checks that can still determine the verdict.
export class TestHistory {
  private position?: Position

  constructor(private dialog: HTMLDialogElement) {}

  clear() {
    this.position = undefined
  }

  bookmark() {
    const origin = this.position
    if (origin) return () => { this.position = origin }
  }

  open(imported = '') {
    this.clear()
    return this.read([null],imported)
  }

  // A reader can open a record and come back on either side of the reply.
  // The update belongs to the page they left, even if it is now offscreen.
  importing(button: HTMLButtonElement, scroll: number) {
    const origin = this.position
    return (feedback:string, current:boolean) => {
      if (origin) origin.update = feedback
      if (!current || !this.dialog.open || this.position!==origin) return
      const reading = this.dialog.scrollTop!==scroll || this.dialog.querySelector('.sheet-body :focus:not([data-action="results"])')
      if (this.dialog.contains(button) && (!reading || !this.dialog.querySelector('.history'))) return this.open(feedback)
      this.showUpdate(feedback)
      return button
    }
  }

  private showUpdate(feedback:string) {
    const list = this.dialog.querySelector('.history')
    const status = this.dialog.querySelector<HTMLElement>('.folder-status')
    if (!status || !list) return
    const anchor = this.dialog.querySelector('.history-pages :focus') ?? list
    const top = anchor.getBoundingClientRect().top
    status.textContent = feedback
    if (!this.dialog.querySelector('[data-action="history"]')) {
      status.insertAdjacentHTML('afterend',`<button class="link" data-action="history">Show updated tests ${icon('next')}</button>`)
    }
    this.dialog.scrollTop += anchor.getBoundingClientRect().top - top
  }

  move(direction: 'older' | 'newer') {
    const current = this.position
    if (!current) return
    if (direction === 'newer' && current.path.length > 1) return this.read(current.path.slice(0,-1))
    if (direction === 'older' && current.page.next) return this.read([...current.path, current.page.next])
  }

  private async read(path: (string|null)[], imported = '') {
    const keepClose = imported && this.dialog.querySelector('[data-action="close"]:focus')
    sheet(title, `<p data-reading-history role="status">${imported ? esc(imported)+' ' : ''}Reading saved tests…</p>`)
    if (keepClose) this.dialog.querySelector<HTMLElement>('[data-action="close"]')!.focus()
    const pending = this.dialog.querySelector('[data-reading-history]')!
    const page = await api.history(path.at(-1)!).catch(()=>null)
    if (!this.dialog.open || !pending.isConnected) return
    const close = this.dialog.querySelector('[data-action="close"]:focus')
    // A confirmed insert or duplicate means there is at least one saved test.
    if (!page || (imported && !page.runs.length && !page.skipped && !page.next)) {
      const note = imported ? `<p role="status" class="folder-status">${esc(imported)}</p>` : ''
      const back = this.position ? `<button class="link" data-action="history-return">${icon('back')}Back to tests</button>` : ''
      sheet(title, `${note}<p role="alert">Gauge couldn’t read this page of saved tests.</p>
        <div class="history-pages">${back}<button class="link" data-action="history" data-imported="${esc(imported)}">${back ? 'Newest tests' : 'Reopen test history'} ${icon('next')}</button></div>`)
    } else {
      sheet(title, contents(page,path.length === 1))
      this.position = {page, path, top:0}
      if (imported) this.dialog.querySelector<HTMLElement>('.folder-status')!.textContent = imported
    }
    const trigger = this.dialog.querySelector<HTMLButtonElement>('[data-action="results"]')
    if (close) this.dialog.querySelector<HTMLElement>('[data-action="close"]')!.focus()
    else if (imported) trigger?.focus()
    return trigger
  }

  // Test details, replay, repeat and export can all refer to a test that
  // was never carried to Home. Keep their lookups on the page they came from.
  context(h: Home, id?: string): Home {
    const current = this.position
    if (!current || !id || !current.page.runs.some(r=>r.id===id)) return h
    if (this.dialog.open && this.dialog.querySelector('.history')) current.top = this.dialog.scrollTop
    return {...h, history: current.page.runs, reviewable: current.page.reviewable}
  }

  back(id?: string) {
    const current = this.position
    if (!current || (id && !current.page.runs.some(r=>r.id===id))) return this.open()
    sheet(title, contents(current.page,current.path.length === 1))
    if (current.update) this.showUpdate(current.update)
    this.dialog.scrollTop = current.top
    if (!id) return
    const buttons = this.dialog.querySelectorAll<HTMLButtonElement>('.history button')
    const target = [...buttons].find(button=>button.dataset.id===id)
    target?.focus({preventScroll:true})
    target?.scrollIntoView({block:'nearest'})
  }
}
