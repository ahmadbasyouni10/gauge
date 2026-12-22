import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Vessel, defaults, ranges } from '../dist/fluid.js'
import { Meter } from '../dist/meter.js'
import { Solid, bodies } from '../dist/solid.js'
import { capacity, memory } from '../dist/split.js'

const bevel = {
  floor: x => Math.max(0, (x*554-515)/254),
  roof: x => 1-Math.max(0, (x*554-512)/254),
}
const close = (a, b) => assert(Math.abs(a-b) < 1e-12, `${a} != ${b}`)
const tilt = v => v.levels.at(-1) - v.levels[0]

function checkVolume(v, shape = {}) {
  let used = 0, capacity = 0
  for (const [i, level] of v.levels.entries()) {
    const x = (i+.5)/v.levels.length
    const low = shape.floor?.(x) ?? 0
    const high = shape.roof?.(x) ?? 1
    assert(level >= low-1e-14 && level <= high+1e-14)
    used += level-low
    capacity += high-low
  }
  close(used/capacity, Math.min(v.fill, shape.budget ?? 1))
}

// Capture both boundaries at the renderer input, with no canvas or frame clock.
function preview() {
  const meter = Object.assign(Object.create(Meter.prototype), {
    vessel: new Vessel(), element: {dataset:{}}, motion: {matches:false}, canvas: {width:1},
    pose: {yaw:.5,pitch:.4}, bubbles: [], animate() {},
    solid: {draw(scene) {
      const {levels,base,visible} = meter.scene = scene
      if (!visible) return assert(!base && levels.every(level => level === 0))
      let existing = 0, model = 0
      for (let i = 0; i < levels.length; i++) {
        const lower = base?.[i] ?? 0
        assert(0 <= lower && lower <= levels[i] && levels[i] <= 1)
        existing += lower
        model += levels[i] - lower
      }
      close(existing/levels.length, meter.expected.fraction)
      close(model/levels.length, meter.expected.addition)
    }},
  })
  return {
    meter,
    read(data, impulse) {
      meter.expected = capacity(data)
      meter.update({sensor:null, ...data}, impulse)
    },
    step(frames) {
      for (let i = 0; i < frames; i++) {
        meter.vessel.step(1/60)
        meter.paint()
      }
    },
  }
}

// Record what the real drawing puts on its canvas. Colors keep their names.
function drawing(shape) {
  const fills = [], strokes = [], mirrors = []
  const gradient = {addColorStop() {}}
  let path = []
  const g = new Proxy({
    clearRect() { fills.length = strokes.length = mirrors.length = 0 },
    beginPath() { path = [] },
    moveTo(x,y) { path.push([x,y]) },
    lineTo(x,y) { path.push([x,y]) },
    quadraticCurveTo(cx,cy,x,y) { path.push([x,y]) },
    fill() { fills.push({style:this.fillStyle,path}) },
    stroke() { strokes.push({style:this.strokeStyle,path}) },
    scale(x,y) { if (y === 1) mirrors.push(x) },
    createLinearGradient: () => gradient, createRadialGradient: () => gradient,
  },{get: (o,key) => key in o ? o[key] : () => {}})
  const solid = Object.assign(Object.create(Solid.prototype),{g, shape, scale:1, k:1,
    canvas:{width:400,height:230}, colors:new Proxy({},{get: (_,name) => name})})
  const {w,h} = bodies[shape]
  return {
    solid, strokes, mirrors,
    at: (x,level) => solid.project([w*x,h*(1-level),0]),
    liquid: () => fills.filter(f => f.style === gradient).map(f => f.path),
    held: () => fills.filter(f => f.style === 'held').map(f => f.path),
    spray: () => fills.filter(f => f.style === 'near').map(f => f.path),
  }
}

