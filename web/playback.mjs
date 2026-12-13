const phases = {
  loading: 'Loading',
  warmup: 'Warmup',
  depth: 'Context',
  prefill: 'Reading',
  decode: 'Generating',
}
const metrics = [
  ['utilizationPct', 'GPU load', '%', 1],
  ['usedMiB', 'VRAM used', 'GiB', 1024],
  ['temperatureC', 'GPU temperature', '°C', 1],
  ['powerW', 'Power', 'W', 1],
  ['graphicsMHz', 'GPU clock', 'MHz', 1],
  ['freeGiB', 'RAM free', 'GiB', 1],
]
export function usableTrace(data) {
  if (!Array.isArray(data) || data.length < 2 || data.length > 1200) return []
  return data.every(
    (p, i) =>
      Number.isSafeInteger(p?.ms) &&
      p.ms >= 0 &&
      (!i || p.ms > data[i - 1].ms) &&
      Object.hasOwn(phases, p.phase) &&
      metrics.every(
        ([key]) =>
          p[key] == null ||
          (Number.isFinite(p[key]) && p[key] >= 0 && p[key] <= (key === 'utilizationPct' ? 100 : 1e9)),
      ),
  )
    ? data
    : []
}
export function playback(root, data) {
  const rows = usableTrace(data)
  if (!rows.length) return
  const available = metrics.filter(([key]) => rows.some((r) => r[key] != null))
  if (!available.length) return
  root.innerHTML = `<section class="panel playback">
  <div class="between wrap"><h2>During the run</h2><select aria-label="Sensor">${available.map(([, name], i) => `<option value="${i}">${name}</option>`).join('')}</select></div>
  <div class="between wrap"><p data-peak></p><b data-point></b></div>
  <div class="trackplot"></div>
  <input type="range" aria-label="Inspect hardware sample" min="0" max="${rows.length - 1}" step="1">
  <div class="between"><small>Start</small><small>${(rows.at(-1).ms / 1000).toFixed(1)} seconds</small></div>
  <p>${rows.length} device-wide samples. Move the slider to inspect a reading and the last reported benchmark stage. Short phases and peaks can fall between samples.</p></section>`
  const get = (q) => root.querySelector(q)
  const slider = get('input')
  const chart = get('.trackplot')
  const select = get('select')
  function render() {
    const [key, name, unit, scale] = available[select.value]
    const values = rows.map((r) => (r[key] == null ? null : r[key] / scale))
    const max = Math.max(...values.filter((n) => n != null))
    const display = (n) =>
      n == null ? 'Unavailable' : n.toFixed(scale > 1 || key === 'freeGiB' ? 1 : 0) + ' ' + unit
    get('[data-peak]').textContent = name + ' · highest sample ' + display(max)
    const height = key === 'utilizationPct' ? 100 : Math.max(1, max)
    const coords = values.map((n, i) => [(i / (rows.length - 1)) * 998 + 1, 110 - (100 * n) / height])
    const line = coords
      .map(([x, y], i) => (values[i] == null ? '' : (values[i - 1] == null ? 'M' : 'L') + x + ' ' + y))
      .join(' ')
    chart.innerHTML = `<svg viewBox="0 0 1000 120" preserveAspectRatio="none" aria-hidden="true">
    <path d="M0 10H1000M0 60H1000M0 110H1000" stroke="#dde1e6" stroke-dasharray="3 4"/>
    <path d="${line}" fill="none" stroke="currentColor" vector-effect="non-scaling-stroke" stroke-width="2"/>
    <line y1="0" y2="120" stroke="#646b72" vector-effect="non-scaling-stroke"/></svg>`
    const show = () => {
      const i = +slider.value
      const r = rows[i]
      get('[data-point]').textContent =
        (r.ms / 1000).toFixed(1) + ' s · ' + phases[r.phase] + ' · ' + display(values[i])
      slider.setAttribute('aria-valuetext', get('[data-point]').textContent)
      for (const a of ['x1', 'x2']) get('line').setAttribute(a, coords[i][0])
    }
    chart.onpointermove = (e) => {
      const rect = chart.getBoundingClientRect()
      slider.value = Math.round(((e.clientX - rect.left) / rect.width) * (rows.length - 1))
      show()
    }
    slider.oninput = show
    slider.value = values.indexOf(max)
    show()
  }
  select.onchange = render
  render()
}
