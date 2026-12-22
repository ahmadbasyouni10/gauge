type Describe = (target: HTMLElement) => string | undefined
const rich = new Map<string,Describe>()

/** Give marks in a chart their own card. The returned function removes it. */
export function describe(selector: string, card: Describe) {
  rich.set(selector,card)
  return () => { if (rich.get(selector) === card) rich.delete(selector) }
}

/** One tooltip for the whole window. It repeats or expands what is already
 *  named on the control, so it stays out of the accessibility tree. */
export function tooltips() {
  const tip = document.createElement('div')
  tip.id = 'tip'
  tip.setAttribute('aria-hidden','true')
  document.body.append(tip)
  let owner: HTMLElement | undefined
  let timer = 0
  let warm = 0

  const find = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return
    for (const [selector,card] of rich) {
      const el = target.closest<HTMLElement>(selector)
      const html = el && card(el)
      if (el && html) return {el,html,rich:true}
    }
    const el = target.closest<HTMLElement>('[data-tip],[data-tip-narrow]')
    // The narrow sidebar has icons only.
    const text = el?.dataset.tip ?? (el && el.offsetWidth < 60 ? el.dataset.tipNarrow : '')
    if (!el || !text) return
    const p = document.createElement('p')
    p.textContent = text
    return {el,html:p.outerHTML,rich:false}
  }
  const hide = () => {
    clearTimeout(timer)
    if (owner && tip.dataset.on) warm = performance.now()
    owner = undefined
    delete tip.dataset.on
  }
  const place = (el: HTMLElement) => {
    // A dialog sits in the top layer. The tip has to join it to be seen.
    const layer = el.closest('dialog') ?? document.body
    if (tip.parentElement !== layer) layer.append(tip)
    const box = el.getBoundingClientRect(), size = tip.getBoundingClientRect()
    const side = el.closest('#side') && box.width < 60
    const left = side ? box.right+8 : box.left+box.width/2-size.width/2
    const below = box.bottom+8+size.height < innerHeight-8
    const top = side ? box.top+box.height/2-size.height/2 : below ? box.bottom+8 : box.top-size.height-8
    tip.style.left = Math.max(8,Math.min(innerWidth-size.width-8,left))+'px'
    tip.style.top = Math.max(8,Math.min(innerHeight-size.height-8,top))+'px'
  }
  const show = (target: EventTarget | null, wait: boolean) => {
    const found = find(target)
    if (!found) return hide()
    if (found.el === owner) return
    hide()
    owner = found.el
    const open = () => {
      if (owner !== found.el || !found.el.isConnected) return
      tip.innerHTML = found.html
      place(found.el)
      tip.dataset.on = 'true'
    }
    // Once one tip is open, its neighbours answer at once.
    if (!wait || found.rich || performance.now()-warm < 350) open()
    else timer = window.setTimeout(open,420)
  }
  document.addEventListener('pointerover',e => { if (e.pointerType !== 'touch') show(e.target,true) })
  document.addEventListener('pointerdown',hide)
  document.addEventListener('focusin',e => { if (e.target instanceof Element && e.target.matches(':focus-visible')) show(e.target,false) })
  document.addEventListener('focusout',hide)
  document.addEventListener('scroll',hide,true)
  document.addEventListener('keydown',e => { if (e.key === 'Escape') hide() })
  document.documentElement.addEventListener('pointerleave',hide)
}