test('the recorded split preserves both bands through a sweep, keyboard jumps and reversals', () => {
  const h = JSON.parse(readFileSync(new URL('recorded-splits.json',import.meta.url),'utf8'))
  const ram = preview(), gpu = preview()
  const points = h.projection.points
  const max = points.length-1
  let last = 0
  function move(to, frames) {
    const data = memory(h,points[to])
    const delta = (to-last)/max
    ram.read(data.ram, -delta)
    gpu.read(data.gpu, delta)
    ram.step(frames)
    gpu.step(frames)
    last = to
  }
  move(0,0)
  for (let i = 1; i <= max; i++) move(i,1)
  // Three frames after the drag, a fixed seam showed 5.27 GiB for 0.375 GiB.
  move(max,3)
  assert(Math.abs(tilt(ram.meter.vessel)) > .2)
  move(max,240)
  move(1,21)
  move(0,4)
  move(max,18)
  move(3,2)
  move(max,240)
  for (const {meter} of [ram,gpu]) assert(!meter.vessel.active)
})

test('a depleted reserve keeps its baseline and a reversal keeps the falling spray', () => {
  const {meter,read,step} = preview()
  const v = meter.vessel
  const GiB = 2**30
  const data = {total:12*GiB,used:11.5*GiB,free:.5*GiB,add:0,reserve:0}
  read(data,0)
  read({...data,add:6*GiB,reserve:.75*GiB},1)
  close(v.overflow,.5)
  step(20)
  const drop = v.drops[0]
  assert(drop && drop.age > 0)
  const crest = v.levels.slice()
  read(data,-1)
  assert.deepEqual(v.levels,crest)
  assert.equal(v.drops[0],drop)
  close(v.overflow,0)
  step(2)
  assert(drop.age > .35)
  // A missing sensor interrupts the motion. Recovery and reduced motion stay still.
  read({...data,used:null},0)
  assert(!v.active)
  read({...data,add:GiB},1)
  assert(!v.active)
  v.tune({reduced:true})
  read({...data,add:2*GiB},1)
  assert(!v.active)
  close(v.overflow,1.5/12)
})

test('reserve, unreported bytes and overlapping counters agree with the allocation bar', () => {
  const {meter,read,step} = preview()
  const data = {total:1000,used:730,free:250,reserve:80}
  read({...data,add:0},0)
  read({...data,add:170},.3)
  assert.equal(meter.vessel.drops.length,0)
  read({...data,add:171},.01)
  assert(meter.vessel.drops.length > 0)
  step(8)
  read({...data,free:330,add:250},.5)
  step(240)
  assert(!meter.vessel.active)
})

test('the drawing follows the full moving boundary and clears it for a live reading', () => {
  for (const shape of Object.keys(bodies)) {
    const {meter,read,step} = preview()
    const data = {total:1000,used:448,free:552}
    read({...data,add:240},0)
    read({...data,add:10},-.8)
    step(14)
    const {solid,at,liquid,held} = drawing(shape)
    meter.solid = solid
    meter.paint()
    const area = path => Math.abs(path.reduce((sum,[x,y],i) => {
      const [x0,y0] = path.at(i-1)
      return sum + x0*y - x*y0
    },0)/2)
    const glass = area([at(0,0),at(0,1),at(1,1),at(1,0)])
    const {levels,base} = {levels:meter.vessel.levels, base:meter.vessel.baseline(.448)}
    assert(Math.abs(tilt(meter.vessel)) > .02)
    const follows = (path,surface) => {
      assert.equal(path.length,surface.length+2)
      surface.forEach((level,i) => at(i/(surface.length-1),level).forEach((n,axis) => close(path[i][axis],n)))
    }
    assert.equal(liquid().length,1)
    follows(liquid()[0],levels)
    follows(held().at(-1),base)
    // The end cells reach only halfway to the wall in the drawing.
    assert(Math.abs(area(liquid()[0])/glass-.458) < .004)
    assert(Math.abs(area(held().at(-1))/glass-.448) < .004)
    read(data,0)
    assert.equal(held().length,0)
    assert(Math.abs(area(liquid()[0])/glass-.448) < .004)
  }
})

