export const defaults = {mass: 1.25, gravity: 2, damping: 4.2, tension: 1.1, momentum: 2.15} as const
export type Tuning = Record<keyof typeof defaults, number>
export const ranges = {
  mass: [0.6, 1.6, 0.05],
  gravity: [1.4, 3.6, 0.1],
  damping: [4, 6, 0.1],
  tension: [0, 3, 0.05],
  momentum: [0, 3, 0.05],
} as const

type Settings = Partial<Tuning> & {budget?: number, reduced?: boolean}
type Options = Settings & {
  fill?: number
  cells?: number
  floor?: (x: number) => number
  roof?: (x: number) => number
}
export interface Drop {
  x: number
  y: number
  vx: number
  vy: number
  r: number
  alpha: number
  age: number
  lip: number
  origin: number
  mouth: number
  stage: number
  neck: number
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
const ticks = 240

// A ridge in the floor (or dip in the roof) would split the liquid into separate pools.
function checkProfile(edge: Float64Array, direction: number) {
  let rising = false
  for (let i = 1; i < edge.length; i++) {
    const slope = (edge[i]! - edge[i-1]!)*direction
    if (slope > 0) rising = true
    if (rising && slope < 0) throw new RangeError('Vessel needs one connected waterline')
  }
}

/** Cell centres run left to right. Heights are fractions of the bounding box above its bottom. */
export class Vessel {
  readonly levels: Float64Array
  readonly drops: Drop[] = []
  private readonly floor: Float64Array
  private readonly roof: Float64Array
  private readonly rest: Float64Array
  private readonly seam: Float64Array
  private readonly pressure: Float64Array
  private readonly flow: Float64Array
  private readonly drive: Float64Array
  private readonly tuning: Tuning = {...defaults}
  private capacity = 0
  private request = 0
  private budget = 1
  private reduced = false
  private moving = false
  private elapsed = 0
  private spray = 0

  constructor(options: Options = {}) {
    const cells = options.cells ?? 72
    const n = Number.isFinite(cells) ? clamp(Math.round(cells), 8, 144) : 72
    this.levels = new Float64Array(n)
    this.rest = new Float64Array(n)
    this.seam = new Float64Array(n)
    this.floor = new Float64Array(n)
    this.roof = new Float64Array(n)
    this.pressure = new Float64Array(n)
    this.flow = new Float64Array(n-1)
    this.drive = new Float64Array(n-1)
    for (let i = 0; i < n; i++) {
      const x = (i+.5)/n
      const bottom = options.floor?.(x) ?? 0
      const top = options.roof?.(x) ?? 1
      if (!(0 <= bottom && bottom < top && top <= 1)) throw new RangeError('Invalid vessel cross-section')
      this.floor[i] = bottom
      this.roof[i] = top
      this.capacity += top - bottom
    }
    checkProfile(this.floor, 1)
    checkProfile(this.roof, -1)
    for (let i = 0; i < n-1; i++) {
      const x = (i+1)/n
      const front = (x-.77)/.16
      this.drive[i] = 4*x*(1-x) * (.6 + Math.exp(-front*front))
    }
    this.tune(options)
    this.reset(options.fill ?? 0)
  }

  get fill() { return this.request }
  get overflow() { return Math.max(0, this.request - this.budget) }
  get active() { return this.moving || this.drops.length > 0 }

  tune(options: Settings) {
    for (const key of Object.keys(defaults) as (keyof Tuning)[]) {
      const v = options[key]
      const [min,max] = ranges[key]
      if (v !== undefined && Number.isFinite(v)) this.tuning[key] = clamp(v, min, max)
    }
    const old = this.budget
    if (options.budget !== undefined && Number.isFinite(options.budget)) this.budget = clamp(options.budget, 0, 1)
    this.reduced = options.reduced ?? this.reduced
    if (this.reduced || old !== this.budget) this.reset(this.request)
  }

  reset(fill: number, budget = this.budget) {
    if (Number.isFinite(budget)) this.budget = clamp(budget, 0, 1)
    if (Number.isFinite(fill)) this.request = Math.max(0, fill)
    this.project(this.rest, Math.min(this.request, this.budget))
    this.settle()
    this.drops.length = 0
    this.elapsed = this.spray = 0
  }

