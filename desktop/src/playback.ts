import { device, esc, number, time } from './format.js'
import { measuredTable } from './buffers.js'
import { icon } from './icons.js'
import { sampleWarning } from './prediction.js'
import { Part, parts, Signal, telemetry } from './instruments.js'
import type { Run, Trace } from './types.js'

export function arrivals(t: Trace) { return t.tokenMs?.length ? t.tokenMs : t.deltaMs }

// Upper bound avoids skipping simultaneous arrivals or replaying a later sensor value.
export function elapsed<T>(records: T[], ms: number, clock: (v: T) => number): number {
  let a = 0, b = records.length
  while (a < b) {
    const middle = (a+b) >>> 1
    if (clock(records[middle]!) <= ms) a = middle + 1
    else b = middle
  }
  return a
}

export function frame(t: Trace, ms: number) {
  const count = elapsed(arrivals(t), ms, n => n)
  const loading = elapsed(t.load, ms, p => p.ms)
  return {
    count,
    sample: elapsed(t.samples, ms, s => s.ms)-1,
    fraction: loading ? t.load[loading-1]!.fraction : null,
    phase: ms < t.promptMs ? 'load' : count ? 'write' : 'read',
    placement: t.placement && t.placement.ms <= ms ? t.placement : null,
  }
}

const sec = (ms: number) => (ms/1000).toFixed(2) + ' s'
const phases = ['load','read','write'] as const

export function energyReading(r: Run, t: Trace) {
  if (!t.energy || t.finishedMs == null || t.unified || !r.gpu || r.backend !== 'cuda' ||
    r.layers < 1 || t.placement?.gpuLayers !== r.layers || r.method !== 'llama-server · writing v1' ||
    sampleWarning(r) || r.repeats !== 1 || r.prompt < 1 || r.prefill <= 0 || r.decode <= 0 ||
    !Number.isSafeInteger(t.energy.mj) || t.energy.mj < 1) return
  const wh = t.energy.mj / (3600 * r.output)
  return {
    rate: wh < .005 ? null : wh.toLocaleString('en-US', {maximumFractionDigits:2}),
    joules: t.energy.mj < 1000 ? 'under 1' : number(Math.round(t.energy.mj/1000)),
    measured: t.energy.mj.toLocaleString('en-US'),
    margin: t.promptMs - t.energy.fromMs + t.doneMs - t.finishedMs + 2,
    elapsed: t.finishedMs - t.promptMs,
  }
}

function energyLine(r: Run, t: Trace) {
  const e = energyReading(r,t)
  if (!e) return ''
  return `<details class="board-energy">
    <summary>GPU energy · ${e.joules} J for ${number(r.output)} output tokens</summary>
    <p>During the ${sec(e.elapsed)} request, NVIDIA’s counter rose by ${e.measured} millijoules. That includes reading ${number(r.prompt)} input tokens and any other work on the GPU.</p>
    <p>${e.rate ? 'About '+e.rate : 'Under 0.01'} Wh per 1,000 output tokens. Gauge converts the energy to watt-hours, divides by the ${number(r.output)} tokens written and scales to 1,000.</p>
    <p>The readings include up to ${number(e.margin)} ms outside the request. The counter itself can lag behind.</p>
  </details>`
}

