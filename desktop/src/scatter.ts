import { esc, number } from './format.js'
import { logo } from './logos.js'

export interface Mark { id: string, run: string, title: string, quant: string, speed: number, memory: number, measured: boolean, right: number, asked: number }

const gib = 1024**3
const steps = [1,2,5,10,20,50,100,200,500,1000,2000]
const reach = 17

/** The ranking beside it holds the same numbers as text. */
export function plane() {
  return '<div class="plane" aria-hidden="true"></div>'
}

/** One arc for every question. Lit arcs were answered right. */
function ring(right: number, asked: number) {
  const r = 16, whole = 2*Math.PI*r
  if (!asked) return ''
  const gap = asked > 1 ? 3 : 0, arc = whole/asked-gap
  return `<svg viewBox="-19 -19 38 38">${Array.from({length:asked},(_,i) =>
    `<circle r="${r}" ${i < right ? 'data-on' : ''} stroke-dasharray="${arc.toFixed(2)} ${(whole-arc).toFixed(2)}" transform="rotate(${-90+360*i/asked})"/>`).join('')}</svg>`
}

/** Ticks a person would pick, about four of them. */
function scale(top: number) {
  const step = [.25,.5,1,2,4,8,16,32,64].find(s => top/s <= 5) ?? top/4
  return Array.from({length:Math.floor(top/step)+1},(_,i) => i*step)
}

interface Point { x: number, y: number }
const apart = (a: Point, b: Point) => Math.hypot(a.x-b.x,a.y-b.y)

/** A logo sits on its own point when it covers nobody else's. Otherwise it stands beside
 *  the point, which keeps a dot, and never lands on another logo or another dot. */
function seat(points: Point[], width: number, height: number) {
  const seats: (Point | undefined)[] = points.map((p,i) => points.every((q,j) => i === j || apart(p,q) >= 2*reach+2) ? p : undefined)
  points.forEach((p,i) => {
    if (seats[i]) return
    let best = p, cost = Infinity
    for (let away = reach+6; away <= 130; away += 6) for (let turn = 0; turn < 24; turn++) {
      const angle = -Math.PI/2+turn*Math.PI/12
      const spot = {x:p.x+away*Math.cos(angle),y:p.y+away*Math.sin(angle)}
      if (spot.x < reach || spot.x > width-reach || spot.y < reach || spot.y > height-reach) continue
      const hits = seats.reduce((n,s) => n+(s ? Math.max(0,2*reach+2-apart(s,spot)) : 0),0) +
        points.reduce((n,q) => n+Math.max(0,reach+5-apart(q,spot)),0)
      const now = away+40*hits
      if (now < cost) { cost = now; best = spot }
    }
    seats[i] = best
  })
  return seats as Point[]
}

export function place(host: HTMLElement, marks: Mark[], capacity: number | null, pool: string) {
  const {width,height} = host.getBoundingClientRect()
  if (!width || !height) return
  const box = {left:36, right:8, top:22, bottom:36}
  const [w,h] = [width-box.left-box.right,height-box.top-box.bottom]
  const speeds = marks.map(m => m.speed)
  const low = Math.min(...speeds)*.78, high = Math.max(...speeds)*1.25
  const most = Math.max(...marks.map(m => m.memory))/gib
  const limit = capacity ? capacity/gib : Infinity
  // The card's edge belongs in the picture when the models come anywhere near it.
  const near = limit <= most*1.7
  const top = near ? limit : most*1.15
  const x = (v: number) => w*Math.log(v/low)/Math.log(high/low)
  const y = (v: number) => h-h*v/top
  const at = marks.map(m => ({x:x(m.speed),y:y(m.memory/gib)}))
  const seats = seat(at,w,h)
  const moved = seats.map((s,i) => apart(s,at[i]!) > 1)
  const first = !host.querySelector('.node')
  const line = (path: string, kind = '') => `<path class="${kind}" d="${path}"/>`
  host.innerHTML = `<svg class="grid" width="${width}" height="${height}"><g transform="translate(${box.left} ${box.top})">
      ${scale(top).map(v => line(`M0 ${y(v)}H${w}`)+`<text x="-10" y="${y(v)+4}" text-anchor="end">${number(v)}</text>`).join('')}
      ${steps.filter(v => v > low && v < high).map(v => line(`M${x(v)} 0V${h}`)+`<text x="${x(v)}" y="${h+18}" text-anchor="middle">${v}</text>`).join('')}
      ${near ? line(`M0 0H${w}`,'edge')+`<text class="edge" x="${w}" y="-8" text-anchor="end">All of the ${pool}</text>` : capacity ? `<text x="${w}" y="-8" text-anchor="end">${number(Math.round(limit))} GiB of ${pool} in total</text>` : ''}
      <text x="-26" y="-8">GiB</text><text x="${w}" y="${h+33}" text-anchor="end">Tokens a second</text>
      ${seats.map((s,i) => moved[i] ? `<g data-file="${esc(marks[i]!.id)}">${line(`M${at[i]!.x} ${at[i]!.y}L${s.x} ${s.y}`,'tether')}<circle cx="${at[i]!.x}" cy="${at[i]!.y}" r="3"/></g>` : '').join('')}
    </g></svg>${marks.map((m,i) => `<button class="node" tabindex="-1" data-action="record" data-id="${esc(m.run)}" data-file="${esc(m.id)}" data-measured="${m.measured}" ${first ? 'data-new' : ''}
      style="left:${(box.left+seats[i]!.x).toFixed(1)}px;top:${(box.top+seats[i]!.y).toFixed(1)}px;--at:${i}">${ring(m.right,m.asked)}${logo(m.title)}</button>`).join('')}`
  return moved.some(Boolean)
}
