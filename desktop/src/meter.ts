import { bevel, type Shape } from './chassis.js'
import { copper } from './copper.js'
import { Vessel, type Drop, type Tuning } from './fluid.js'
import type { Adapter } from './types.js'

const clamp = (x: number) => Math.max(0, Math.min(1, x))
const ratio = (x: number | null, total: number | null) =>
  total && x !== null && x >= 0 && x <= total ? x/total : null

export interface Reading {
  total: number | null
  used: number | null
  add?: number
  reserve?: number
  free?: number | null
  sensor?: Pick<Adapter, 'temperature' | 'thermalLimit' | 'fan'> | null
}

export function warmth(sensor: Reading['sensor']): number {
  if (sensor?.temperature == null) return 0
  const limit = sensor.thermalLimit
  if (!limit) return .5*clamp((sensor.temperature - 55)/35)
  return clamp(1 - (limit - sensor.temperature)/Math.min(limit/2, 40)) ** .78
}

function waterline(ctx: CanvasRenderingContext2D, heights: Float64Array) {
  const {width: w, height: h} = ctx.canvas
  const dx = w/heights.length
  let high = 0
  ctx.beginPath()
  ctx.moveTo(0, h*(1-heights[0]!))
  for (let i = 0; i < heights.length; i++) {
    high = Math.max(high, heights[i]!)
    ctx.lineTo((i+.5)*dx, h*(1-heights[i]!))
  }
  ctx.lineTo(w, h*(1-heights[heights.length-1]!))
  return high
}

// The gradient fallback uses the very same heights and upper clip as WebGL.
function flat(ctx: CanvasRenderingContext2D, heights: Float64Array, heat: number, base?: Float64Array) {
  const {width: w, height: h} = ctx.canvas
  ctx.clearRect(0, 0, w, h)
  const high = waterline(ctx, heights)
  ctx.strokeStyle = '#ffce87'
  ctx.lineWidth = Math.max(2, h/100)
  ctx.stroke()
  ctx.lineTo(w,h)
  ctx.lineTo(0,h)
  ctx.closePath()
  const fill = ctx.createLinearGradient(0,h*(1-high),0,h)
  fill.addColorStop(0, `rgba(255, ${173 - heat*90}, 68, .82)`)
  fill.addColorStop(.28, `rgba(249, ${126 - heat*67}, 29, .58)`)
  fill.addColorStop(1, `rgba(${184 + heat*71}, 70, 10, .47)`)
  ctx.fillStyle = fill
  ctx.fill()
  if (base) {
    ctx.save()
    ctx.clip()
    waterline(ctx, base)
    if (base !== heights) {
      ctx.strokeStyle = 'rgba(255, 206, 135, .68)'
      ctx.lineWidth = 1
      ctx.stroke()
    }
    ctx.lineTo(w,h)
    ctx.lineTo(0,h)
    ctx.closePath()
    ctx.fillStyle = 'rgba(20, 22, 23, .32)'
    ctx.fill()
    ctx.restore()
  }
}

// A wet lip feeds a broad sheet that narrows as it falls. As the crest
// recedes, trim the quadratic from its source, leaving the tip in flight.
function splash(ctx: CanvasRenderingContext2D, d: Drop, w: number, h: number) {
  const x = w*d.x, y = h*(1-d.y)
  const angle = Math.atan2(d.vx*w,d.vy*h)
  const r = Math.max(.7, d.r*h)
  const streak = r*(1 + .22*Math.hypot(d.vx*w/h,d.vy))
  const neck = Math.min(1,d.neck/.14)
  ctx.globalAlpha = d.alpha
  if (neck) {
    const lipX = d.vx > 0 ? w : 0
    const lipY = h*(1-d.lip)
    const reach = Math.abs(x-lipX), fall = y-lipY
    const width = Math.max(1,d.mouth*h)
    const startX = reach - (reach+.8*width)*neck*neck
    const startY = fall*(1-neck)**2
    const bend = fall*(1-neck)
    const shoulder = width*neck
    const tip = r*.62
    ctx.save()
    ctx.translate(lipX,lipY)
    ctx.scale(d.vx > 0 ? 1 : -1,1)
    ctx.beginPath()
    ctx.moveTo(startX,startY-shoulder*.8)
    ctx.quadraticCurveTo(reach+tip,bend-shoulder,reach+tip,fall)
    ctx.lineTo(reach-tip,fall)
    ctx.quadraticCurveTo(reach-tip,bend+shoulder,startX,startY+shoulder)
    ctx.closePath()
    const copper = ctx.createLinearGradient(0,0,Math.max(1,reach+tip),0)
    copper.addColorStop(0,'#ff9f45')
    copper.addColorStop(.58,'#a64d14')
    copper.addColorStop(.9,'#ff9f45')
    copper.addColorStop(1,'#ffce87')
    ctx.fillStyle = copper
    ctx.fill()
    ctx.beginPath()
    ctx.moveTo(startX,startY-shoulder*.8)
    ctx.quadraticCurveTo(reach+tip,bend-shoulder,reach+tip,fall)
    ctx.strokeStyle = '#ffce87'
    ctx.lineWidth = Math.max(.7,h/150)*Math.min(1,neck*3)
    ctx.stroke()
    ctx.restore()
  }
  ctx.save()
  ctx.translate(x,y)
  ctx.rotate(angle)
  ctx.scale(r*Math.sqrt(r/streak),streak)
  const ink = ctx.createRadialGradient(-.3,-.28,.06,0,0,1)
  ink.addColorStop(0,'#ffce87')
  ink.addColorStop(.56,'#ff9f45')
  ink.addColorStop(.9,'#a64d14')
  ink.addColorStop(1,'#ffce87')
  ctx.fillStyle = ink
  ctx.beginPath()
  ctx.arc(0,0,1,0,2*Math.PI)
  ctx.fill()
  ctx.restore()
}

