// Wait for a visible WebView, then several real paints with unchanged bounds.
// The fallback runs only while visible. A background start must not spend it.
export function waitForLaunchFrames(signal, view = window, doc = document) {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise(resolve => {
    let frame, timer, bounds, since
    let count = 0
    function reset() {
      view.cancelAnimationFrame(frame)
      view.clearTimeout(timer)
      bounds = null
      if (!doc.hidden) {
        frame = view.requestAnimationFrame(paint)
        timer = view.setTimeout(() => doc.hidden ? reset() : finish(true), 5000)
      }
    }
    function paint(now) {
      if (doc.hidden) return reset()
      const key = view.innerWidth && view.innerHeight && [view.innerWidth, view.innerHeight, view.devicePixelRatio].join('/')
      if (!key || bounds !== key) {
        bounds = key
        since = now
        count = 0
      }
      if (key && ++count >= 3 && now - since >= 120) return finish(true)
      frame = view.requestAnimationFrame(paint)
    }
    function abort() { finish(false) }
    function finish(ready) {
      view.cancelAnimationFrame(frame)
      view.clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      doc.removeEventListener('visibilitychange', reset)
      resolve(ready)
    }
    signal.addEventListener('abort', abort, { once: true })
    doc.addEventListener('visibilitychange', reset)
    reset()
  })
}

// The engine advances by at most 50 ms per frame. Do not count a long
// main-thread stall as animation time, even if the machine just logged in.
export function watchLaunchPlayback(reveal, view = window) {
  let elapsed = 0
  let last
  let frame
  const timer = view.setTimeout(expire, 90000)
  function stop() {
    view.clearTimeout(timer)
    view.cancelAnimationFrame(frame)
  }
  function expire() {
    stop()
    reveal()
  }
  function tick(t) {
    if (last !== undefined) elapsed += Math.min(50, t - last)
    last = t
    if (elapsed >= 30000) expire()
    else frame = view.requestAnimationFrame(tick)
  }
  frame = view.requestAnimationFrame(tick)
  return stop
}
