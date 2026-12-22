import { defaults, ranges, type Tuning } from './fluid.js'
import { icon } from './icons.js'

const profiles = {
  'apple-8': 'Apple silicon · 8 GiB',
  'apple-128': 'Apple silicon · 128 GiB',
  'nvidia-8': 'NVIDIA · 8 GiB',
  'nvidia-24': 'NVIDIA · 24 GiB',
  amd: 'AMD graphics · Linux',
  intel: 'Intel Arc · Linux',
  cpu: 'Processor only',
  missing: 'Missing sensors',
  low: 'Low memory',
  offline: 'Offline · no files',
  hot: 'Near the heat limit',
}

const labels = {
  mass: ['Mass', 'Higher mass makes the liquid harder to move.'],
  gravity: ['Gravity', 'Higher gravity brings the surface back to level sooner.'],
  damping: ['Damping', 'Higher damping removes motion faster.'],
  tension: ['Surface tension', 'Higher tension smooths sharp bends in the surface.'],
  momentum: ['Momentum', 'Higher momentum pushes the liquid harder when the split changes.'],
} satisfies Record<keyof Tuning, [string, string]>

const keys = Object.keys(defaults) as (keyof Tuning)[]

function control(key: keyof Tuning, current: number): string {
  const [min,max,step] = ranges[key]
  const [label,hint] = labels[key]
  const n = Number.isFinite(current) ? Math.round((current-min)/step) : 0
  const value = Number.isFinite(current) ? Math.max(min, Math.min(max, min+n*step)) : defaults[key]
  const id = 'tune-' + key
  return `<div title="${hint}">
    <div class="tune-label"><label for="${id}">${label}</label>
      <span data-number aria-hidden="true">${value.toFixed(2)}</span>
    </div>
    <input type="range" id="${id}" name="${key}" min="${min}" max="${max}" step="${step}"
      value="${value.toFixed(2)}" aria-describedby="${id}-hint">
    <span class="sr" id="${id}-hint">${hint}</span>
  </div>`
}

const status = (profile: string) => profile
  ? 'Simulation only. Tests and downloads are disabled.'
  : 'Adjust how the liquid reacts to a change in memory.'

export function tuningPanel(current: Tuning, profile: string): string {
  const unknown = profile && !Object.hasOwn(profiles, profile)
  return `<div class="frame">
    <div class="tune-title">
      <h2>Motion controls</h2>
      <p role="status"><span data-status>${status(profile)}</span>
        <span class="tune-reduced">Reduced motion is on.</span>
      </p>
      <button type="button" class="link" data-reset>Reset motion</button>
      <button type="button" class="icon-only" data-close aria-label="Close motion controls" title="Close motion controls">${icon('close')}</button>
    </div>
    <div class="tune-fields">
      <label>Computer
        <select>
          <option value="" ${profile ? '' : 'selected'}>This computer</option>
          <optgroup label="Simulated computers">
            ${unknown ? '<option disabled selected>Unknown simulation</option>' : ''}
            ${Object.entries(profiles).map(([id,name]) =>
              `<option value="${id}" ${id === profile ? 'selected' : ''}>${name}</option>`).join('')}
          </optgroup>
        </select>
      </label>
      ${keys.map(key => control(key,current[key])).join('')}
    </div>
  </div>`
}

export class Tuner {
  private readonly lifetime = new AbortController()

  constructor(private root: HTMLElement, tune: (settings: Tuning) => void, simulate: (name: string) => void, close: () => void) {
    const options = {signal:this.lifetime.signal}
    const select = root.querySelector('select')!
    const controls = keys.map(key => {
      const input = root.querySelector<HTMLInputElement>(`input[name="${key}"]`)!
      const label = input.parentElement!.querySelector('[data-number]')!
      return {key, input, label}
    })
    const update = () => {
      const next: Tuning = {...defaults}
      for (const {key,input,label} of controls) {
        next[key] = input.valueAsNumber
        const value = next[key].toFixed(2)
        if (label.textContent !== value) label.textContent = value
      }
      tune(next)
    }
    for (const {input} of controls) input.addEventListener('input', update, options)
    select.addEventListener('change', () => simulate(select.value), options)
    root.querySelector('[data-reset]')!.addEventListener('click', () => {
      for (const {key,input} of controls) input.valueAsNumber = defaults[key]
      update()
    }, options)
    root.querySelector('[data-close]')!.addEventListener('click', close, options)
    root.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }, options)
  }

  showProfile(profile: string) {
    const select = this.root.querySelector('select')!
    if (select.value !== profile) select.value = profile
    const label = this.root.querySelector('[data-status]')!
    if (label.textContent !== status(profile)) label.textContent = status(profile)
  }

  dispose() { this.lifetime.abort() }
}