type Bubble = {x: number, y: number, r: number, speed: number}

export class Meter {
  private readonly rotor: SVGGElement[]
  private readonly chamber: HTMLElement
  private canvas: HTMLCanvasElement
  private readonly spray: CanvasRenderingContext2D | null
  private readonly vessel: Vessel
  private readonly motion = matchMedia('(prefers-reduced-motion: reduce)')
  private readonly observer: ResizeObserver
  private renderer?: ReturnType<typeof copper>
  private plain?: CanvasRenderingContext2D | null
  private fan = 0
  private angle = 0
  private heat = 0
  private base = 0
  private mark?: number
  private bubbles: Bubble[] = []
  private emission = 0
  private drawnSpray = false
  private frame = 0
  private last = 0
  private valid = false
  private paused = false
  private disposed = false

  constructor(private element: HTMLElement, tuning?: Tuning) {
    const shape = element.dataset.shape as Shape
    this.rotor = [...element.querySelectorAll<SVGGElement>('.rotor')]
    this.chamber = element.querySelector('.chamber')!
    this.canvas = element.querySelector<HTMLCanvasElement>('.medium')!
    // Keep the sparse overlay on the CPU. On D3D11 the first accelerated
    // paths stalled the slider for >130 ms. The vessel itself stays on WebGL.
    this.spray = element.querySelector<HTMLCanvasElement>('.spray')!.getContext('2d', {willReadFrequently:true})
    this.vessel = new Vessel({...bevel(shape), ...tuning, reduced: this.motion.matches})
    this.observer = new ResizeObserver(this.resize)
    this.observer.observe(this.chamber)
    this.motion.addEventListener('change', this.accessibility)
    document.addEventListener('visibilitychange', this.visibility)
    this.resize()
  }

  private resize = () => {
    if (this.disposed) return
    const {width, height} = this.chamber.getBoundingClientRect()
    if (!width || !height) return
    const scale = Math.min(2, window.devicePixelRatio || 1, 1536/width)
    const w = Math.max(1, Math.round(width*scale)), h = Math.max(1, Math.round(height*scale))
    if (this.canvas.width === w && this.canvas.height === h && (this.renderer || this.plain)) return
    this.canvas.width = w
    this.canvas.height = h
    if (this.spray) {
      this.spray.canvas.width = Math.round(w*1.5)
      this.spray.canvas.height = Math.round(h*1.75)
    }
    if (!this.renderer && !this.plain) {
      if (!this.motion.matches) this.renderer = copper(this.canvas, this.fallback, () => this.paint(0))
      if (!this.renderer) this.fallback()
    }
    this.paint(0)
  }

  private fallback = () => {
    if (this.disposed) return
    this.renderer?.dispose()
    this.renderer = undefined
    // A canvas that obtained a lost GL context cannot switch to a 2D one.
    const next = this.canvas.cloneNode() as HTMLCanvasElement
    this.canvas.replaceWith(next)
    this.canvas = next
    this.canvas.dataset.renderer = '2d'
    this.plain = this.canvas.getContext('2d')
    this.paint(0)
  }

  private accessibility = () => {
    this.vessel.tune({reduced: this.motion.matches})
    this.clearSpray()
    this.paint(0)
    this.animate()
  }

  private visibility = () => {
    this.last = 0
    this.animate()
  }

  tune(tuning: Tuning) { this.vessel.tune(tuning) }

  private clearSpray() {
    this.emission = 0
    this.bubbles.length = 0
    const ctx = this.spray
    if (ctx && this.drawnSpray) ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
    this.drawnSpray = false
  }

  limit(fraction?: number) {
    if (this.mark === fraction) return
    this.mark = fraction
    if (fraction === undefined) this.chamber.style.removeProperty('--budget-mark')
    else this.chamber.style.setProperty('--budget-mark',100*this.vessel.restingHeight(fraction)+'%')
  }

  pause(value: boolean) {
    if (this.paused === value) return
    this.paused = value
    this.last = 0
    this.animate()
  }

