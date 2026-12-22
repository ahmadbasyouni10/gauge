import { device, esc, rate, time } from './format.js'
import { icon } from './icons.js'
import { mainGpu } from './live.js'
import { logo } from './logos.js'
import { Trend } from './pulse.js'
import type { Home, Machine, Run } from './types.js'

export type Place = 'home' | 'explore' | 'board' | 'coding' | 'machine'
const places: [Place, string, Parameters<typeof icon>[0]][] = [
  ['home','Home','home'], ['explore','Models','models'], ['board','Results','results'],
  ['coding','Coding','coding'], ['machine','Machine','machine'],
]
const titles: Record<string,[place: Place | '', title: string]> = {
  home:['home','Home'], loading:['','Gauge'], explore:['explore','Models'], board:['board','Results'], coding:['coding','Coding'],
  edit:['coding','Code edit'], machine:['machine','Machine'], replay:['board','Recording'], xray:['machine','X-ray'],
  test:['home','Testing'], result:['home','Test result'], chat:['home','Chat'], ended:['home','Chat'], unknown:['home','Reconnecting'], message:['home','Home'],
}

export interface Frame { view: string, light: boolean, busy: boolean, explore: boolean, coding: boolean, home?: Home }

/** The newest test of each file. */
function recent(runs: Run[]) {
  const seen = new Set<string>()
  return runs.filter(r => !seen.has(r.identity) && seen.add(r.identity)).slice(0,12)
}

const caption = (name: string, label: string, path: string) =>
  `<button class="caption" data-window="${name}" aria-label="${label}" tabindex="-1"><svg viewBox="0 0 10 10" aria-hidden="true"><path d="${path}"/></svg></button>`

function platform() {
  const agent = navigator.userAgent
  return /Mac OS X/.test(agent) ? 'macos' : /Windows/.test(agent) ? 'windows' : 'linux'
}

/** The window around every screen. It is built once, so moving between pages
 *  never rebuilds the control under the pointer or the keyboard. */
export class Shell {
  private shown = ''
  private readonly mini: Trend

  constructor(private el: HTMLElement) {
    document.documentElement.dataset.platform = platform()
    el.innerHTML = `<div id="side">
        <div class="brand" data-tauri-drag-region>${icon('gauge')}<span data-tauri-drag-region>Gauge</span></div>
        <nav aria-label="Pages">${places.map(([action,label,mark]) =>
          `<button data-action="${action}" data-place="${action}" data-tip-narrow="${label}" aria-label="${label}">${icon(mark)}<span>${label}</span></button>`).join('')}</nav>
        <div class="recent">
          <div class="recent-head"><span>Recent tests · tokens/s</span><button data-action="history" aria-label="Test history" data-tip="All saved tests">${icon('clock')}</button></div>
          <div class="recent-list"></div>
        </div>
        <button class="pulse" data-action="machine" aria-label="Open Machine">
          <b></b><span class="pulse-now"></span><canvas aria-hidden="true"></canvas></button>
      </div>
      <div id="bar" data-tauri-drag-region>
        <span class="page-title" data-tauri-drag-region></span>
        <button class="find" data-action="search" aria-haspopup="dialog" aria-label="Search models and tests" data-tip-narrow="Search">${icon('search')}<span>Search models and tests</span><kbd>${platform() === 'macos' ? '⌘K' : 'Ctrl K'}</kbd></button>
        <div class="bar-end">
          <button class="icon-only" data-action="theme"></button>
          <div class="captions">${caption('minimize','Minimize window','M0 5h10')}${caption('toggle_maximize','Maximize window','M.5 2a1.5 1.5 0 0 1 1.5-1.5h6a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-6a1.5 1.5 0 0 1-1.5-1.5z')}${caption('close','Close window','m0 0 10 10M10 0 0 10')}</div>
        </div>
      </div>
      <div id="thumb" aria-hidden="true"></div>`
    this.mini = new Trend(el.querySelector<HTMLCanvasElement>('.pulse canvas')!,true)
    el.addEventListener('click',e => {
      const name = (e.target as Element).closest<HTMLElement>('[data-window]')?.dataset.window
      if (name) void window.__TAURI__?.core.invoke(`plugin:window|${name}`,{label:'main'})
    })
    scrollThumb(el.querySelector<HTMLElement>('#thumb')!)
  }

