const startsWork = [
  '[data-action="test"]', '[data-action="chat"]', '[data-action="xray"]',
  '[data-index="update"]', '[data-index="source"]', 'button[type="submit"]',
  '[data-publish="refresh"]', '[data-publish="project"]', '[data-publish="estimate"]',
  '[data-publish="latest"]', '[data-publish="switch"]',
  '.publisher-search input[name="daily"]:checked',
].join(',')

// Replacing a screen can reset the browser's click count in the middle of a
// double click. Keep the gesture without retaining the old screen or text.
export function protectActivation() {
  let last: {x: number, y: number, at: number, retry?: string} | undefined
  document.addEventListener('click', event => {
    if (event.detail === 0) {
      last = undefined
      return
    }
    // A label forwards the same click to its checkbox. Count it once, when
    // the new checked state is available. Turning checks off is always allowed.
    if (event.target instanceof HTMLLabelElement && event.target.matches('.publisher-search .check')) return
    const {clientX:x, clientY:y, timeStamp:at} = event
    const previous = last
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement|HTMLInputElement>(startsWork) : null
    // A validation error can replace a form. A fresh click on that same form
    // or index refresh is a retry. A model or link can change under a pointer.
    const retry = button?.form?.id || (button?.dataset.index === 'update' ? 'update' : undefined)
    const repeated = previous && at-previous.at <= 500 && Math.hypot(x-previous.x,y-previous.y) <= 8
    if (button && (event.detail > 1 || (repeated && !(retry && previous.retry === retry)))) {
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    last = {x,y,at,retry}
  }, true)
}