test('the budget line sits at the usable level and an unknown reading leaves the glass empty', () => {
  for (const shape of Object.keys(bodies)) {
    const {meter,read} = preview()
    const {solid,at,liquid,strokes} = drawing(shape)
    meter.solid = solid
    const data = {total:1000,used:448,free:552}
    const line = () => strokes.filter(s => s.style === 'fault').map(s => s.path)
    read({...data,add:400},0)
    assert.equal(line().length,0)
    meter.limit(.7)
    assert.deepEqual(line()[0].slice(0,2),[at(0,.7),at(1,.7)])
    assert.equal(meter.element.dataset.limit,'0.7000')
    read({...data,used:null},0)
    assert.equal(line().length+liquid().length,0)
    assert.equal(meter.element.dataset.level,'unknown')
    read(data,0)
    meter.limit()
    assert.equal(line().length,0)
    assert.equal(meter.element.dataset.limit,undefined)
    assert.equal(liquid().length,1)
  }
})

test('a missing sensor or a paused seek drops the old heat and bubbles at once', () => {
  const {meter,read} = preview()
  const data = {total:1000,used:448,free:552,add:0}
  const hot = {temperature:94,thermalLimit:95,fan:80,utilization:99}
  const heat = () => {
    meter.pause(false)
    read({...data,sensor:hot})
    meter.glow = meter.heat
    meter.bubbles = [{x:.5,y:.1,z:0,r:.01,speed:.2}]
    meter.paint()
    assert(meter.scene.heat > .9 && meter.scene.bubbles.length)
  }
  for (const sensor of [null,{...hot,temperature:null,utilization:null}]) {
    heat()
    read({...data,sensor})
    assert.equal(meter.scene.heat,0)
    assert.equal(meter.scene.bubbles.length,0)
  }
  heat()
  meter.pause(true)
  read({...data,sensor:{...hot,temperature:40}})
  assert.equal(meter.scene.heat,0)
  assert.equal(meter.scene.bubbles.length,0)
})

test('each frame conserves volume through repeated transfers, bevels, empty and full', () => {
  for (const shape of [{}, bevel, {...bevel, budget: .73}]) {
    const v = new Vessel(shape)
    for (let i = 0; i <= 600; i++) {
      v.set(Math.abs((i%60)-30)/25)
      v.step(1/60)
      checkVolume(v, shape)
    }
    v.set(.04)
    for (let i = 0; i < 240; i++) v.step(1/60)
    assert(!v.active)
    assert.deepEqual(v.levels, new Vessel({...shape, fill: .04}).levels)
    checkVolume(v, shape)
  }
})

test('opposite drives mirror the surface and reversing direction brakes the wave immediately', () => {
  const a = new Vessel({fill: .5})
  const b = new Vessel({fill: .5})
  a.set(.5, .15)
  b.set(.5, -.15)
  for (let i = 0; i < 4; i++) {
    a.step(1/60)
    b.step(1/60)
    a.levels.forEach((h,j) => close(h, b.levels.at(-1-j)))
  }
  const before = tilt(a)
  assert(before > .05)
  a.set(.5, -.3)
  a.step(1/60)
  assert(tilt(a) < before)
  a.step(.1)
  assert(tilt(a) < 0)
})

test('a fast drag moves more water than a slow drag over the same distance', () => {
  function drag(frames) {
    const v = new Vessel({fill: .3})
    let peak = 0
    for (let i = 1; i <= frames+60; i++) {
      if (i <= frames) v.set(.3+.4*i/frames)
      v.step(1/60)
      peak = Math.max(peak, Math.max(...v.levels)-Math.min(...v.levels))
    }
    return peak
  }
  assert(drag(10) > 3*drag(180))
})

test('a moving crest reflects, loses energy and stops at a flat reading within four seconds', () => {
  const v = new Vessel({fill: .2})
  v.set(.5)
  let previous = Infinity, reflected = false
  for (let window = 0; window < 8; window++) {
    let energy = 0
    for (let frame = 0; frame < 30; frame++) {
      v.step(1/60)
      if (frame === 8 && !window) assert(tilt(v) > .2)
      if (tilt(v) < -.02) reflected = true
      for (const level of v.levels) energy += (level-.5)**2
    }
    assert(energy <= previous)
    previous = energy
  }
  assert(reflected)
  assert(!v.active)
  assert(v.levels.every(h => h === .5))
  assert.equal(v.step(.1), false)
})

