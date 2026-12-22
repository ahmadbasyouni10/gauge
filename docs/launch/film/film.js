// The film as a function of time. render.mjs moves the clock one frame at a time.
// Every number, token time and answer comes from desktop/demo/sample.json.
import { Meter } from '/meter.js'
import { logo } from '/logos.js'
import { gaugeMark } from '/icons.js'

const $ = id => document.getElementById(id)
const clamp = (x,a = 0,b = 1) => Math.max(a,Math.min(b,x))
const out = x => 1-(1-x)**4
const both = x => x < .5 ? 8*x**4 : 1-8*(1-x)**4
const ramp = (t,a,b,e = out) => e(clamp((t-a)/(b-a)))
const mix = (a,b,x) => a+(b-a)*x
const tick = '<svg viewBox="0 0 24 24"><path d="m4.5 12.5 5 5 10-11"/></svg>', cross = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>'
const data = await (await fetch('/demo/sample.json')).json()
await document.fonts.ready

// Headlines rise word by word out of their own line and leave together.
const lines = new Map()
for (const el of document.querySelectorAll('.say')) {
  const words = []
  for (const node of [...el.childNodes]) {
    if (node.nodeType !== 3) continue
    node.replaceWith(...node.textContent.split(/(\s+)/).filter(Boolean).map(word => {
      if (!word.trim()) return document.createTextNode(' ')
      const w = document.createElement('span'), s = document.createElement('span')
      w.className = 'w'; s.textContent = word; w.append(s); words.push(s)
      return w
    }))
  }
  lines.set(el.id,{el,words})
}
function say(id,t,from,to = 1e9) {
  const {el,words} = lines.get(id)
  el.style.visibility = t < from || t > to+.35 ? 'hidden' : ''
  const leave = ramp(t,to,to+.35,x => x*x)
  el.style.opacity = 1-leave
  el.style.transform = `translateY(${-26*leave}px)`
  words.forEach((w,i) => { w.style.transform = `translateY(${112*(1-ramp(t,from+i*.055,from+i*.055+.75))}%)` })
}
const fade = (el,x,y = 0) => { el.style.opacity = x; el.style.transform = y ? `translateY(${y*(1-x)}px)` : '' }
const section = (id,t,from,to) => { const on = t >= from && t < to; $(id).style.display = on ? '' : 'none'; return on }

// Scene times in seconds.
const at = {ask:0, card:3.3, race:10.4, bugs:20.6, window:29.4, end:43.4, stop:49}
export const duration = at.stop

// 1. The part, turned by the camera and filled by the readings.
const gpu = data.home.machine.gpus[0]
const fit = data.index.rows.find(row => row.setup.model.title === 'Qwen3.5 9B' && row.setup.model.quant === 'Q4_K_M').setup
const meter = new Meter(document.querySelector('#card .assembly'))
let level = ''
function card(t) {
  if (!section('card',t,at.card,at.race)) return
  const s = t-at.card
  const el = document.querySelector('#card .assembly'), seen = ramp(s,0,1.9,both)
  el.style.maskImage = `linear-gradient(100deg,#000 ${mix(-12,100,seen)}%,transparent ${mix(0,114,seen)}%)`
  meter.pose.yaw = meter.aim.yaw = meter.home.yaw = mix(1.25,.5,ramp(s,0,3.4))+.06*Math.sin(s*.7)
  meter.pose.pitch = meter.aim.pitch = meter.home.pitch = mix(.12,.42,ramp(s,0,3.4))
  const next = s < 1.1 ? 'empty' : s < 4 ? 'now' : 'fit'
  if (next !== level) {
    level = next
    if (next === 'empty') meter.update({used:0,total:gpu.total,sensor:null})
    if (next === 'now') meter.update({used:gpu.used,total:gpu.total,sensor:null},.16)
    if (next === 'fit') meter.update({used:gpu.used,total:gpu.total,add:fit.gpuNeeded,sensor:null},.2)
  }
  meter.paint()
  say('b1',s,.7,3.5); say('b2',s,3.9,6.6)
  const gib = n => (n/2**30).toFixed(1)
  ;['f1','f2','f3'].forEach((id,i) => fade($(id),ramp(s,1.3+i*.12,2+i*.12)*(1-ramp(s,6.6,6.95)),24))
  const x = ramp(s,4,5.1)
  $('use').textContent = gib(gpu.used+fit.gpuNeeded*x)+' GiB'
  $('usenote').textContent = s < 4 ? 'In use now' : `With ${fit.model.title}, estimated`
  el.style.opacity = 1-ramp(s,6.6,7)
}

