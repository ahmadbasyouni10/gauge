import type { Drop } from './fluid.js'

export type Shape = 'card' | 'chip' | 'dimm'
type P3 = [number, number, number]
/** Width, height and depth of the glass, with room around it for the rest of the part. */
export const bodies = {
  card: {w:320,h:132,d:46,room:[396,226]},
  chip: {w:176,h:150,d:30,room:[290,240]},
  dimm: {w:320,h:104,d:18,room:[372,186]},
} as const

export interface Bubble { x: number, y: number, z: number, r: number, speed: number }
export interface Pose { yaw: number, pitch: number }
export interface Scene {
  levels: Float64Array
  base?: Float64Array
  drops: Drop[]
  bubbles: Bubble[]
  heat: number
  angle: number
  visible: boolean
  mark?: number
}
const names = {
  ink:'--part-ink', soft:'--part-soft', face:'--part-face', top:'--part-top', side:'--part-side', well:'--part-well',
  blade:'--part-blade', gold:'--part-gold', shade:'--part-shade', near:'--liquid-near', far:'--liquid-far',
  crest:'--liquid-crest', held:'--liquid-held', fault:'--fault',
} as const

/** One computer part in orthographic 3D. Each flat side is an affine transform
 *  of the canvas, so its line work stays sharp at any size and tilt. */
export class Solid {
  private readonly g: CanvasRenderingContext2D
  private colors!: Record<keyof typeof names, string>
  private scale = 1
  private k = 1
  private cy = 1
  private sy = 0
  private cp = 1
  private sp = 0

  constructor(private canvas: HTMLCanvasElement, private shape: Shape) {
    // Filling polygons on the CPU leaves the graphics card to the model.
    this.g = canvas.getContext('2d',{willReadFrequently:true})!
    this.theme()
  }

  theme() {
    const style = getComputedStyle(this.canvas)
    this.colors = Object.fromEntries(Object.entries(names).map(([k,v]) => [k,style.getPropertyValue(v).trim() || '#888'])) as typeof this.colors
  }

  resize() {
    const {width,height} = this.canvas.getBoundingClientRect()
    if (!width || !height) return false
    this.scale = Math.min(2,devicePixelRatio || 1,1400/width)
    const [w,h] = [Math.max(1,Math.round(width*this.scale)),Math.max(1,Math.round(height*this.scale))]
    if (this.canvas.width !== w) this.canvas.width = w
    if (this.canvas.height !== h) this.canvas.height = h
    const [rw,rh] = bodies[this.shape].room
    this.k = Math.min(width/rw,height/rh)
    return true
  }

  private project([x,y,z]: P3): [number,number] {
    const {w,h,d} = bodies[this.shape]
    x -= w/2; y -= h/2; z -= d/2
    const [X,Z] = [x*this.cy+z*this.sy,z*this.cy-x*this.sy]
    return [this.canvas.width/this.scale/2+X*this.k,this.canvas.height/this.scale/2+(y*this.cp-Z*this.sp)*this.k]
  }

  private flat() { this.g.setTransform(this.scale,0,0,this.scale,0,0) }

  private path(points: P3[]) {
    this.flat()
    this.g.beginPath()
    points.forEach((p,i) => { const [x,y] = this.project(p); if (i) this.g.lineTo(x,y); else this.g.moveTo(x,y) })
  }

  private poly(points: P3[], fill?: string | CanvasGradient, stroke?: string, width = 1) {
    this.path(points)
    this.g.closePath()
    if (fill) { this.g.fillStyle = fill; this.g.fill() }
    if (stroke) { this.g.strokeStyle = stroke; this.g.lineWidth = width; this.g.stroke() }
  }

  private line(points: P3[], stroke: string, width = 1) {
    this.path(points)
    this.g.strokeStyle = stroke
    this.g.lineWidth = width
    this.g.stroke()
  }

