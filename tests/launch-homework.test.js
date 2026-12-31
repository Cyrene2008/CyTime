import assert from 'node:assert/strict'
import test from 'node:test'
import { waitForLaunchFrames, watchLaunchPlayback } from '../src/services/launchFrames.js'
import { homeworkPageMs } from '../src/services/homeworkTiming.js'
import { allowsSwarmSurface } from '../src/services/swarmScope.js'

function scene(hidden) {
  const doc = Object.assign(new EventTarget(), { hidden })
  const frames = new Map()
  const timers = new Map()
  let id = 0
  const view = {
    innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1,
    requestAnimationFrame(fn) { frames.set(++id, fn); return id },
    cancelAnimationFrame(key) { frames.delete(key) },
    setTimeout(fn) { timers.set(++id, fn); return id },
    clearTimeout(key) { timers.delete(key) }
  }
  const controller = new AbortController()
  const result = waitForLaunchFrames(controller.signal, view, doc)
  return { controller, result, frames, timers, view, show(value) {
    doc.hidden = !value
    doc.dispatchEvent(new Event('visibilitychange'))
  }, paint(t) {
    const draw = [...frames.values()]
    frames.clear()
    for (const fn of draw) fn(t)
  } }
}

test('a hidden launch consumes no frames or timeout and waits for three stable foreground frames', async () => {
  const s = scene(true)
  assert.equal(s.timers.size + s.frames.size, 0)
  s.show(true)
  s.paint(0)
  s.paint(100)
  s.view.innerWidth = 1920
  s.paint(200)
  s.paint(400)
  assert.equal(s.frames.size, 1)
  s.view.devicePixelRatio = 1.5
  s.paint(500)
  s.paint(540)
  s.paint(560)
  assert.equal(s.frames.size, 1)
  s.paint(650)
  assert.ok(await s.result)
  assert.equal(s.frames.size + s.timers.size, 0)
})
test('abort during first reveal removes pending listeners and timers', async () => {
  const s = scene(false)
  s.show(false)
  assert.equal(s.frames.size + s.timers.size, 0)
  s.controller.abort()
  s.show(true)
  assert.equal(await s.result, false)
  assert.equal(s.frames.size + s.timers.size, 0)
})
test('a stalled visible renderer cannot block the launch curtain indefinitely', async () => {
  const s = scene(false)
  ;[...s.timers.values()][0]()
  assert.equal(await s.result, true)
  assert.equal(s.frames.size + s.timers.size, 0)
})
test('navigation respects page opt-outs and pure mode', () => {
  const settings = { swarmScope: 'selected', swarmPages: ['timer'] }
  assert.equal(allowsSwarmSurface(settings, 'time'), false)
  assert.equal(allowsSwarmSurface(settings, 'timer', true), false)
  assert.equal(allowsSwarmSurface(settings, 'timer'), true)
})
test('copy time includes the subject, ignores whitespace and counts supplementary characters once', () => {
  const item = { subject: '数学', content: '复习 \n 第 1 课 𠮷' }
  assert.equal(homeworkPageMs([item]), 13000)
  assert.equal(homeworkPageMs([item], 3, 60), 7000)
  assert.equal(homeworkPageMs([item], 30, 60), 30000)
})
test('page speed scales the time to copy once and defaults to standard for old or invalid settings', () => {
  const page = [{ content: '字'.repeat(50) }]
  assert.equal(homeworkPageMs(page), 80000)
  assert.equal(homeworkPageMs(page, 10, 30, 'standard'), 80000)
  assert.equal(homeworkPageMs(page, 10, 30, 'fast'), 56000)
  assert.equal(homeworkPageMs(page, 10, 30, 'slow'), 100000)
  assert.equal(homeworkPageMs(page, 10, 30, 'unknown'), 80000)
})
test('round up once per page after applying each minimum, even at fast speed', () => {
  const item = { content: '一二三四五六七' }
  assert.equal(homeworkPageMs([item, item]), 23000)
  assert.equal(homeworkPageMs([item, { content: '字'.repeat(25) }], 10, 30, 'fast'), 38000)
})
test('a short final page has a floor and three entries get three separate allowances', () => {
  const short = { subject: '英', content: 'P5' }
  assert.equal(homeworkPageMs([short]), 10000)
  assert.equal(homeworkPageMs([short, short, short]), 30000)
  assert.equal(homeworkPageMs([]), 0)
  assert.equal(homeworkPageMs([short], -1, 0), 5000)
})
test('startup watchdog counts rendered frames, has an outer limit and cleans up on cancellation', () => {
  let tick, timeout, revealed = 0
  const view = {
    requestAnimationFrame(fn) { tick = fn; return 1 }, cancelAnimationFrame() { tick = null },
    setTimeout(fn) { timeout = fn; return 1 }, clearTimeout() { timeout = null }
  }
  const start = () => watchLaunchPlayback(() => revealed++, view)
  const stop = start()
  tick(0); tick(31000)
  assert.equal(revealed,0)
  stop()
  assert.equal(tick,null)
  assert.equal(timeout,null)
  start()
  for(let i=0;i<=600;i++) tick(i*60)
  assert.equal(revealed,1)
  assert.equal(timeout,null)
  start()
  timeout()
  assert.equal(tick,null)
  assert.equal(revealed,2)
})