function origin(r: Run, t: Trace) {
  const unit = t.tokenMs?.length ? 'token' : 'chunk'
  const slow = t.samples.find(s => s.thermalSlowdown && !s.unavailable)
  const checked = t.samples.filter(s => s.thermalSlowdown === false && !s.unavailable).length
  const thermal = slow ? `The driver reported a heat-related slowdown at ${sec(slow.ms)}.`
    : !checked ? '' : checked === t.samples.length ? 'The driver reported no heat-related slowdown when sampled.'
    : `Only ${checked} of ${t.samples.length} samples included a heat slowdown check. None showed a slowdown.`
  return `<details class="method">
    <summary>What was measured</summary>
    <div class="method-columns"><div>
    ${measuredTable(t)}
    <p>Recorded ${time(t.startedAt)} on ${esc(r.build)}. Replay starts just before loading. It skips downloads and file checks and never reloads the model.</p>
    <p>The blocks show overall loading progress. They cannot identify disk reads or transfers across PCIe.</p>
    <p>${t.placement ? 'The loader reports a GPU layer count. Individual weights can stay in RAM.' : 'The loader did not confirm layer placement.'} ${r.cpuExperts ? `The setup requested routed expert weights on the processor for the first ${r.cpuExperts} blocks.` : ''}</p>
    </div><div>
    <h3>How to read this replay</h3>
    <p>The liquid shows all memory in use, including other apps.</p>
    ${t.samples.some(s=>s.fan != null && !s.unavailable) ? `<p>${(t.fanTarget || r.backend === 'cuda') ? 'Fan motion follows the speed requested by the NVIDIA driver. The fan can turn at a different speed.' : 'Fan movement is relative to a reported maximum speed.'}</p>` : ''}
    ${thermal ? `<p>${thermal} Brief slowdowns can fall between samples.</p>` : ''}
    ${!r.gpu || energyReading(r,t) ? '' : t.energy ?
      '<p>GPU energy was recorded. A rate needs a full writing sample and a verified GPU setup.</p>' :
      '<p>There’s no verified pair of GPU energy readings around this reply. A reading in watts alone can’t tell us how much energy it used.</p>'}
    <p>Reading includes the wait for the first response. Each mark is a ${unit} arriving at the local client. Marks can overlap. ${unit === 'chunk' ? 'One chunk may contain several tokens.' : 'A token can be part of a word.'}</p>
    </div></div>
  </details>`
}

export function replayFailure(r: Run) {
  return `<section class="focus"><p class="kicker">${esc(r.title)} · ${esc(r.quant)} · ${time(r.at)}</p>
    <h1>Could not read this recording</h1>
    <p class="reason" role="alert">The original test is still saved. You can check its measurements without replaying it.</p>
    <div class="actions">
      <button class="primary" data-action="record" data-id="${esc(r.id)}">Open saved test</button>
      <button class="link" data-action="home">Back to Home</button>
    </div></section>`
}

export function replayView(r: Run, t: Trace, back: 'result' | 'board' | 'home', fromHistory = false) {
  const gpu = r.gpu ? device(r.gpu) : undefined
  const jump = [0,t.promptMs,arrivals(t)[0]]
  const first = arrivals(t)[0] ?? t.doneMs
  return `<section class="inspector playback">
    <div class="toolbar"><div>
      <button class="link" data-action="${back}">${icon('back')}${{result:'Result',board:'Results',home:'Home'}[back]}</button>
      <h1>${esc(r.title)} <small>${esc(r.quant)} · Replay</small></h1>
    </div>${fromHistory ?
      `<button class="link" data-action="record" data-id="${esc(r.id)}">Test details · ${time(r.at)} ${icon('next')}</button>` :
      `<span class="note">Recording started · ${time(t.startedAt)}</span>`}</div>
    <div class="sequence">
      <div class="track-controls">
        <button type="button" id="play" class="primary"></button>
        <div class="times"><span id="clock"></span><small> / ${sec(t.doneMs)}</small></div>
        <span class="sr" role="status" aria-atomic="true"></span>
      </div>
      <div class="jumps" role="group" aria-label="Jump to a phase"><span>Jump to</span>${phases.map((p,i) => `<button class="link" data-phase="${p}" data-ms="${jump[i] ?? 0}" ${jump[i] === undefined ? 'disabled' : ''}>${['Load','Read','Write'][i]}</button>`).join('')}</div>
      <div class="track">
        <div class="film" style="--load:${100*t.promptMs/t.doneMs}%;--read:${100*first/t.doneMs}%">
          <div class="pulses" aria-hidden="true">${arrivals(t).map(ms => `<i style="left:${100*ms/t.doneMs}%"></i>`).join('')}</div>
          <input type="range" aria-label="Replay time" id="playhead" min="0" max="${t.doneMs}" value="0" step="1">
        </div>
      </div>
      <div class="stepper">
        <button class="icon-only" data-step="-1" aria-label="Previous event">${icon('rewind')}</button>
        <button class="icon-only" data-step="1" aria-label="Next event">${icon('step')}</button>
        <select id="pace" aria-label="Playback speed">${[.1,.25,.5,1,2].map(s => `<option value="${s}" ${s === 1 ? 'selected' : ''}>${s}×</option>`).join('')}</select>
      </div>
    </div>
    <div class="readout">
      <h2 id="phase"></h2>
      <div id="route">
        <div class="bus">
          <span>File</span><i></i><span>${t.unified ? 'Shared memory' : 'RAM'}</span>
          ${gpu && !t.unified ? '<i></i><span>GPU</span>' : ''}
          <small>Illustration</small>
        </div>
        <div class="batch" style="--tokens:${Math.max(0,Math.min(r.prompt,48))}">${r.prompt} input tokens<i></i></div>
        <div class="stream">One mark per ${t.tokenMs?.length ? 'token' : 'chunk'} · marks can overlap</div>
      </div>
      <span id="confirmed"></span>
    </div>
    ${parts(gpu,device(r.cpu),t.unified)}
    ${telemetry(t.fanTarget || r.backend === 'cuda')}
    <p class="sample-note"></p>
    ${energyLine(r,t)}
    ${origin(r,t)}
  </section>`
}