  /** Draw in the face's own units until the next flat(). */
  private front(z = 0) {
    const [ox,oy] = this.project([0,0,z]), [ax,ay] = this.project([1,0,z]), [bx,by] = this.project([0,1,z]), s = this.scale
    this.g.setTransform((ax-ox)*s,(ay-oy)*s,(bx-ox)*s,(by-oy)*s,ox*s,oy*s)
  }

  draw(scene: Scene, pose: Pose) {
    const {g,colors:c} = this
    const {w,h,d} = bodies[this.shape]
    this.cy = Math.cos(pose.yaw); this.sy = Math.sin(pose.yaw)
    this.cp = Math.cos(pose.pitch); this.sp = Math.sin(pose.pitch)
    g.setTransform(1,0,0,1,0,0)
    g.clearRect(0,0,this.canvas.width,this.canvas.height)
    g.lineJoin = g.lineCap = 'round'
    this.flat()
    const [fx,fy] = this.project([w/2+8,h+26,d/2]), reach = w*.48*this.k
    const shadow = g.createRadialGradient(0,0,0,0,0,reach)
    shadow.addColorStop(0,c.shade); shadow.addColorStop(1,'transparent')
    g.save(); g.translate(fx,fy); g.scale(1,.16); g.fillStyle = shadow; g.fillRect(-reach,-reach,2*reach,2*reach); g.restore()
    this[`${this.shape}Back`](c)
    this.poly([[0,0,d],[w,0,d],[w,h,d],[0,h,d]],c.side,c.soft,.8)
    if (scene.visible) this.liquid(scene)
    this.top(scene.heat)
    this.poly([[w,0,0],[w,0,d],[w,h,d],[w,h,0]],undefined,c.ink,1.1)
    this[`${this.shape}Face`](c,scene)
    if (scene.visible && scene.mark !== undefined) {
      const y = h*(1-scene.mark)
      this.g.setLineDash([5,4])
      this.line([[0,y,0],[w,y,0],[w,y,d]],c.fault,1.6)
      this.g.setLineDash([])
    }
    if (scene.drops.length) this.spill(scene.drops)
  }

  private liquid({levels,base,bubbles}: Scene) {
    const {g,colors:c} = this
    const {w,h,d} = bodies[this.shape], n = levels.length
    const crest = levels.reduce((a,b) => Math.max(a,b),0)
    if (crest < .002) return
    const x = (i: number) => w*i/(n-1), y = (i: number, from = levels) => h*(1-Math.min(1,from[i]!))
    const near: P3[] = [], far: P3[] = []
    for (let i = 0; i < n; i++) {
      near.push([x(i),y(i),0])
      // The back edge follows a moment later, which reads as depth.
      far.push([x(i),y(Math.max(0,i-4)),d])
    }
    this.poly([...near,...far.slice().reverse()],c.crest)
    this.poly([near.at(-1)!,far.at(-1)!,[w,h,d],[w,h,0]],c.far)
    const [,high] = this.project([0,h*(1-crest),0]), [,low] = this.project([w,h,0])
    const body = g.createLinearGradient(0,high,0,Math.max(high+1,low))
    body.addColorStop(0,c.near); body.addColorStop(1,c.far)
    this.poly([...near,[w,h,0],[0,h,0]],body)
    if (base) {
      const seam: P3[] = Array.from(base,(_,i) => [x(i),y(i,base),0])
      const end = seam.at(-1)!
      this.poly([[w,end[1],0],[w,end[1],d],[w,h,d],[w,h,0]],c.held)
      this.poly([...seam,[w,h,0],[0,h,0]],c.held)
      if (base !== levels) this.line(seam,c.crest,1)
    }
    this.line(near,c.crest,1.7)
    g.strokeStyle = g.fillStyle = c.crest
    g.lineWidth = .8*this.k
    for (const b of bubbles) {
      const [bx,by] = this.project([b.x*w,h*(1-b.y),b.z*d*.4])
      g.beginPath(); g.arc(bx,by,b.r*h*this.k,0,7)
      g.globalAlpha = .7; g.stroke()
      g.globalAlpha = .18; g.fill()
    }
    g.globalAlpha = 1
  }

