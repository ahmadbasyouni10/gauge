import { Vessel, type Tuning } from './fluid.js'
import { Solid, type Bubble, type Pose, type Shape } from './solid.js'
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
  sensor?: Pick<Adapter, 'temperature' | 'thermalLimit' | 'fan'> & {utilization?: number | null} | null
}

export function warmth(sensor: Reading['sensor']): number {
  if (sensor?.temperature == null) return 0
  const limit = sensor.thermalLimit
  if (!limit) return .5*clamp((sensor.temperature - 55)/35)
  return clamp(1 - (limit - sensor.temperature)/Math.min(limit/2, 40)) ** .78
}

export function assembly(shape: Shape, id = 'liquid'): string {
  return `<div class="assembly" data-shape="${shape}" data-level="unknown" id="${id}" aria-hidden="true"><canvas></canvas></div>`
}

export const rest: Record<Shape,Pose> = {card:{yaw:.56,pitch:.4}, chip:{yaw:.5,pitch:.42}, dimm:{yaw:.5,pitch:.4}}

/** A part filled to the measured level. The height is memory in use, bubbles are
 *  GPU use, glowing slots are heat and the fans follow the fan reading. Nothing
 *  moves without a reading or a hand behind it, and a still scene costs nothing. */
export class Meter {
  private readonly canvas: HTMLCanvasElement
  private readonly solid: Solid
  private readonly vessel: Vessel
  private readonly motion = matchMedia('(prefers-reduced-motion: reduce)')
  private readonly observer: ResizeObserver
  private readonly theme: MutationObserver
  private readonly home: Pose
  private readonly pose: Pose
  private readonly aim: Pose
  private fan = 0
  private angle = 0
  private heat = 0
  private glow = 0
  private work = 0
  private base = 0
  private mark?: number
  private bubbles: Bubble[] = []
  private emission = 0
  private frame = 0
  private last = 0
  private valid = false
  private paused = false
  private disposed = false

  constructor(private element: HTMLElement, tuning?: Tuning) {
    const shape = element.dataset.shape as Shape
    this.canvas = element.querySelector('canvas')!
    this.solid = new Solid(this.canvas,shape)
    this.home = rest[shape]
    this.pose = {...this.home}
    this.aim = {...this.home}
    this.vessel = new Vessel({...tuning, reduced:this.motion.matches})
    this.observer = new ResizeObserver(this.resize)
    this.observer.observe(this.canvas)
    this.theme = new MutationObserver(() => { this.solid.theme(); this.paint() })
    this.theme.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']})
    this.motion.addEventListener('change', this.accessibility)
    document.addEventListener('visibilitychange', this.visibility)
    element.addEventListener('pointermove', this.tilt)
    element.addEventListener('pointerleave', this.level)
    this.resize()
  }

  private resize = () => { if (!this.disposed && this.solid.resize()) this.paint() }

  private accessibility = () => {
    this.vessel.tune({reduced:this.motion.matches})
    this.bubbles.length = 0
    this.level()
    if (this.motion.matches) { Object.assign(this.pose,this.home); this.glow = this.heat }
    this.paint()
    this.animate()
  }

  private visibility = () => {
    this.last = 0
    this.animate()
  }

  private tilt = (e: PointerEvent) => {
    if (this.motion.matches || e.pointerType === 'touch') return
    const box = this.element.getBoundingClientRect()
    const x = (e.clientX-box.left)/box.width, y = (e.clientY-box.top)/box.height
    this.aim.yaw = this.home.yaw+(x-.5)*.5
    this.aim.pitch = this.home.pitch+(.5-y)*.34
    // A quick hand across the glass drags the surface with it.
    if (this.valid && !this.paused && Math.abs(e.movementX) > 3) this.vessel.disturb(clamp(x),Math.min(.05,Math.abs(e.movementX)*.002))
    this.animate()
  }

  private level = () => {
    Object.assign(this.aim,this.home)
    this.animate()
  }

