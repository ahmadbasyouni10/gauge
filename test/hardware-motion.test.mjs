import assert from 'node:assert/strict'
import test from 'node:test'
import { board, showLoad } from '../web/hardware.mjs'
import { instruments, observeMachine } from '../web/monitor.mjs'

function display(t) {
  const reduced = new EventTarget()
  const doc = new EventTarget()
  doc.defaultView = {
    matchMedia(query) {
      assert.equal(query, '(prefers-reduced-motion: reduce)')
      return reduced
    },
  }
  const animations = []
  const blades = [0, 1].map((index) => ({
    getAnimations: () => (animations[index] ? [animations[index]] : []),
    animate(_, { id }) {
      const effect = {
        id,
        playState: 'running',
        pause() {
          this.playState = 'paused'
        },
        play() {
          this.playState = 'running'
        },
        updatePlaybackRate(rate) {
          this.playbackRate = rate
        },
      }
      animations[index] = effect
      return effect
    },
  }))
  const root = {
    ownerDocument: doc,
    isConnected: true,
    dataset: {},
    querySelector: () => ({}),
    querySelectorAll: (selector) => (selector === '[data-blades]' ? blades : []),
  }
  t.after(() => showLoad(root))
  return { root, doc, reduced, animations }
}

test('only observed GPU readings can move the two blade groups', (t) => {
  assert.equal(board().match(/<g data-blades>/g).length, 2)
  const { root, animations } = display(t)
  const sample = { sampledAt: new Date().toISOString(), gpu: { name: 'Test', utilizationPct: 80 } }
  instruments(root, sample)
  assert.equal(animations.length, 0)
  observeMachine(sample)
  instruments(root, sample)
  assert.equal(animations.length, 2)
  instruments(root, structuredClone(sample))
  assert.ok(animations.every((a) => a.playState === 'paused'))
  const cpu = { sampledAt: sample.sampledAt, cpu: { name: 'CPU' } }
  observeMachine(cpu)
  instruments(root, cpu)
  assert.ok(animations.every((a) => a.playState === 'paused'))
  assert.doesNotMatch(root.innerHTML, /data-blades/)
})

test('updates speed in place and responds to visibility and motion preferences', (t) => {
  const { root, animations, reduced, doc } = display(t)
  const stamp = new Date().toISOString()
  reduced.matches = true
  showLoad(root, 5, stamp)
  assert.equal(animations.length, 0)
  reduced.matches = false
  reduced.dispatchEvent(new Event('change'))
  const first = animations[0]
  const rate = first.playbackRate
  showLoad(root, 95, stamp)
  assert.equal(animations[0], first)
  assert.ok(first.playbackRate > rate)
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(first.playState, 'paused')
  reduced.matches = true
  reduced.dispatchEvent(new Event('change'))
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(first.playState, 'paused')
  reduced.matches = false
  reduced.dispatchEvent(new Event('change'))
  assert.equal(first.playState, 'running')
  instruments(root, null)
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(first.playState, 'paused')
})

test('invalid, stale, idle or unsupported counters leave the board still', (t) => {
  const { root, animations } = display(t)
  for (const value of [undefined, null, NaN, Infinity, '70', -1, 0, 101])
    showLoad(root, value, new Date().toISOString())
  showLoad(root, 40, new Date(Date.now() - 12000).toISOString())
  showLoad(root, 40, 'unknown')
  root.querySelectorAll = () => [{}]
  showLoad(root, 40, new Date().toISOString())
  assert.equal(animations.length, 0)
})

test('animation stops without another poll once readings expire', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { root, animations, doc } = display(t)
  showLoad(root, 70, new Date().toISOString())
  t.mock.timers.tick(10_000)
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(animations[0].playState, 'paused')
})
