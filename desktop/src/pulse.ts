import { mainGpu } from './live.js'
import type { Machine } from './types.js'

export interface Beat { at: number, use: number | null }
const span = 60_000
const beats: Beat[] = []
const listeners = new Set<() => void>()

/** Every reading the app takes lands here, so a graph never starts empty twice. */
export function remember(m: Machine) {
  const gpu = m.unavailable ? undefined : mainGpu(m)
  if (beats.length && m.at <= beats.at(-1)!.at) return
  beats.push({at:m.at,use:gpu?.utilization ?? null})
  while (beats.length > 2 && beats[1]!.at < m.at-span) beats.shift()
  for (const draw of listeners) draw()
}

/** A minute of GPU use. It glides for a moment after each reading, then rests,
 *  so watching the graph doesn't become the load it shows. */
export class Trend {
  private frame = 0
  private from = 0
  private began = 0
  private readonly motion = matchMedia('(prefers-reduced-motion: reduce)')
  private readonly observer = new ResizeObserver(() => this.draw())
  private readonly theme = new MutationObserver(() => this.draw())

  constructor(private canvas: HTMLCanvasElement, private small = false) {
    this.observer.observe(canvas)
    this.theme.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']})
    listeners.add(this.next)
    this.next()
  }

  private next = () => {
    const last = beats.at(-1)?.at ?? 0
    const before = beats.at(-2)?.at ?? last
    this.from = this.motion.matches || last-before > 6000 ? last : before
    this.began = performance.now()
    if (!this.frame) this.tick(this.began)
  }

  private tick = (now: number) => {
    const last = beats.at(-1)?.at ?? 0
    const p = Math.min(1,Math.max(0,(now-this.began)/700))
    this.draw(this.from+(last-this.from)*(1-(1-p)**3))
    this.frame = p < 1 && this.from !== last && !document.hidden ? requestAnimationFrame(this.tick) : 0
  }

  private draw(end = beats.at(-1)?.at ?? 0) {
    const {width,height} = this.canvas.getBoundingClientRect()
    const g = this.canvas.getContext('2d')
    if (!width || !height || !g) return
    const scale = Math.min(2,devicePixelRatio || 1)
    const [w,h] = [Math.round(width*scale),Math.round(height*scale)]
    if (this.canvas.width !== w || this.canvas.height !== h) Object.assign(this.canvas,{width:w,height:h})
    g.setTransform(scale,0,0,scale,0,0)
    g.clearRect(0,0,width,height)
    const style = getComputedStyle(this.canvas)
    const color = (name: string) => style.getPropertyValue(name).trim()
    const [line,grid,label] = [color('--accent'),color('--line'),color('--muted')]
    const left = this.small ? 1 : 32, base = this.small ? height-1.5 : height-20, top = this.small ? 2 : 8
    const right = width-(this.small ? 2 : 8)
    const x = (at: number) => right-(right-left)*(end-at)/span
    const y = (use: number) => base-(base-top)*use/100
    if (!this.small) {
      g.font = '11px Inter, sans-serif'
      g.fillStyle = label
      g.strokeStyle = grid
      g.textBaseline = 'middle'
      for (const mark of [0,50,100]) {
        g.beginPath(); g.moveTo(left,y(mark)); g.lineTo(right,y(mark)); g.stroke()
        g.textAlign = 'right'
        g.fillText(String(mark),left-8,y(mark))
      }
      g.textBaseline = 'alphabetic'
      g.textAlign = 'left'; g.fillText('1 min ago',left,height-3)
      g.textAlign = 'right'; g.fillText('Now',right,height-3)
    }
    g.save()
    g.beginPath(); g.rect(left,0,right-left+6,height); g.clip()
    const runs: [number,number][][] = []
    let open: [number,number][] | undefined
    for (const {at,use} of beats) {
      if (use === null) { open = undefined; continue }
      if (!open) runs.push(open = [])
      open.push([x(at),y(use)])
    }
    const fade = g.createLinearGradient(0,top,0,base)
    fade.addColorStop(0,line+'40')
    fade.addColorStop(1,line+'00')
    for (const points of runs) {
      const [first,last] = [points[0]!,points.at(-1)!]
      g.beginPath()
      points.forEach(([px,py],i) => {
        if (!i) return g.moveTo(px,py)
        const [qx,qy] = points[i-1]!
        const mid = (qx+px)/2
        g.bezierCurveTo(mid,qy,mid,py,px,py)
      })
      g.lineWidth = this.small ? 1.4 : 1.8
      g.lineJoin = g.lineCap = 'round'
      g.strokeStyle = line
      g.stroke()
      g.lineTo(last[0],base); g.lineTo(first[0],base); g.closePath()
      g.fillStyle = fade
      g.fill()
    }
    g.restore()
    const now = beats.at(-1)
    if (!this.small && now?.use != null) {
      g.beginPath(); g.arc(Math.min(right,x(now.at)),y(now.use),3.5,0,7)
      g.fillStyle = line; g.fill()
    }
  }

  dispose() {
    listeners.delete(this.next)
    this.observer.disconnect()
    this.theme.disconnect()
    cancelAnimationFrame(this.frame)
  }
}