export class Playback {
  private gpu?: Part
  private ram: Part
  private signal: Signal
  private stamp = -1
  private current = 0
  private playing = false
  private animation = 0
  private before = 0
  private range: HTMLInputElement
  private play: HTMLButtonElement
  private clock: HTMLElement
  private announcement: HTMLElement
  private pace: HTMLSelectElement
  private phase: HTMLElement
  private confirmed: HTMLElement
  private route: HTMLElement
  private pulses: NodeListOf<HTMLElement>
  private steps: number[]
  private lastCount = 0
  private lastPhase = ''
  private controller = new AbortController()
  private reduced = matchMedia('(prefers-reduced-motion: reduce)')

  constructor(private host: HTMLElement, private run: Run, private t: Trace) {
    const options = {signal: this.controller.signal}
    const video = host.querySelector<HTMLElement>('#video')
    if (video) this.gpu = new Part(video)
    this.ram = new Part(host.querySelector<HTMLElement>('#system')!)
    this.signal = new Signal(host.querySelector<HTMLElement>('.telemetry')!,'First recorded reading')
    this.play = host.querySelector('#play')!
    this.range = host.querySelector('#playhead')!
    this.pace = host.querySelector('#pace')!
    this.clock = host.querySelector('#clock')!
    this.announcement = host.querySelector('.track-controls [role="status"]')!
    this.phase = host.querySelector('#phase')!
    this.route = host.querySelector('#route')!
    this.confirmed = host.querySelector('#confirmed')!
    this.pulses = host.querySelectorAll('.pulses i')
    this.steps = [...new Set([0,...t.samples.map(s => s.ms),...t.load.map(p => p.ms),
      t.placement?.ms ?? 0,t.promptMs,...arrivals(t),t.finishedMs ?? t.doneMs,t.doneMs])].sort((a,b) => a-b)
    this.play.addEventListener('click', () => {
      if (!this.playing && this.current >= t.doneMs) this.draw(0)
      this.setPlaying(!this.playing)
      if (!this.playing) this.announce()
    }, options)
    this.range.addEventListener('input', () => this.seek(this.range.valueAsNumber,false), options)
    // One native step is a millisecond, for the pointer. The arrows move a hundredth of the test.
    this.range.addEventListener('keydown', event => {
      const way = {ArrowRight:1,ArrowUp:1,ArrowLeft:-1,ArrowDown:-1}[event.key]
      if (!way || event.altKey || event.ctrlKey || event.metaKey) return
      event.preventDefault()
      this.seek(Math.min(t.doneMs,Math.max(0,this.current+way*Math.max(1,t.doneMs/100))),false)
    }, options)
    for (const button of host.querySelectorAll<HTMLButtonElement>('[data-phase]')) {
      button.addEventListener('click', () => this.seek(Number(button.dataset.ms)), options)
    }
    for (const button of host.querySelectorAll<HTMLButtonElement>('[data-step]')) {
      button.addEventListener('click', () => {
        const forward = button.dataset.step === '1'
        const index = elapsed(this.steps,this.current-(forward ? 0 : 1),n => n)
        this.seek(this.steps[forward ? index : index-1] ?? (forward ? t.doneMs : 0))
      }, options)
    }
    const pause = () => this.setPlaying(false)
    this.reduced.addEventListener('change',pause,options)
    document.addEventListener('visibilitychange',pause,options)
    this.draw(0)
    this.setPlaying(!this.reduced.matches)
  }