  /** Slots across the top edge. They redden from the middle out as the part heats. */
  private top(heat: number) {
    const {colors:c} = this
    const {w,d} = bodies[this.shape]
    this.poly([[0,0,0],[w,0,0],[w,0,d],[0,0,d]],c.top)
    for (let x = 9; x < w-4; x += 5.2) {
      this.line([[x,0,3],[x,0,d-3]],c.soft,.9)
      if (heat < .02) continue
      const near = Math.exp(-(((x-w/2)/(w*.36))**2))
      this.line([[x,0,3],[x,0,d-3]],`rgba(255,${Math.round(150-95*heat)},${Math.round(60-30*heat)},${(heat*near).toFixed(3)})`,1.6)
    }
    this.line([[0,0,d],[w,0,d],[w,0,0]],c.ink,1.1)
  }

  private cardBack(c: typeof this.colors) {
    const {w,h,d} = bodies.card, z = d-8
    this.poly([[0,h-6,z],[w-26,h-6,z],[w-26,h+3,z],[0,h+3,z]],c.side,c.soft,.8)
    for (const [a,b] of [[52,92],[97,212]] as const) {
      this.poly([[a,h+3,z],[b,h+3,z],[b,h+13,z],[a,h+13,z]],c.gold)
      for (let x = a+3; x < b; x += 4) this.line([[x,h+4,z],[x,h+12,z]],c.side,.7*this.k)
    }
    this.poly([[-7,-14,-2],[-3,-14,-2],[-3,h+16,-2],[-7,h+16,-2]],c.top,c.ink)
    this.poly([[-7,-14,-2],[-3,-14,-2],[-3,-14,d+2],[-7,-14,d+2]],c.face,c.ink)
  }

  private cardFace(c: typeof this.colors, scene: Scene) {
    const {g} = this
    const {w,h,d} = bodies.card, r = 54, fans = [84,232]
    for (let y = 16; y < h-14; y += 7) this.line([[w,y,8],[w,y,d-8]],c.soft)
    // The blades sit behind the shroud, so they shift against it as the card tilts.
    fans.forEach((x,i) => this.rotor(x,h/2,r,scene.heat,scene.angle*(i ? -1 : 1),c))
    this.front()
    this.outline(w,h,14)
    for (const x of fans) { g.moveTo(x+r,h/2); g.arc(x,h/2,r,0,7,true) }
    g.fillStyle = c.face; g.fill('evenodd')
    g.strokeStyle = c.ink; g.lineWidth = 1.5; g.stroke()
    g.strokeStyle = c.soft; g.lineWidth = .9
    g.beginPath()
    for (const y of [(v: number) => v,(v: number) => h-v]) {
      g.moveTo(126,y(8)); g.lineTo(158,y(40)); g.lineTo(190,y(8))
      g.moveTo(138,y(8)); g.lineTo(158,y(28)); g.lineTo(178,y(8))
      g.moveTo(8,y(34)); g.lineTo(34,y(8)); g.moveTo(w-8,y(34)); g.lineTo(w-34,y(8))
    }
    g.moveTo(158,46); g.lineTo(158,h-46); g.stroke()
    for (const [x,y] of [[11,11],[w-20,11],[11,h-11],[w-20,h-11]] as const) { g.beginPath(); g.arc(x,y,2.6,0,7); g.stroke() }
    this.sheen(w,h)
  }