test('frames at 30–144 Hz agree and a suspended tab never replays missed time', () => {
  function sample(fps) {
    const v = new Vessel({fill: .1})
    v.set(.45)
    for (let i = 0; i < fps/2; i++) v.step(1/fps)
    const before = v.levels.slice()
    for (const invalid of [0, -1, NaN, Infinity, 60]) assert(v.step(invalid))
    assert.deepEqual(v.levels, before)
    return before
  }
  const ref = sample(60)
  for (const fps of [30, 90, 120, 144]) assert.deepEqual(sample(fps), ref)
})

test('only newly spilled volume launches drops, which rise and fall under gravity', () => {
  const v = new Vessel({fill: .3, budget: .8})
  v.set(.8)
  assert.equal(v.drops.length, 0)
  v.set(1.04)
  close(v.overflow, .24)
  const d = v.drops[0]
  const {x,y,vx,vy} = d
  assert(vx > 0 && vy > 0)
  const t = .1
  v.step(t)
  close(d.x, x+t*vx)
  close(d.y, y+t*vy-.5*3*defaults.gravity*t*t)
  assert(d.vy < vy)
  for (let i = 0; i < 120; i++) {
    v.set(1.04)
    v.step(1/60)
  }
  assert.equal(v.drops.length, 0)
  checkVolume(v, {budget:.8})
  v.set(.9)
  assert.equal(v.drops.length, 0)
  v.set(1, -.1)
  assert(v.drops.every(d => d.vx < 0))
})

test('reduced motion and quiet updates keep the exact amount and overflow without animation', () => {
  const v = new Vessel({fill: .2})
  v.set(.7, 0)
  assert(!v.active)
  v.set(.3)
  v.step(.1)
  assert(v.active)
  v.tune({reduced:true, budget:.8})
  v.set(1.1)
  assert(!v.active)
  close(v.overflow,.3)
  checkVolume(v, {budget:.8})
  v.tune({reduced:false})
  v.set(1.5)
  assert(v.drops.length > 0)
  v.reset(.2)
  assert(!v.active)
  checkVolume(v)
})

test('live tuning changes the next motion without changing the reading', () => {
  for (const [key,[low,high]] of Object.entries(ranges)) {
    function run(value) {
      const v = new Vessel({fill:.2})
      v.set(.44)
      v.step(.1)
      const before = v.levels.slice()
      v.tune({[key]:value})
      assert.deepEqual(v.levels, before)
      v.set(.5)
      v.step(.12)
      checkVolume(v)
      return v.levels
    }
    assert.notDeepEqual(run(low), run(high))
  }
})

test('extreme values, repeated spills and steep tapers stay bounded and settle', () => {
  const shape = {floor: x => .8*x}
  for (const cells of [-1,72,1e9]) {
    const v = new Vessel({...shape, cells, mass:0, gravity:1e9, damping:-1, tension:1e9, momentum:1e9})
    assert(v.levels.length >= 8 && v.levels.length <= 144)
    for (let i = 0; i < 60; i++) {
      v.set(i%2 ? Number.MAX_VALUE : -.2)
      v.step(.01)
      checkVolume(v, shape)
      assert(v.drops.length <= 36)
      assert(v.drops.every(d => Object.values(d).every(Number.isFinite)))
    }
    v.set(.7)
    v.step(.15)
    v.set(.005)
    v.set(NaN)
    v.set(Infinity)
    assert.equal(v.fill,.005)
    for (let i = 0; i < 240; i++) v.step(1/60)
    assert(!v.active)
    checkVolume(v, shape)
  }
  assert.throws(() => new Vessel({floor: () => 1}), RangeError)
  assert.throws(() => new Vessel({roof: x => x>.3 && x<.7 ? .1 : 1}), RangeError)
})

test('a bubble moves existing liquid and then settles without adding any volume', () => {
  const v = new Vessel({fill:.43})
  v.disturb(.5,.12)
  assert.ok(v.active)
  v.step(1/240)
  assert.ok(v.levels[36] < .43 && v.levels[35] > .43)
  close(v.levels[35],v.levels[37])
  v.step(3/240)
  assert.ok(v.levels[35] < .43 && v.levels[36] > .43)
  for (let i=0;i<280;i++) {
    close(v.levels.reduce((a,b)=>a+b,0),.43*v.levels.length)
    v.step(1/60)
  }
  assert.equal(v.active,false)
  v.tune({reduced:true})
  v.disturb(.5,.12)
  assert.equal(v.active,false)
})