  /** Change the reserve and byte count in one drag event, preserving motion across CPU-only. */
  set(fill: number, impulse = fill - this.request, budget = this.budget) {
    if (!Number.isFinite(fill)) return
    fill = Math.max(0, fill)
    if (fill === this.request && budget === this.budget && !impulse) return
    if (this.reduced) return this.reset(fill, budget)
    const previous = this.overflow
    const retained = Math.min(this.request, this.budget)
    if (Number.isFinite(budget)) this.budget = clamp(budget, 0, 1)
    this.request = fill
    const volume = Math.min(fill, this.budget)
    if (volume !== retained) {
      this.project(this.rest, volume)
      if (this.moving && volume > 0 && volume < 1) this.project(this.levels, volume)
      else this.settle()
    }
    if (!this.overflow) this.spray = 0
    if (this.overflow < previous) {
      for (const d of this.drops) d.neck = Math.min(d.neck, .14)
    }
    if (!Number.isFinite(impulse) || impulse === 0) return
    if (this.overflow > previous) this.spill(this.overflow - previous, previous === 0, impulse)
    if (volume <= 0 || volume >= 1) return
    const kick = clamp(impulse, -1, 1) * this.tuning.momentum / this.tuning.mass
    if (!kick) return
    let peak = 0
    for (let i = 0; i < this.flow.length; i++) {
      const weight = this.drive[kick > 0 ? i : this.flow.length-1-i]!
      this.flow[i] = this.flow[i]! + kick*weight
      peak = Math.max(peak, Math.abs(this.flow[i]!))
    }
    if (peak > .65) {
      for (let i = 0; i < this.flow.length; i++) this.flow[i] = this.flow[i]! * .65/peak
    }
    this.moving = true
  }

  /** Displace liquid away from a bursting bubble without changing the amount. */
  disturb(x: number, force: number) {
    if (this.reduced || !Number.isFinite(x) || !(force > 0) || !this.request || !this.budget) return
    const i = clamp(Math.floor(x*this.levels.length),1,this.flow.length-1)
    const kick = Math.min(.14, force / this.tuning.mass)
    this.flow[i-1] = clamp(this.flow[i-1]! - kick,-.65,.65)
    this.flow[i] = clamp(this.flow[i]! + kick,-.65,.65)
    this.moving = true
  }

  /** Boundary of the existing allocation, in the same coordinates as levels.
   * Both layers follow the wave in proportion to their retained volumes. A
   * bevel can squeeze one layer out of a column, so redistribute that area
   * under the moving surface. The returned storage is reused on each draw.
   */
  baseline(fraction: number) {
    const {seam, levels, rest} = this
    const volume = Math.min(this.request, this.budget)
    if (!(fraction > 0)) return undefined
    if (fraction >= volume) return levels
    const share = fraction/volume
    if (this.capacity === levels.length) {
      for (let i = 0; i < levels.length; i++) seam[i] = share*levels[i]!
    } else {
      for (let i = 0; i < levels.length; i++) seam[i] = share*(levels[i]! - rest[i]!)
      this.project(seam, fraction, levels)
    }
    return seam
  }

  // Position a stationary budget mark on the flat part of a beveled tank.
  restingHeight(volume: number) {
    const fraction = clamp(volume,0,1)
    if (this.capacity === this.levels.length) return fraction
    const surface = new Float64Array(this.levels.length)
    this.project(surface, fraction)
    return surface[Math.floor(surface.length/2)]!
  }

  // Solve for the common vertical shift after clipping against the bevels.
  private project(surface: Float64Array, fraction: number, ceiling = this.roof) {
    if (fraction === 0) return surface.set(this.floor)
    if (fraction === 1) return surface.set(ceiling)
    if (surface === this.rest) {
      surface.fill(fraction)
      if (this.capacity === surface.length) return
    }
    const target = fraction * this.capacity
    let low = -1, high = 1
    for (let j = 0; j < 54; j++) {
      const shift = (low+high)/2
      let area = 0
      for (let i = 0; i < surface.length; i++) {
        area += clamp(surface[i]! + shift, this.floor[i]!, ceiling[i]!) - this.floor[i]!
      }
      if (area < target) low = shift
      else high = shift
    }
    for (let i = 0; i < surface.length; i++) {
      surface[i] = clamp(surface[i]! + high, this.floor[i]!, ceiling[i]!)
    }
  }

  step(seconds: number): boolean {
    if (!this.active || !(seconds > 0 && seconds <= .2)) return this.active
    this.elapsed += seconds * ticks
    const {mass, gravity, damping, tension} = this.tuning
    const n = this.levels.length
    const capillary = tension * (n/72)**2
    // Limit the fastest capillary mode to .75 cells of travel per substep.
    const parts = Math.ceil(n * Math.sqrt((gravity+4*capillary)/mass) / (.75*ticks))
    const dt = 1/(parts*ticks)
    const drag = Math.exp(-damping*dt)
    while (this.active && this.elapsed >= 1-1e-9) {
      this.elapsed--
      for (let j = 0; j < parts && this.moving; j++) {
        this.advance(dt*n, gravity, capillary, mass, drag)
      }
      if (this.drops.length) this.fall(1/ticks, 3*gravity)
    }
    if (!this.active) this.elapsed = 0
    return this.active
  }