  tune(tuning: Tuning) { this.vessel.tune(tuning) }

  /** Draw the line the model has to stay under. */
  limit(fraction?: number) {
    if (this.mark === fraction) return
    this.mark = fraction
    if (fraction === undefined) delete this.element.dataset.limit
    else this.element.dataset.limit = fraction.toFixed(4)
    this.paint()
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
    this.work = sensor?.utilization == null ? 0 : clamp((sensor.utilization-10)/90)
    // Heat eases between live readings. A seek or a lost sensor has nothing to ease from.
    if (this.motion.matches || this.paused || sensor?.temperature == null) this.glow = this.heat
    this.fan = sensor?.fan == null || this.element.dataset.shape !== 'card' ? 0 : clamp(sensor.fan/100)
    this.element.dataset.warm = String(this.heat > .4)
    this.element.dataset.fan = String(sensor?.fan ?? '')
    if (this.paused || fraction === null || sensor?.utilization == null) this.bubbles.length = 0
    if (fraction === null || total == null || used == null) {
      this.valid = false
      this.element.dataset.level = 'unknown'
      this.vessel.reset(0)
      this.paint()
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
    this.element.dataset.level = final.toFixed(4)
    if (!this.valid || this.paused) this.vessel.reset(final, budget)
    else this.vessel.set(final, impulse ?? Math.max(-.12, Math.min(.12, delta)), budget)
    this.valid = true
    this.paint()
    this.animate()
  }

  private get turning() {
    return Math.abs(this.aim.yaw-this.pose.yaw)+Math.abs(this.aim.pitch-this.pose.pitch) > .001
  }

  private animate() {
    const alive = this.fan > 0 || Math.abs(this.heat-this.glow) > .004 ||
      (this.valid && (this.vessel.active || this.work > 0 || this.bubbles.length > 0))
    const running = !this.disposed && !document.hidden && !this.motion.matches && (this.turning || (!this.paused && alive))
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
    const ease = 1-Math.exp(-dt*7)
    if (this.turning) {
      this.pose.yaw += (this.aim.yaw-this.pose.yaw)*ease
      this.pose.pitch += (this.aim.pitch-this.pose.pitch)*ease
    } else Object.assign(this.pose,this.aim)
    if (!this.paused) {
      // Relative fan speed only. The driver provides a duty percentage, not RPM.
      this.angle = (this.angle + 900*this.fan*dt) % 360
      this.glow += (this.heat-this.glow)*(1-Math.exp(-dt*1.6))
      if (this.vessel.active) this.vessel.step(dt)
      if (this.valid) this.boil(dt)
    }
    this.paint()
    this.animate()
  }

  private boil(dt: number) {
    this.emission += dt*this.work*44
    while (this.emission >= 1) {
      this.emission--
      if (this.bubbles.length < 90) this.bubbles.push({x:.04+Math.random()*.92, y:0, z:Math.random(),
        speed:(.2+Math.random()*.4)*(.6+this.work), r:.006+Math.random()*.018})
    }
    const {levels} = this.vessel
    this.bubbles = this.bubbles.filter(b => {
      b.y += b.speed*dt
      if (b.y+b.r < levels[Math.min(levels.length-1,Math.floor(levels.length*b.x))]!) return true
      if (this.vessel.fill > .035) this.vessel.disturb(b.x,b.r*this.work*1.6)
      return false
    })
  }

  private paint() {
    if (this.disposed || !this.canvas.width) return
    this.solid.draw({levels:this.vessel.levels, base:this.valid ? this.vessel.baseline(this.base) : undefined,
      drops:this.vessel.drops, bubbles:this.bubbles, heat:this.glow, angle:this.angle, visible:this.valid,
      mark:this.mark}, this.pose)
  }

  dispose() {
    this.disposed = true
    this.animate()
    this.observer.disconnect()
    this.theme.disconnect()
    this.motion.removeEventListener('change', this.accessibility)
    document.removeEventListener('visibilitychange', this.visibility)
  }
}
