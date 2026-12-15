// This check is only requested by an isolated, offline installer run.
export async function checkSelection(root: HTMLElement) {
  const pick = (selector: string) => document.querySelector<HTMLButtonElement>(selector + ':enabled')
  const explore = pick('#top [data-action="explore"]')
  if (!explore) return false
  explore.click()
  const file = '[data-index="model"][data-id="q25-05"]'
  if (!await arrived(root,file)) return false
  const model = pick(file)
  const name = model?.querySelector('strong')?.textContent
  if (!model || !name) return false
  model.click()
  const choose = pick('#sheet[open] [data-index="choose"][data-id="q25-05"]')
  if (!choose) return false
  choose.click()
  const test = '.decision [data-action="test"]:enabled'
  if (!await arrived(root,test)) return false
  const rect = root.querySelector(test)?.getBoundingClientRect()
  return root.querySelector('h1')?.textContent === name &&
    !!rect && rect.width > 0 && rect.height > 0 && rect.bottom <= innerHeight &&
    rect.top >= 0 && rect.left >= 0 && rect.right <= innerWidth
}

function arrived(root: HTMLElement, selector: string) {
  if (root.querySelector(selector)) return Promise.resolve(true)
  return new Promise<boolean>(resolve => {
    const before = setTimeout(() => finish(false), 15_000)
    const observer = new MutationObserver(() => {
      if (root.querySelector(selector)) finish(true)
    })
    function finish(ok: boolean) {
      clearTimeout(before)
      observer.disconnect()
      resolve(ok)
    }
    observer.observe(root,{childList:true,subtree:true})
  })
}