  update(reading: Reading, impulse?: number) {
    const {used, total, sensor, add, reserve = 0} = reading
    const fraction = ratio(used, total)
    this.heat = warmth(sensor)
    if (this.paused || !this.heat || fraction === null) this.clearSpray()
    this.fan = sensor?.fan == null || !this.rotor.length ? 0 : clamp(sensor.fan/100)
    this.element.dataset.warm = String(this.heat > .4)
    this.element.dataset.fan = String(sensor?.fan ?? '')
    this.chamber.setAttribute('visibility', fraction === null ? 'hidden' : 'visible')
    if (fraction === null || total == null || used == null) {
      this.valid = false
      this.vessel.reset(0)
      this.animate()
      return
    }
    this.base = add === undefined ? 0 : fraction
    // Reserve only unoccupied space. Sum whole byte counts before dividing
    // so a model that fits exactly never launches a roundoff spill.
    const room = total - used
    const available = reading.free != null && reading.free >= 0 ? Math.min(room, reading.free) : room
    const budget = add === undefined ? 1 : (used + Math.max(0, available - reserve))/total
    const final = (used + (add ?? 0))/total
    const delta = final - this.vessel.fill
    if (!this.valid || this.paused) this.vessel.reset(final, budget)
    else this.vessel.set(final, impulse ?? Math.max(-.12, Math.min(.12, delta)), budget)
    this.valid = true
    this.paint(0)
    this.animate()
  }

  private animate() {
    const running = !this.disposed && !this.paused && !document.hidden && !this.motion.matches &&
      (this.fan > 0 || (this.valid && (this.vessel.active || this.heat > 0 || this.bubbles.length > 0)))
    if (running && !this.frame) this.frame = requestAnimationFrame(this.tick)
    if (!running) {
      if (this.frame) cancelAnimationFrame(this.frame)
      this.frame = this.last = 0
    }
  }

  private tick = (now: number) => {
    this.frame = 0
    const dt = this.last ? Math.min(.05, (now-this.last)/1000) : 0
    this.last = now
    if (this.fan > 0) {
      // Relative fan speed only. The driver provides a duty percentage, not RPM.
      this.angle = (this.angle + 240*this.fan*dt) % 360
      for (const node of this.rotor) node.setAttribute('transform', `rotate(${this.angle})`)
    }
    const changed = this.vessel.active
    if (changed) this.vessel.step(dt)
    const rotate = !!this.renderer && this.fan > 0
    if (changed || rotate || this.heat || this.bubbles.length) this.paint(dt, changed || rotate)
    this.animate()
  }

  private paint(dt: number, changed = true) {
    if (!this.valid || this.disposed) return
    if (changed) {
      const base = this.vessel.baseline(this.base)
      if (this.renderer) this.renderer.draw(this.vessel.levels, this.heat, base, this.angle)
      else if (this.plain) flat(this.plain, this.vessel.levels, this.heat, base)
    }
    if (!this.spray) return
    const ctx = this.spray
    const w = this.canvas.width, h = this.canvas.height
    if (this.drawnSpray) ctx.clearRect(0,0,ctx.canvas.width,ctx.canvas.height)
    this.drawnSpray = false
    if (this.motion.matches) return
    this.emission += dt*this.heat*(6+80*this.heat)
    while (this.emission >= 1) {
      this.emission--
      this.bubbles.push({x:.04+Math.random()*.84, y:0, speed:.25+Math.random()*.63,
        r:(.004 + Math.random()*.014)*(.5+this.heat)})
    }
    if (!this.vessel.drops.length && !this.bubbles.length) return
    this.drawnSpray = true
    ctx.save()
    ctx.translate(.25*w, .5*h)
    // Keep the emerging thread behind the heavy tip until they part.
    const drops = this.vessel.drops
    for (let i = drops.length-1; i >= 0; i--) splash(ctx,drops[i]!,w,h)
    ctx.lineWidth = Math.max(.8,h/220)
    ctx.strokeStyle = '#ffce87'
    for (let i = this.bubbles.length-1; i >= 0; i--) {
      const b = this.bubbles[i]!
      b.y += b.speed*dt
      const surface = this.vessel.levels[Math.floor(this.vessel.levels.length*b.x)]!
      if (b.y + b.r > surface) {
        this.bubbles.splice(i,1)
        if (surface > .035 && this.heat > .25) this.vessel.disturb(b.x, b.r*this.heat*3)
        continue
      }
      const x = b.x*w, y = (1-b.y)*h, radius = b.r*h
      ctx.globalAlpha = Math.min(.86,b.y*9)
      const film = ctx.createRadialGradient(x,y-.12*radius,0,x,y,radius)
      film.addColorStop(0,'rgba(166,77,20,.06)')
      film.addColorStop(.6,'rgba(166,77,20,.22)')
      film.addColorStop(1,'rgba(255,206,135,.55)')
      ctx.fillStyle = film
      ctx.beginPath()
      ctx.arc(x,y,radius,0,Math.PI*2)
      ctx.fill()
      ctx.beginPath()
      ctx.arc(x,y,radius*.78,Math.PI*1.08,Math.PI*1.52)
      ctx.stroke()
    }
    ctx.restore()
  }

  dispose() {
    this.disposed = true
    this.animate()
    this.observer.disconnect()
    this.motion.removeEventListener('change', this.accessibility)
    document.removeEventListener('visibilitychange', this.visibility)
    this.renderer?.dispose()
  }
}