// 2. Three recorded replies at the speed they were written.
const racers = [['Granite 4.0 350M','Q4_K_M'],['Qwen3.5 2B','Q4_K_M'],['Qwen3.5 9B','Q4_K_M']].map(([title,quant]) => {
  const row = data.board.rows.find(row => row.title === title && row.quant === quant)
  const run = row.speed.run, trace = data.traces[run.id]
  return {row, run, times:trace.tokenMs.map(ms => (ms-trace.tokenMs[0]+run.firstMs)/1000), checks:row.answers.checks.slice(0,3)}
})
$('lanes').innerHTML = racers.map((r,i) => `<div class="lane" style="top:${370+i*195}px"><div class="who">${logo(r.row.title,'l')}${r.row.title}</div>
  <div class="marks3">${r.checks.map(c => `<span class="mark ${c.passed ? 'ok' : 'no'}">${c.passed ? tick : cross}</span>`).join('')}</div>
  <div class="rate"><span></span><small>tokens/s</small></div><div class="ticks">${'<i></i>'.repeat(128)}</div></div>`).join('')
const lanes = [...document.querySelectorAll('.lane')].map((el,i) => ({...racers[i],el,ticks:[...el.querySelectorAll('.ticks i')],marks:[...el.querySelectorAll('.mark')],rate:el.querySelector('.rate')}))
function race(t) {
  if (!section('race',t,at.race,at.bugs)) return
  const s = t-at.race, go = 1.5, judged = 5
  say('c1',s,.1,4.3); say('c2',s,4.7,7); say('c3',s,7.4,9.8); say('c4',s,.9,9.8)
  const gone = ramp(s,9.8,10.15)
  lanes.forEach((lane,i) => {
    const show = ramp(s,.2+i*.1,.95+i*.1), focus = ramp(s,7.3,7.9)
    lane.el.style.opacity = show*(1-gone)*(i ? 1-.72*focus : 1)
    lane.el.style.transform = `translateY(${40*(1-show)}px)`
    let n = 0
    lane.ticks.forEach((el,k) => {
      const age = s-go-lane.times[k]
      if (age >= 0) n++
      const flash = age < 0 ? 0 : Math.exp(-age*5)
      el.style.background = age < 0 ? '#262624' : `color-mix(in srgb,#dfe6ff ${flash*100}%,${i ? '#4468ee' : '#7c98ff'})`
      el.style.transform = `scaleY(${1+.42*flash})`
    })
    const done = n === 128
    lane.rate.firstElementChild.textContent = done ? lane.run.decode.toFixed(1) : ''
    fade(lane.rate,done ? ramp(s,go+lane.times[127],go+lane.times[127]+.35) : 0,18)
    lane.marks.forEach((m,k) => {
      const x = ramp(s,judged+k*.32+i*.06,judged+k*.32+i*.06+.45)
      m.style.opacity = x; m.style.transform = `scale(${mix(1.7,1,x)})`
    })
  })
}

// 3. Eighty repair attempts. The camera starts on one of them.
const pairs = data.board.rows.flatMap(row => row.coding.map(c => ({row,c}))).sort((a,b) =>
  b.c.outcomes.filter(o => o.solved).length-a.c.outcomes.filter(o => o.solved).length)
