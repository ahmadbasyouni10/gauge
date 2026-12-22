import { esc, fileSize, rate } from './format.js'
import { icon } from './icons.js'
import { logo } from './logos.js'
import type { Home } from './types.js'

interface Hit { label: string, detail: string, mark: string, words: string, attributes: string }

function hits(home: Home, light: boolean): Hit[] {
  const page = (label: string, action: string, mark: Parameters<typeof icon>[0], words = '', detail = 'Page'): Hit =>
    ({label,detail,mark:icon(mark),words,attributes:`data-action="${action}"`})
  const tested = new Set<string>()
  return [
    page('Home','home','home','chat test start recommendation'), page('Models','explore','models','files catalog explore'), page('Results','board','results','ranking benchmark compare race fastest best'),
    ...(home.coding ? [page('Coding','coding','coding','code repair fix bugs tools aider opencode')] : []),
    page('Machine','machine','machine','gpu memory ram vram temperature layers fit'), page('Test history','history','clock','runs saved import'),
    page(light ? 'Use dark theme' : 'Use light theme','theme',light ? 'moon' : 'sun','appearance color','Setting'),
    ...home.history.filter(r => !tested.has(r.identity) && tested.add(r.identity)).map(r => ({
      label:r.title,detail:`${r.quant} · tested, ${rate(r.decode)} tokens/s`,mark:logo(r.title,'s'),words:r.quant+' test result',
      attributes:`data-action="record" data-id="${esc(r.id)}"`})),
    ...(home.projection?.files ?? []).filter(f => !tested.has(f.identity)).map(f => ({
      label:f.title,detail:`${f.quant} · ${fileSize(f.bytes)}`,mark:logo(f.title,'s'),words:f.quant+' model file',
      attributes:`data-action="pick-file" data-id="${esc(f.id)}"`})),
  ]
}

/** Every page, saved test and model file behind one shortcut. */
export function openSearch(dialog: HTMLDialogElement, home: Home, light: boolean) {
  const all = hits(home,light)
  dialog.innerHTML = `<label class="search-box">${icon('search')}<input type="text" role="combobox" aria-expanded="true" aria-controls="hits"
    aria-label="Search models, tests and pages" placeholder="Search models, tests and pages" autocomplete="off" spellcheck="false"></label>
    <div id="hits" role="listbox" aria-label="Matches"></div>`
  const input = dialog.querySelector('input')!, list = dialog.querySelector<HTMLElement>('#hits')!
  let at = 0
  const mark = () => {
    const options = [...list.querySelectorAll<HTMLElement>('[role="option"]')]
    options.forEach((el,i) => el.setAttribute('aria-selected',String(i === at)))
    const current = options[at]
    if (current) input.setAttribute('aria-activedescendant',current.id)
    else input.removeAttribute('aria-activedescendant')
    current?.scrollIntoView({block:'nearest'})
  }
  const render = () => {
    const terms = input.value.toLowerCase().split(/\s+/).filter(Boolean)
    const found = all.filter(h => terms.every(t => `${h.label} ${h.detail} ${h.words}`.toLowerCase().includes(t))).slice(0,40)
    list.innerHTML = found.map((h,i) => `<div role="option" id="hit-${i}" ${h.attributes}>${h.mark}<span>${esc(h.label)}</span><em>${esc(h.detail)}</em></div>`).join('') ||
      '<p>Nothing by that name. Models has a Hugging Face search too.</p>'
    at = 0
    mark()
  }
  input.addEventListener('input',render)
  input.addEventListener('keydown',e => {
    const count = list.querySelectorAll('[role="option"]').length
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (count) at = (at+(e.key === 'ArrowDown' ? 1 : count-1))%count
      mark()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      list.querySelector<HTMLElement>('[aria-selected="true"]')?.click()
    }
  })
  list.addEventListener('pointermove',e => {
    const el = (e.target as Element).closest('[role="option"]')
    const next = el ? [...list.children].indexOf(el) : -1
    if (next >= 0 && next !== at) { at = next; mark() }
  })
  dialog.onclick = e => { if (e.target === dialog) dialog.close() }
  render()
  dialog.showModal()
  input.focus()
}
