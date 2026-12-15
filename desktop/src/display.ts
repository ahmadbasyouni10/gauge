// Loaded only for --measure-display. Observe the inspector's own samples and
// surfaces. A requestAnimationFrame callback is not a presented frame.
function surface(canvas: HTMLCanvasElement) {
  const {left, top, right, bottom, width, height} = canvas.getBoundingClientRect()
  if (!canvas.isConnected || getComputedStyle(canvas).visibility !== 'visible' ||
      !width || !height || left < 0 || top < 0 || right > innerWidth || bottom > innerHeight)
    throw new Error('The vessel is not fully visible.')
  const renderer = canvas.dataset.renderer
  let device: string | null = null
  if (renderer === 'webgl2') {
    const gl = canvas.getContext('webgl2')
    if (!gl || gl.isContextLost() || canvas.dataset.plate !== 'ready') throw new Error('WebGL is not ready.')
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    const name = info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
    if (typeof name === 'string' && name.length <= 256 && !/[\\/@\r\n]/.test(name)) device = name
  } else if (renderer !== '2d' || !canvas.getContext('2d')) {
    throw new Error('Missing renderer.')
  }
  return {id: canvas.closest('figure')!.id, renderer, device, widthPx: canvas.width, heightPx: canvas.height}
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const foreground = () => document.visibilityState === 'visible' && document.hasFocus()

export async function measureDisplay(root: HTMLElement) {
  root.querySelector<HTMLButtonElement>('button[data-action="machine"]')!.click()
  const deadline = performance.now() + 10000
  while (!root.querySelector('.inspector')) {
    if (performance.now() > deadline) throw new Error('The memory preview did not open.')
    await wait(50)
  }
  root.querySelector<HTMLButtonElement>('button[data-mode="live"][aria-pressed="false"]')?.click()
  const live = () => root.querySelector<HTMLElement>('.inspector[data-live="true"][data-simulated="false"]')
  while (!live() || !foreground()) {
    if (performance.now() > deadline) throw new Error('Live view did not open in the foreground.')
    await wait(100)
  }
  const view = live()!
  const settle = performance.now()
  await wait(3000)
  const canvases = [...view.querySelectorAll<HTMLCanvasElement>('canvas.medium')]
  const surfaces = canvases.map(surface)
  const basis = view.querySelector('#basis')!
  const status = view.querySelector('#monitor-status')!
  const reading = () => Date.parse(basis.querySelector('time')?.dateTime ?? '')
  const readingsUnixMs = [reading()]
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  if (!foreground() || !canvases.length || status.textContent) throw new Error('Live view unavailable.')

  const controller = new AbortController()
  const options = {signal: controller.signal}
  const intervalsMs: number[] = []
  let observer: MutationObserver | undefined
  let next = 0
  try {
    const {start, elapsedMs} = await new Promise<{start: number, elapsedMs: number}>((resolve, reject) => {
      const invalidate = () => reject(new Error('Display measurement interrupted.'))
      document.addEventListener('visibilitychange', invalidate, options)
      for (const event of ['blur', 'resize', 'scroll', 'keydown', 'pointerdown'])
        window.addEventListener(event, invalidate, options)
      motion.addEventListener('change', invalidate, options)
      for (const canvas of canvases) canvas.addEventListener('webglcontextlost', invalidate, options)
      observer = new MutationObserver(() => {
        const at = reading()
        const gap = at - readingsUnixMs.at(-1)!
        if (status.textContent || !(gap > 0 && gap <= 5000)) return invalidate()
        readingsUnixMs.push(at)
      })
      observer.observe(basis, {childList: true})
      observer.observe(status, {childList: true})
      next = requestAnimationFrame(start => {
        let last = start
        const tick = (now: number) => {
          if (!(now > last) || !foreground() || !view.isConnected) return invalidate()
          intervalsMs.push(now - last)
          last = now
          if (now - start >= 10000) resolve({start, elapsedMs: now - start})
          else next = requestAnimationFrame(tick)
        }
        next = requestAnimationFrame(tick)
      })
    })
    const startedAtUnixMs = Math.round(performance.timeOrigin + start)
    if (readingsUnixMs.length < 3 || readingsUnixMs.at(-1)! < startedAtUnixMs + elapsedMs - 5000 ||
        JSON.stringify(canvases.map(surface)) !== JSON.stringify(surfaces)) throw new Error('Incomplete live sample.')
    return {
      metric: 'requestAnimationFrame', startedAtUnixMs, settleMs: start - settle,
      elapsedMs, intervalsMs, callbacksPerSecond: intervalsMs.length * 1000 / elapsedMs,
      visibleThroughout: true, focusedThroughout: true, live: true, readingsUnixMs,
      reducedMotion: motion.matches, viewportCssPx: [innerWidth, innerHeight], devicePixelRatio, surfaces,
    }
  } finally {
    controller.abort()
    observer?.disconnect()
    cancelAnimationFrame(next)
  }
}
