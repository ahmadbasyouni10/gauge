import type { Home } from './types.js'

const frame = () => new Promise(done => requestAnimationFrame(done))

// Pages and sheets fade in. Nothing counts as visible until that has finished.
export async function settled() {
  await frame()
  await Promise.allSettled(document.getAnimations()
    .filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished))
}

// A laid-out button can still be behind a dialog or outside the window.
export function inView<T extends Element>(el: T | null): el is T {
  if (!el?.isConnected || el.closest('[inert]')) return false
  const r = el.getBoundingClientRect()
  if (!r.width || !r.height || r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) return false
  for (let parent: Element | null = el; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent)
    if (style.visibility !== 'visible' || Number(style.opacity) === 0) return false
  }
  return el.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2))
}

export function firstAction(root: HTMLElement, h: Home) {
  if (root.hasAttribute('aria-busy') || h.machine.busy || h.setup.blocked || !h.fits) return
  const title = root.querySelector('.decision h1#offer-file')
  const why = root.querySelector('.decision #offer-reason')
  const cost = root.querySelector('.decision .test-cost')
  const test = root.querySelector<HTMLButtonElement>('.decision .primary[data-action="test"]:enabled')
  if (inView(title) && title.textContent === h.setup.model.title && inView(why) && why.textContent?.trim() &&
      inView(cost) && inView(test)) return test
}