  private announce() {
    this.announcement.textContent = this.range.getAttribute('aria-valuetext')
  }

  private seek(ms: number, announce = true) {
    this.gpu?.meter.pause(true)
    this.ram.meter.pause(true)
    this.stamp = -1
    this.draw(ms)
    this.setPlaying(false)
    if (announce) this.announce()
  }

  private setPlaying(next: boolean) {
    this.playing = next
    this.before = 0
    this.gpu?.meter.pause(!next)
    this.ram.meter.pause(!next)
    const end = this.current >= this.t.doneMs
    this.play.innerHTML = next ? icon('pause')+'Pause' : icon('play')+(end ? 'Replay' : 'Play')
    cancelAnimationFrame(this.animation)
    if (next) this.animation = requestAnimationFrame(this.tick)
  }

  private tick = (now: number) => {
    if (!this.playing) return
    const dt = this.before ? now-this.before : 0
    this.before = now
    this.draw(Math.min(this.t.doneMs, this.current+dt*Number(this.pace.value)))
    if (this.current >= this.t.doneMs) {
      this.setPlaying(false)
      this.announce()
    } else this.animation = requestAnimationFrame(this.tick)
  }

  private draw(ms: number) {
    const t = this.t
    this.current = ms
    const f = frame(t,ms)
    this.range.value = String(Math.floor(ms))
    this.clock.textContent = sec(ms)
    if (this.stamp !== f.sample) {
      const impulse = this.playing && f.sample > this.stamp ? undefined : 0
      this.stamp = f.sample
      const s = t.samples[f.sample]
      const sensor = s ? {...s,thermalLimit:t.thermalLimit} : null
      this.gpu?.read({total:t.vramTotal,used:s?.vramUsed ?? null,free:s?.vramFree,sensor},impulse)
      this.ram.read({total:t.ramTotal,free:s?.ramAvailable,
        used:s?.ramAvailable == null || !t.ramTotal ? null : t.ramTotal-s.ramAvailable,
        sensor:t.unified ? sensor : null},impulse)
      this.signal.plot(this.run.gpu ? t.samples.slice(0,f.sample+1).map(row => ({...row,thermalLimit:t.thermalLimit})) : [])
      this.host.querySelector('.sample-note')!.textContent = s ? `${s.unavailable ? 'Sensors unavailable' : 'Memory sample'} at ${sec(s.ms)}` : 'No reading yet'
    }
    if (f.phase !== this.lastPhase) {
      this.lastPhase = f.phase
      for (const button of this.host.querySelectorAll('button[data-phase]')) {
        button.setAttribute('aria-pressed',String(button.getAttribute('data-phase') === f.phase))
      }
    }
    this.confirmed.textContent = f.placement ? `Loader · ${f.placement.gpuLayers} / ${f.placement.totalLayers} GPU layers` :
      this.run.gpu ? 'Placement unconfirmed' : 'Processor only'
    const unit = (t.tokenMs?.length ? 'token' : 'chunk') + (f.count === 1 ? '' : 's')
    if (f.phase === 'load') {
      const pct = 100*(f.fraction ?? 0)
      this.phase.textContent = pct < 1 ? 'Loading' : `Load report · ${Math.floor(pct)}%`
      this.route.style.setProperty('--progress',pct+'%')
    } else if (f.phase === 'read') {
      this.phase.textContent = 'Reading the prompt'
    } else {
      const end = t.finishedMs ?? arrivals(t).at(-1) ?? t.doneMs
      this.phase.textContent = `${ms >= end ? 'Wrote' : 'Writing'} · ${f.count} ${unit}`
    }
    if (this.route.dataset.phase !== f.phase) this.route.dataset.phase = f.phase
    const lo = Math.min(f.count,this.lastCount), hi = Math.max(f.count,this.lastCount)
    for (let i = lo; i < hi; i++) this.pulses[i]!.classList.toggle('arrived',i<f.count)
    this.lastCount = f.count
    this.range.setAttribute('aria-valuetext',`${sec(ms)}. ${this.phase.textContent}`)
  }

  dispose() {
    cancelAnimationFrame(this.animation)
    this.controller.abort()
    this.gpu?.meter.dispose()
    this.ram.meter.dispose()
  }
}
