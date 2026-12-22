import type { Status } from './bridge.js'

type Stage = Status['stage']
const order: [string, string, Stage[]][] = [
  ['get','Get the file',['preflight','runtime','device','file','verify']], ['load','Load',['load']],
  ['write','Write',['prompt','generate']], ['check','Check answers',['check','saving','complete']],
]

function state(at: number, i: number) {
  return i < at ? 'done' : i === at ? 'now' : 'next'
}

/** A download step appears only when there is something to download. */
export function steps(stage: Stage, transfer: boolean): string {
  const shown = order.filter(([id]) => transfer || id !== 'get')
  const at = Math.max(0,shown.findIndex(([,,stages]) => stages.includes(stage)))
  return `<ol class="steps">${shown.map(([id,label],i) =>
    `<li data-step="${id}" data-state="${state(at,i)}" ${i === at ? 'aria-current="step"' : ''}>${label}</li>`).join('')}</ol>`
}

/** Steps only move forward. A model on disk starts at Load, so its checks belong there. */
export function mark(root: HTMLElement, stage: Stage) {
  const items = [...root.querySelectorAll<HTMLElement>('.steps li')]
  const id = order.find(([,,stages]) => stages.includes(stage))?.[0]
  const at = items.findIndex(li => li.dataset.step === id)
  if (at <= items.findIndex(li => li.dataset.state === 'now')) return
  items.forEach((li,i) => {
    li.dataset.state = state(at,i)
    if (i === at) li.setAttribute('aria-current','step')
    else li.removeAttribute('aria-current')
  })
}