  update({view,light,busy,explore,coding,home}: Frame) {
    const [place,title] = titles[view] ?? ['','Gauge']
    this.el.dataset.busy = String(busy)
    this.el.querySelector('.page-title')!.textContent = title
    document.title = title === 'Gauge' ? title : `${title} · Gauge`
    for (const button of this.el.querySelectorAll<HTMLButtonElement>('[data-place]')) {
      const own = button.dataset.place!
      if (own === place) button.setAttribute('aria-current','page')
      else button.removeAttribute('aria-current')
      button.disabled = own === 'explore' ? !explore : busy
      if (own === 'coding') button.hidden = !coding
    }
    for (const button of this.el.querySelectorAll<HTMLButtonElement>('[data-action="history"],.find,.pulse')) button.disabled = busy
    const theme = this.el.querySelector<HTMLElement>('[data-action="theme"]')!
    const label = light ? 'Use dark theme' : 'Use light theme'
    if (theme.getAttribute('aria-label') !== label) {
      theme.setAttribute('aria-label',label)
      theme.dataset.tip = label
      theme.innerHTML = icon(light ? 'moon' : 'sun')
    }
    if (home) this.tests(home.history,busy)
  }

  /** Fades the last row only when more tests are hidden below it. */
  private more = new ResizeObserver(([list]) => list!.target.toggleAttribute('data-more',list!.target.scrollHeight > list!.target.clientHeight+1))

  private tests(runs: Run[], busy: boolean) {
    const list = this.el.querySelector<HTMLElement>('.recent-list')!
    const rows = recent(runs)
    const twin = (r: Run) => rows.some(o => o !== r && o.title === r.title)
    const html = rows.map(r => `<button data-action="record" data-id="${esc(r.id)}" data-tip="${esc(`${r.quant} · ${rate(r.decode)} tokens/s · ${time(r.at,true)}`)}">${logo(r.title,'s')}<span>${esc(r.title)}${twin(r) ? ` <small>${esc(r.quant)}</small>` : ''}</span><em>${rate(r.decode)}<span class="sr"> tokens/s</span></em></button>`).join('') ||
      '<p>Your tests will show up here.</p>'
    if (html !== this.shown) {
      list.innerHTML = this.shown = html
      this.more.disconnect()
      this.more.observe(list)
    }
    for (const button of list.querySelectorAll('button')) button.disabled = busy
  }

  sample(m: Machine) {
    const gpu = m.unavailable ? undefined : mainGpu(m)
    const name = gpu ? device(gpu.name) : device(m.cpu) || 'This computer'
    const used = m.ramAvailable === null ? null : Math.round(100*(m.ramTotal-m.ramAvailable)/m.ramTotal)
    const now = m.unavailable ? 'No reading' : gpu?.utilization != null
      ? [`${gpu.utilization}%`,gpu.temperature != null && `${Math.round(gpu.temperature)} °C`].filter(Boolean).join(' · ')
      : used === null ? 'No reading' : `${used}% RAM`
    this.el.querySelector('.pulse b')!.textContent = name
    this.el.querySelector('.pulse-now')!.textContent = now
    this.el.querySelector<HTMLElement>('.pulse')!.dataset.graph = String(gpu?.utilization != null)
  }

  /** Old readings must not pass for current ones while a reply is timed. */
  paused() { this.el.querySelector('.pulse-now')!.textContent = 'Paused' }

  dispose() { this.mini.dispose(); this.more.disconnect() }
}

/** The page still scrolls natively. Only its thumb is ours, so it can stop
 *  below the title bar instead of running up beside the window buttons. */
function scrollThumb(thumb: HTMLElement) {
  const page = document.documentElement
  let quiet = 0
  const place = () => {
    const track = innerHeight-52, whole = page.scrollHeight
    thumb.hidden = whole <= innerHeight+1
    if (thumb.hidden) return
    const size = Math.max(32,track*innerHeight/whole)
    thumb.style.height = size+'px'
    thumb.style.transform = `translateY(${(track-size)*window.scrollY/(whole-innerHeight)}px)`
  }
  addEventListener('scroll',() => {
    place()
    thumb.dataset.on = 'true'
    clearTimeout(quiet)
    quiet = window.setTimeout(() => delete thumb.dataset.on,900)
  },{passive:true})
  addEventListener('resize',place)
  new ResizeObserver(place).observe(document.body)
  thumb.addEventListener('pointerdown',down => {
    const start = window.scrollY
    thumb.setPointerCapture(down.pointerId)
    const move = (e: PointerEvent) => {
      const room = innerHeight-52-thumb.offsetHeight
      window.scrollTo(0,start+(e.clientY-down.clientY)/room*(page.scrollHeight-innerHeight))
    }
    thumb.addEventListener('pointermove',move)
    thumb.addEventListener('lostpointercapture',() => thumb.removeEventListener('pointermove',move),{once:true})
  })
}
