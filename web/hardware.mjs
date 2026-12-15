function fan(x) {
  const blades = Array.from(
    { length: 11 },
    (_, i) => `<g transform="rotate(${(360 * i) / 11})">
    <path d="M-5 -9 Q-20 -23 -8 -38 Q3 -42 10 -37 Q-7 -26 1 -10Z" fill="#e0e3e6"/>
    <path d="M-4 -11 Q-14 -24 -5 -37 M-2 -11 Q-9 -24 0 -36" stroke-width=".45"/>
  </g>`,
  ).join('')
  return `<g transform="translate(${x} 61)" stroke-linejoin="round">
   <circle r="46" fill="#f7f7f6"/><circle r="43" fill="#545962"/>
   <circle r="41" fill="#fff"/><g data-blades>${blades}</g>
   <circle r="12" fill="#f9f9f8"/><circle r="9" fill="#edeff2"/>
   <path d="M-4 4V-2 M-1 4V-6 M2 4V-3 M5 4V1" stroke-width="1.6"/>
  </g>`
}

const motion = new WeakMap()

// The blades illustrate whole-device utilization. Their speed is decorative.
export function showLoad(root, percent, sampledAt) {
  const current = motion.get(root)
  const remaining = 10_000 - (Date.now() - Date.parse(sampledAt))
  if (
    !Number.isFinite(percent) ||
    percent <= 0 ||
    percent > 100 ||
    !(remaining > 0 && remaining <= 10_000)
  )
    return current?.stop()
  if (current) return current.update(percent, remaining)

  const doc = root.ownerDocument
  const reduced = doc?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')
  if (!reduced?.addEventListener) return
  const rotors = [...root.querySelectorAll('[data-blades]')]
  if (!rotors.length || !rotors.every((r) => r.animate && r.getAnimations)) return

  let expiry, rate
  const effects = rotors.map((r) => r.getAnimations().find((a) => a.id === 'gpu-load'))
  function pause() {
    for (const effect of effects) effect?.pause()
  }
  function refresh() {
    if (!root.isConnected) return stop()
    if (doc.hidden || reduced.matches) return pause()
    for (const [index, rotor] of rotors.entries()) {
      const effect = (effects[index] ??= rotor.animate(
        [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
        { id: 'gpu-load', duration: 12000, iterations: Infinity },
      ))
      if (effect.updatePlaybackRate) effect.updatePlaybackRate(rate)
      else effect.playbackRate = rate
      if (effect.playState === 'paused') effect.play()
    }
  }
  function stop() {
    clearTimeout(expiry)
    doc.removeEventListener('visibilitychange', refresh)
    reduced.removeEventListener('change', refresh)
    pause()
    motion.delete(root)
  }
  function update(load, duration) {
    clearTimeout(expiry)
    expiry = setTimeout(stop, duration)
    rate = 0.5 + load / 50
    refresh()
  }
  motion.set(root, { update, stop })
  doc.addEventListener('visibilitychange', refresh)
  reduced.addEventListener('change', refresh)
  update(percent, remaining)
}

export function board() {
  const fins = Array.from({ length: 70 }, (_, i) => `<path d="M${7 + i * 3.2} -2l14 -9v-4" />`).join('')
  const pins = Array.from({ length: 44 }, (_, i) => `<path d="M${65 + i * 2} 121v8" />`).join('')
  return `<svg class="board" viewBox="0 0 310 168" aria-hidden="true" fill="none" stroke="#434750" stroke-width="1.1">
   <defs><pattern id="grill" width="4" height="4" patternUnits="userSpaceOnUse"><path d="M1 0V4" stroke-width="1.5"/></pattern></defs>
   <g transform="matrix(1 .185 -.09 .82 30 16)">
    <path d="M1 0l21 -15h212l18 9v99l-23 22H0Z" fill="#f5f5f4"/>
    <path d="M5 0l17 -12h212l-8 13Z" fill="#d1d3d8"/>
    ${fins}
    <path d="M19 -16h170l-7 4H18Z M193 -16h39l-3 4h-40Z" fill="#f6f6f5"/>
    <path d="M228 11l24 -17v99l-24 19Z" fill="#d4d6da"/>
    <path d="M232 21l16 -12v77l-16 12Z" fill="url(#grill)"/>
    <path d="M9 112h207v8h-53v10H60v-8H9Z" fill="#e4e7eb"/>
    ${pins}
    <path d="M1 0h219l10 12v93l-10 12H5L-3 104V10Z" fill="#f8f9f9"/>
    <path d="M1 8h29L4 35v52l20 23H1Z M199 7h19l9 9v36z M198 110l28 -31v24l-5 7Z M86 7h58l-29 32Z M83 111l32 -32 31 32Z" fill="url(#grill)"/>
    <path d="M0 44L37 4h47l31 34 31 -34h44l39 41 M1 76l31 37h55l28 -33 29 33h52l32 -42" stroke-width="2"/>
    ${fan(61)}${fan(169)}
    <path d="M-4 1v124l-4 5V7h-8v-4h12Z" fill="#e5e6eb"/>
    <path d="M-8 23h-4v15h4m0 8h-4v15h4m0 8h-4v15h4" stroke-width="2"/>
   </g></svg>`
}