  private rotor(x: number, y: number, r: number, heat: number, angle: number, c: typeof this.colors) {
    const {g} = this
    g.save()
    this.front(); g.beginPath(); g.arc(x,y,r,0,7); g.clip()
    this.front(12)
    g.fillStyle = c.well; g.fillRect(x-r-30,y-r-30,2*r+60,2*r+60)
    if (heat > .02) {
      const glow = g.createRadialGradient(x,y,6,x,y,r)
      glow.addColorStop(0,`rgba(255,120,40,${(.42*heat).toFixed(3)})`); glow.addColorStop(1,'rgba(255,90,30,0)')
      g.fillStyle = glow; g.fillRect(x-r,y-r,2*r,2*r)
    }
    g.translate(x,y); g.rotate(angle*Math.PI/180)
    g.lineWidth = .9; g.strokeStyle = c.ink; g.fillStyle = c.blade
    for (let i = 0; i < 11; i++) {
      g.rotate(Math.PI*2/11)
      g.beginPath(); g.moveTo(-4,-13)
      g.quadraticCurveTo(-21,-28,-10,-r+3); g.quadraticCurveTo(2,-r-1,11,-r+5); g.quadraticCurveTo(-5,-30,2,-14)
      g.closePath(); g.fill(); g.stroke()
    }
    g.beginPath(); g.arc(0,0,15,0,7); g.fillStyle = c.top; g.fill(); g.stroke()
    g.rotate(-angle*Math.PI/180)
    g.beginPath(); g.lineWidth = 2
    for (const [i,tall] of [[-6,6],[-2,11],[2,8],[6,13]] as const) { g.moveTo(i,6); g.lineTo(i,6-tall) }
    g.stroke()
    g.restore()
    this.front()
    g.strokeStyle = c.ink; g.lineWidth = 1.4; g.beginPath(); g.arc(x,y,r,0,7); g.stroke()
    g.strokeStyle = c.soft; g.lineWidth = .7; g.beginPath(); g.arc(x,y,r+3.5,0,7); g.stroke()
  }

  private chipBack(c: typeof this.colors) {
    const {w,h,d} = bodies.chip, e = 26
    this.poly([[-e,-e,d],[w+e,-e,d],[w+e,h+e,d],[-e,h+e,d]],c.top,c.ink,1.2)
    this.poly([[w+e,-e,d],[w+e,-e,d+6],[w+e,h+e,d+6],[w+e,h+e,d]],c.side,c.ink,1)
    for (let x = -18; x < w+18; x += 9) for (const y of [-e+4,h+e-10]) this.poly([[x,y,d],[x+5,y,d],[x+5,y+6,d],[x,y+6,d]],c.gold)
    for (let y = -10; y < h+10; y += 9) for (const x of [-e+4,w+e-10]) this.poly([[x,y,d],[x+6,y,d],[x+6,y+5,d],[x,y+5,d]],c.gold)
  }

  private chipFace(c: typeof this.colors, {heat}: Scene) {
    const {g} = this
    const {w,h} = bodies.chip
    this.front()
    this.outline(w,h,8)
    g.fillStyle = c.face; g.fill(); g.strokeStyle = c.ink; g.lineWidth = 1.5; g.stroke()
    if (heat > .02) {
      const glow = g.createRadialGradient(w/2,h/2,6,w/2,h/2,h*.6)
      glow.addColorStop(0,`rgba(255,110,40,${(.4*heat).toFixed(3)})`); glow.addColorStop(1,'rgba(255,90,30,0)')
      g.fillStyle = glow; g.fillRect(0,0,w,h)
    }
    g.strokeStyle = c.soft; g.lineWidth = .9
    g.strokeRect(14,14,w-28,h-28)
    g.beginPath()
    // Eight cores and a shared strip, the way a die photo reads from afar.
    for (let i = 0; i < 8; i++) g.rect(24+(i%4)*33,24+Math.floor(i/4)*33,28,28)
    g.rect(24,94,w-48,14); g.rect(24,114,60,12); g.rect(92,114,w-116,12)
    g.stroke()
    this.sheen(w,h)
  }

  private dimmBack(c: typeof this.colors) {
    const {w,h,d} = bodies.dimm, z = d-5
    this.poly([[-10,-8,z],[w+10,-8,z],[w+10,h+16,z],[-10,h+16,z]],c.side,c.ink)
    for (const [a,b] of [[0,176],[188,w]] as const) {
      this.poly([[a,h+6,z],[b,h+6,z],[b,h+16,z],[a,h+16,z]],c.gold)
      for (let x = a+4; x < b; x += 5) this.line([[x,h+7,z],[x,h+15,z]],c.side,.7*this.k)
    }
  }