  private advance(scale: number, gravity: number, tension: number, mass: number, drag: number) {
    const {levels, rest, pressure, floor, roof, flow} = this
    let peak = 0
    let left = levels[0]! - rest[0]!
    let middle = left
    for (let i = 0; i < levels.length; i++) {
      const right = i < flow.length ? levels[i+1]! - rest[i+1]! : middle
      pressure[i] = gravity*levels[i]! + tension*(2*middle - left - right)
      peak = Math.max(peak, Math.abs(middle))
      left = middle
      middle = right
    }
    // Closed ends. Each face may use half of either neighbour's water or space.
    // This keeps both transfers conservative when both sides flow into one cell.
    const viscosity = Math.min(.2, .12*scale*(levels.length/72))
    let incoming = 0, previous = 0
    for (let i = 0; i < flow.length; i++) {
      // Neighboring fluid drags a narrow jet with it. Damp short ripples faster.
      const shear = previous + (flow[i+1] ?? 0) - 2*flow[i]!
      previous = flow[i]!
      const flux = drag*(previous + viscosity*shear + scale*(pressure[i]! - pressure[i+1]!)/mass)
      const toLeft = Math.min(roof[i]! - levels[i]!, levels[i+1]! - floor[i+1]!)
      const toRight = Math.min(levels[i]! - floor[i]!, roof[i+1]! - levels[i+1]!)
      const outgoing = clamp(scale*flux, -.5*toLeft, .5*toRight)
      flow[i] = outgoing/scale
      peak = Math.max(peak, Math.abs(flow[i]!))
      levels[i] = levels[i]! + (incoming - outgoing)
      incoming = outgoing
    }
    levels[flow.length] = levels[flow.length]! + incoming
    if (peak < .0005) this.settle()
  }

  private settle() {
    this.levels.set(this.rest)
    this.flow.fill(0)
    this.moving = false
  }

  private lip(sign: number) {
    const i = sign > 0 ? this.levels.length-1 : 0
    // Extrapolate half a cell to the cut corner of the case.
    const rim = this.roof[i]! + .5*(this.roof[i]! - this.roof[i-sign]!)
    return clamp(this.levels[i]!, this.floor[i]!, rim)
  }

  private spill(extra: number, crossing: boolean, impulse: number) {
    const sign = Math.sign(impulse)
    // Successive inputs feed the same stream. Only its tip can shed a drop.
    for (const d of this.drops) {
      if (d.neck <= 0 || sign*d.vx <= 0) continue
      d.mouth = Math.min(.033, d.mouth + .052*extra)
      if (!d.stage) d.r = Math.min(.024, d.r + .032*extra)
      return
    }
    this.spray += extra
    if (!crossing && this.spray < .018) return
    const power = Math.min(1, Math.abs(impulse)*3 + this.spray*4)
    this.spray = 0
    const lip = this.lip(sign)
    const g = 3*this.tuning.gravity
    if (this.drops.length >= 12) this.drops.shift()
    this.drops.push({
      x: sign > 0 ? 1 : 0, y: lip, lip, origin: lip, age: 0, alpha: 1,
      vx: sign*(.155 + .035*power), vy: Math.sqrt(g)*(.038 + .04*power),
      r: .015 + .009*power, mouth: .022 + .011*power, stage: 0, neck: .36,
    })
  }

  private fall(dt: number, g: number) {
    for (let i = this.drops.length-1; i >= 0; i--) {
      const drop = this.drops[i]!
      drop.age += dt
      // Let the sheet clear the wall. A free tip keeps more outward speed
      // than the attached thread, with drag limiting travel to the gutter.
      const sign = Math.sign(drop.vx)
      if (drop.age > .1 + 1e-9) {
        const margin = .047 - (sign > 0 ? drop.x-1 : -drop.x)
        const drag = Math.max(drop.neck ? 8 : 0, Math.abs(drop.vx)/margin)
        drop.vx *= Math.exp(-drag*dt)
      }
      drop.x += dt*drop.vx
      drop.y += dt*(drop.vy - .5*g*dt)
      drop.vy -= dt*g
      if (drop.vy < 0) drop.alpha = clamp((drop.y+.1)*4, 0, 1)
      if (!drop.alpha) { this.drops.splice(i, 1); continue }
      if (!drop.neck) continue
      const surface = this.lip(sign)
      if (surface < drop.lip - .02) drop.neck = Math.min(drop.neck,.14)
      if (drop.neck > .14) drop.lip = Math.max(drop.lip,surface)
      drop.neck = Math.max(0, drop.neck - dt)
      // Pinch off the heavy tip first. Surface tension slows the smaller
      // remnant, which starts at the same point and can part once more.
      if (drop.neck && drop.r > .011 && drop.origin-drop.y >= .10+.085*drop.stage && this.drops.length < 12) {
        this.drops.push({...drop, r:drop.r*.54, vx:drop.vx*.32, vy:drop.vy*.62, stage:drop.stage+1})
        drop.neck = 0
      }
    }
  }
}