const cells = []
$('grid').innerHTML = pairs.map(({row,c},y) => {
  const top = 270+y*84, order = [...c.outcomes].sort((a,b) => a.taskId.localeCompare(b.taskId) || a.round-b.round)
  return `<div class="pair" style="top:${top}px">${logo(row.title)}<span>${row.title} <small>${row.quant}</small></span><small style="margin-left:auto">${c.client.title}</small></div>${order.map((o,x) => {
    cells.push({solved:o.solved,x,y})
    return `<span class="cell" style="left:${730+x*100+Math.floor(x/2)*24}px;top:${top}px">${o.solved ? tick : cross}</span>`}).join('')}`
}).join('')
const cellEls = [...document.querySelectorAll('.cell')]
const fixes = cells.filter(c => c.solved).length
if (cells.length !== 80 || fixes !== 6) throw new Error('The headline no longer matches the study.')
function bugs(t) {
  if (!section('bugs',t,at.bugs,at.window)) return
  const s = t-at.bugs, pull = ramp(s,.5,3.6,both), zoom = Math.exp(mix(Math.log(7),0,pull))
  // Keep the first solved cell under the camera while it pulls back.
  const first = cellEls[cells.findIndex(c => c.solved)], cx = parseFloat(first.style.left)+29, cy = parseFloat(first.style.top)+29
  $('grid').style.transform = `translate(${mix(960,cx,pull)-cx*zoom}px,${mix(560,cy,pull)-cy*zoom}px) scale(${zoom})`
  $('grid').style.opacity = ramp(s,0,.4)*(1-ramp(s,8.3,8.7))
  say('d1',s,2.7,5); say('d2',s,5.4,8.2); say('d3',s,3.6,8.2)
  cellEls.forEach((el,i) => {
    const c = cells[i], start = c === cells.find(c => c.solved) ? .35 : 1.5+(c.x*8+c.y)*.032
    const x = ramp(s,start,start+.35)
    const last = ramp(s,5.4,6)
    el.style.background = c.solved ? `color-mix(in srgb,#23805a ${x*100}%,#20201f)` : `color-mix(in srgb,#2b2725 ${x*100}%,#20201f)`
    el.style.color = c.solved ? '#fff' : `rgb(245 139 118 / ${mix(.75,.3,last)})`
    el.firstElementChild.style.opacity = x
    el.firstElementChild.style.transform = `scale(${mix(.4,1,x)})`
    el.style.transform = `scale(${c.solved ? 1+.16*last : 1})`
  })
}

