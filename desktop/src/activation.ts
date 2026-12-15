const startsWork = [
  '[data-action="test"]', '[data-action="chat"]', '[data-action="xray"]',
  '[data-index="update"]', '[data-index="source"]', 'button[type="submit"]',
].join(',')

// Replacing Home can reset the browser's click count in the middle of a
// double click. Remember just its position and time, never the old screen.
export function protectActivation() {
  let last: {x: number, y: number, at: number} | undefined
  document.addEventListener('click', event => {
    if (event.detail === 0) {
      last = undefined
      return
    }
    const {clientX:x, clientY:y, timeStamp:at} = event
    const previous = last
    last = {x,y,at}
    if (!(event.target instanceof Element) || !event.target.closest(startsWork)) return
    if (event.detail > 1 || (previous && at-previous.at <= 500 && Math.hypot(x-previous.x,y-previous.y) <= 8)) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }, true)
}
