import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Vessel, defaults, ranges } from '../dist/fluid.js'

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