  private dimmFace(c: typeof this.colors) {
    const {g} = this
    const {w,h} = bodies.dimm
    this.front()
    this.outline(w,h,6)
    g.fillStyle = c.face; g.fill(); g.strokeStyle = c.ink; g.lineWidth = 1.5; g.stroke()
    g.strokeStyle = c.soft; g.lineWidth = .9
    g.beginPath()
    for (let i = 0; i < 8; i++) {
      const x = 12+37*i+(i > 3 ? 4 : 0)
      g.rect(x,18,29,h-36)
      g.moveTo(x+5,26); g.arc(x+5,26,1.6,0,7)
    }
    g.moveTo(158.5,8); g.lineTo(158.5,h-8)
    g.stroke()
    this.sheen(w,h)
  }

  private outline(w: number, h: number, cut: number) {
    const {g} = this
    g.beginPath(); g.moveTo(8,0); g.lineTo(w-cut,0); g.lineTo(w,cut); g.lineTo(w,h-cut); g.lineTo(w-cut,h)
    g.lineTo(8,h); g.lineTo(0,h-8); g.lineTo(0,8); g.closePath()
  }

  private sheen(w: number, h: number) {
    const light = this.g.createLinearGradient(0,0,w,h)
    light.addColorStop(.1,'rgba(255,255,255,.07)'); light.addColorStop(.42,'rgba(255,255,255,0)')
    this.g.fillStyle = light
    this.g.fillRect(0,0,w,h)
  }

  // A wet lip feeds a sheet that narrows as it falls. As the crest recedes,
  // trim the curve from its source and leave the heavy tip in flight.
  private spill(drops: Drop[]) {
    const {g,colors:c} = this
    const {w,h,d} = bodies[this.shape]
    this.front(d/2)
    for (let i = drops.length-1; i >= 0; i--) {
      const drop = drops[i]!, x = w*drop.x, y = h*(1-drop.y)
      const r = Math.max(1,drop.r*h*1.25), streak = r*(1+.22*Math.hypot(drop.vx*w/h,drop.vy)), neck = Math.min(1,drop.neck/.14)
      g.globalAlpha = drop.alpha
      g.fillStyle = c.near
      g.strokeStyle = c.crest
      if (neck) {
        const right = drop.vx > 0, lipX = right ? w : 0, lipY = h*(1-drop.lip)
        const reach = Math.abs(x-lipX), fall = y-lipY, width = Math.max(1,drop.mouth*h*1.25)
        const [startX,startY,bend] = [reach-(reach+.8*width)*neck*neck,fall*(1-neck)**2,fall*(1-neck)]
        const shoulder = width*neck, tip = r*.62
        g.save(); g.translate(lipX,lipY); g.scale(right ? 1 : -1,1)
        g.beginPath(); g.moveTo(startX,startY-shoulder*.8)
        g.quadraticCurveTo(reach+tip,bend-shoulder,reach+tip,fall); g.lineTo(reach-tip,fall)
        g.quadraticCurveTo(reach-tip,bend+shoulder,startX,startY+shoulder); g.closePath(); g.fill()
        g.beginPath(); g.moveTo(startX,startY-shoulder*.8); g.quadraticCurveTo(reach+tip,bend-shoulder,reach+tip,fall)
        g.lineWidth = Math.min(1,neck*3); g.stroke()
        g.restore()
      }
      g.save(); g.translate(x,y); g.rotate(Math.atan2(drop.vx*w,drop.vy*h)); g.scale(r*Math.sqrt(r/streak),streak)
      g.beginPath(); g.arc(0,0,1,0,7); g.fill()
      g.lineWidth = 1/r; g.stroke()
      g.restore()
    }
    g.globalAlpha = 1
  }
}
