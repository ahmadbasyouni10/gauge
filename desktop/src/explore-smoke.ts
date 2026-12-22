import { duration, rate, transfer } from './format.js'
import { matchesFile } from './matching.js'
import { grades } from './results.js'
import { firstAction, inView } from './visibility.js'
import type { Home, Run } from './types.js'

const title = 'Qwen2.5 0.5B'
const quant = 'Q4_K_M'
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))

// Pages and sheets fade in. Nothing counts as visible until that has finished.
async function settled() {
  await frame()
  await Promise.allSettled(document.getAnimations()
    .filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished))
}

function reveal(el: Element | null) {
  if (el) el.scrollIntoView({block:'center',behavior:'instant'})
  return inView(el)
}

// Both package checks take the same route. Only an explicit trial may click Test.
export async function checkSelection(root: HTMLElement) {
  const pick = (selector: string) => document.querySelector<HTMLButtonElement>(selector + ':enabled')
  const explore = pick('#top [data-action="explore"]')
  if (!inView(explore)) return false
  explore.click()
  const file = '.catalog-row[data-index="model"][data-id="q25-05"]'
  if (!await arrived(root,file)) return false
  await settled()
  const model = pick(file)
  if (!model || !reveal(model) || model.querySelector('strong')?.textContent !== title ||
      model.querySelector('small')?.textContent !== quant) return false
  model.click()
  await settled()
  const heading = document.querySelector('#sheet[open] #heading')
  const choose = pick('#sheet[open] [data-index="choose"][data-id="q25-05"]')
  if (!inView(heading) || heading.textContent !== title+' '+quant || !choose || !reveal(choose)) return false
  choose.click()
  if (!await arrived(root,'.decision .primary[data-action="test"]:enabled')) return false
  await settled()
  const precision = root.querySelector('.decision .kicker span:last-child')
  return inView(precision) && precision.textContent === quant && root.querySelector('#offer-file')?.textContent === title
}

export function trialAction(root: HTMLElement, h: Home, small: boolean) {
  const {setup:s, choices:c} = h
  if (s.layers || s.gpu != null || s.backend !== 'cpu' || c.level !== 'quick' || s.installed || s.modelBytes <= 0) return
  if (small ? c.selected !== 'q25-05' || c.layers !== 0 || s.model.id !== c.selected || s.modelBytes !== 397_808_192
            : c.selected || c.layers != null || !s.bundledCpu || s.modelBytes > 6_000_000_000) return
  const cost = root.querySelector('.decision .test-cost > span')
  const level = root.querySelector('.decision [data-action="levels"]')
  if (inView(cost) && cost.textContent === transfer(s) && inView(level) && level.textContent?.trim() === 'Quick test') {
    return firstAction(root,h)
  }
}

export async function checkResult(root: HTMLElement, h: Home, run: Run) {
  await document.fonts.ready
  await settled()
  const v = run.verdict
  const body = root.querySelector('.result-body')
  if (!body || !matchesFile(run,h.setup.model) || run.title !== h.setup.model.title ||
      !v || v.grade === 'ungraded' || v.expected !== 3 || run.checkLevel !== 'quick' ||
      run.checks.length !== 3 || v.passed !== run.checks.filter(c=>c.passed).length) return false
  const reads = (selector:string, expected:string) => {
    const el = body.querySelector(selector)
    return inView(el) && el.textContent?.trim() === expected
  }
  const reason = body.querySelector('.reason')
  if (!reads('.kicker',`${run.title} · ${run.quant} · Quick chat test`) ||
      !reads('h1',grades[v.grade]) || !inView(reason) || !reason.textContent?.trim()) return false
  const negative = v.grade === 'cooked'
  if (!reads(negative ? '.primary[data-action="reset"]' : '.primary[data-action="chat"]',
      negative ? 'Check alternatives' : 'Open chat')) return false
  if (!reveal(body.querySelector('.pace')) || !reads('.pace div:first-child span','Reply starts after') ||
      !reads('.pace div:first-child strong',duration(run.firstMs)) || !reads('.pace div:last-child span','Writing') ||
      !reads('.pace div:last-child strong',rate(run.decode)+' tokens/s')) return false
  if (!reveal(body.querySelector('.checks-label')) || !reads('.checks-label h2','Answer checks') ||
      !reads('.checks-label span',duration(run.checkMs ?? null))) return false
  const rows = body.querySelectorAll<HTMLDetailsElement>('.checks > details')
  const names = ['Chat follow-up','Follow instructions','Extract JSON']
  return rows.length === 3 && run.checks.every((check,i)=>{
    const row = rows.item(i)
    const name = row.querySelector('summary span')
    const state = row.querySelector('summary b')
    if (!reveal(row) || !inView(name) || !inView(state) || check.name !== names[i] ||
        name.textContent !== check.name || state.textContent?.trim() !== (check.passed ? 'Passed' : 'Failed')) return false
    const detail = row.querySelector('p')
    return check.passed || (negative && row.open && inView(detail) && detail.textContent === check.detail &&
      reason.textContent!.includes(check.name))
  })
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