test('a spray falls into the gutter instead of disappearing at the edge', () => {
  for (const gravity of [1.4, 2, 3.6]) {
    for (const direction of [-1, 1]) {
      const v = new Vessel({fill:.93, gravity})
      v.set(2, direction)
      assert.ok(v.drops.length > 0)
      const falling = new Set(v.drops)
      for (let i=0;i<400;i++) {
        v.step(1/240)
        for (const d of v.drops) {
          const offset = direction < 0 ? -d.x : d.x-1
          assert.ok(offset > 0 && offset < .05)
          assert.ok(d.y < 1.1 && d.y >= -.1)
          if (d.y < 0 && d.alpha < .1) falling.delete(d)
        }
      }
      assert.equal(falling.size,0)
      assert.equal(v.drops.length,0)
    }
  }
})

test('one outward stream pinches into a few unequal drops at the tip, then dries up', () => {
  for (const sign of [-1,1]) {
    const shape = sign > 0 ? bevel : {}
    const v = new Vessel({...shape,fill:.8,budget:.9})
    v.set(.92,sign*.05)
    assert.equal(v.drops.length,1)
    const head = v.drops[0]
    const mouth = head.mouth
    if (sign > 0) close(head.lip,1-42/254)
    const start = head.y
    for (let i = 1; i <= 6; i++) {
      v.set(.92+i*.06,sign*.05)
      v.step(1/60)
      assert.equal(v.drops.length,1)
    }
    assert(head.mouth > mouth)
    const reach = sign > 0 ? head.x-1 : -head.x
    assert(reach > .015 && 2*reach > start-head.y)
    let count = 1
    for (let tick = 0; tick < 192; tick++) {
      const tail = v.drops.at(-1)
      v.step(1/240)
      if (v.drops.length > count) {
        const next = v.drops.at(-1)
        close(next.x,tail.x)
        close(next.y,tail.y)
        assert(next.r < .7*tail.r && next.vy > tail.vy)
        assert.equal(tail.neck,0)
        count++
      }
      assert(v.drops.filter(d=>d.neck > 0).length <= 1)
      checkVolume(v,{...shape,budget:.9})
    }
    assert.equal(count,3)
    assert.equal(v.drops.length,0)
    for (let i = 0; i < 240; i++) v.step(1/60)
    assert(!v.active)
  }
})

test('reversing a spill drains the neck without recalling the airborne tip', () => {
  const v = new Vessel({fill:.75,budget:.8})
  v.set(1.2,.5)
  v.step(.1)
  const tip = v.drops[0]
  const {x,y,neck} = tip
  v.set(.45,-.5)
  v.step(.06)
  assert(tip.neck > 0 && tip.neck < neck)
  assert(tip.x > x && tip.y < y)
  v.step(.1)
  assert(v.drops.length > 0)
  assert(v.drops.every(d=>d.neck === 0))
  checkVolume(v,{budget:.8})
  v.tune({reduced:true})
  assert.equal(v.drops.length,0)
  assert(!v.active)
})

test('the spray path wraps either lip, tapers into the tip and clears at rest', () => {
  for (const sign of [-1,1]) {
    const {meter,read,step} = preview()
    const {solid,mirrors,spray} = drawing(sign > 0 ? 'card' : 'dimm')
    meter.solid = solid
    const data = {total:1000,used:750,free:250,reserve:100}
    read({...data,add:0},0)
    read({...data,add:520},sign)
    step(9)
    const [root,outer,inner,base] = spray().at(-2)
    assert.equal(mirrors.at(-1),sign)
    assert(root[0] < 0 && outer[0] > inner[0] && inner[0] > 0)
    assert(base[1]-root[1] > outer[0]-inner[0])
    step(240)
    assert(!meter.vessel.active && !spray().length)
  }
})