// 4. The app itself. The film presses the real buttons.
const dark = $('dark'), light = $('light')
const doc = f => f.contentDocument
const each = f => { f(dark); f(light) }
const press = (frame,test) => [...doc(frame).querySelectorAll('button')].find(test)?.click()
const tab = name => () => each(f => press(f,b => b.textContent.trim() === name && b.closest('main')))
const place = name => () => each(f => doc(f).querySelector(`#side [data-place=${name}]`).click())
let slide = 0
const model = () => each(f => {
  const pick = doc(f).querySelector('#preview-file'), option = [...pick.options].find(o => /^Qwen3.5 9B/.test(o.text))
  if (!option) throw new Error('The film needs Qwen3.5 9B in the model list.')
  pick.value = option.value; pick.dispatchEvent(new f.contentWindow.Event('change',{bubbles:true}))
})
// Seconds into the scene, where the cursor goes in window pixels, what it does.
const cues = [
  [0,[900,700],place('board')],
  [3,'Speed',tab('Speed')],
  [4.9,'Memory',tab('Memory')],
  [6.6,'#side [data-place=machine]',place('machine')],
  [6.7,null,model],
]
// The camera: seconds into the scene, how close, and the window pixel it looks at.
const shots = [[1.9,1,1038,560],[2.9,1.6,1038,560],[5.7,1.6,1038,560],[6.5,1,745,480],[7.1,1,745,480],[8.1,1.42,745,480],[11.1,1.42,745,480],[11.7,1,745,480]]
function look(s) {
  const next = shots.findIndex(k => k[0] > s), b = shots[next < 0 ? shots.length-1 : next], a = shots[next < 0 ? shots.length-1 : Math.max(0,next-1)]
  const x = b === a ? 1 : ramp(s,a[0],b[0],both), zoom = mix(a[1],b[1],x)
  const px = 269+1.08*mix(a[2],b[2],x), py = 172+1.08*mix(a[3],b[3],x), near = clamp((zoom-1)/.4)
  $('scrim').style.opacity = near
  $('camera').style.transform = `translate(${mix(px,960,near)-px*zoom}px,${mix(py,640,near)-py*zoom}px) scale(${zoom})`
}
const spots = []
const where = target => {
  if (Array.isArray(target)) return target
  const root = doc(dark), el = target.startsWith('#') ? root.querySelector(target) : [...root.querySelectorAll('main button')].find(b => b.textContent.trim() === target)
  const box = el.getBoundingClientRect()
  return [box.left+box.width*.6,box.top+box.height*.6]
}
const fired = new Set()
let cursor = [900,700]
function app(t) {
  if (!section('window',t,at.window-1.5,at.end)) return
  const s = t-at.window, shell = document.querySelector('.shell')
  look(s)
  const come = ramp(s,0,1.9), go = ramp(s,13.3,14,x => x**3)
  shell.style.opacity = ramp(s,0,.6)*(1-go)
  shell.style.transform = `translateY(${mix(420,0,come)}px) rotateX(${mix(38,0,come)}deg) scale(${mix(.8,1,come)-.05*go})`
  cues.forEach(([when,target,act],i) => {
    if (target && s > when-1 && !spots[i]) spots[i] = {from:cursor,to:where(target)}
    if (spots[i] && s <= when+.02 && s > when-1) {
      const x = ramp(s,when-.9,when-.12,both)
      cursor = [mix(spots[i].from[0],spots[i].to[0],x),mix(spots[i].from[1],spots[i].to[1],x)]
    }
    if (s >= when && !fired.has(i)) { fired.add(i); act() }
  })
  // Drag the real slider. The liquid follows it.
  if (s > 8 && s < 11.4) {
    const range = doc(dark).querySelector('#layers')
    if (range) {
      const box = range.getBoundingClientRect(), max = +range.max, x = s < 9.9 ? mix(1,.22,ramp(s,8.6,9.9,both)) : mix(.22,1,ramp(s,10.2,11.2,both))
      const spot = [box.left+11+(box.width-22)*x,box.top+box.height/2]
      const reach = ramp(s,8,8.55,both)
      cursor = reach < 1 ? [mix(slide ? slide[0] : (slide = cursor)[0],spot[0],reach),mix(slide[1],spot[1],reach)] : spot
      const value = String(Math.round(max*x))
      if (reach === 1 && range.value !== value) each(f => {
        const el = doc(f).querySelector('#layers')
        el.value = value; el.dispatchEvent(new (f.contentWindow.Event)('input',{bubbles:true}))
      })
    }
  }
  const wipe = ramp(s,11.7,12.9,both)
  if (wipe) doc(light).activeElement?.blur()
  if (wipe) doc(light).documentElement.setAttribute('data-theme','light')
  say('w1',s,1.2,6.1); say('w2',s,7,11.3); say('w3',s,11.8,13.2)
  light.style.clipPath = `circle(${wipe*1600}px at 1118px 22px)`
  if (s > 11.4) { slide ||= cursor; const x = ramp(s,11.4,11.75,both); if (!spots.last) spots.last = cursor; cursor = [mix(spots.last[0],1120,x),mix(spots.last[1],24,x)] }
  const down = [...cues.map(c => c[0]),11.72].some(w => Math.abs(s-w) < .09) || (s > 8.55 && s < 11.25)
  const c = $('cursor')
  c.style.opacity = ramp(s,1.2,1.6)*(1-ramp(s,12.8,13.1))
  c.style.transform = `translate(${269+cursor[0]*1.08}px,${172+cursor[1]*1.08}px) scale(${down ? .86 : 1})`
}

// 5. The name.
$('logo').innerHTML = gaugeMark.map(d => `<path d="${d}" fill="#8ba4ff" stroke="none"/>`).join('')
function end(t) {
  if (!section('end',t,at.end,1e9)) return
  const s = t-at.end, x = ramp(s,.1,.9)
  $('logo').style.opacity = x; $('logo').style.transform = `scale(${mix(.7,1,x)}) rotate(${mix(-24,0,x)}deg)`
  say('e1',s,.25); say('e2',s,.8); say('e3',s,1.5)
}
function ask(t) {
  if (!section('ask',t,0,at.card+.4)) return
  say('q1',t,.35,3); say('q2',t,.95,3)
}

export function frame(t) {
  ask(t); card(t); race(t); bugs(t); app(t); end(t)
  $('fade').style.opacity = Math.max(1-ramp(t,0,.3,x => x),ramp(t,at.stop-.6,at.stop,x => x))
}
window.film = {frame,duration,at}
