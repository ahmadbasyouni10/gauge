import { board, showLoad } from './hardware.mjs'

const value = (n, unit, digits = 0) => (Number.isFinite(n) ? n.toFixed(digits) + unit : '—')
const esc = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
const samples = []
let liveSample
export function observeMachine(state) {
  const t = Date.parse(state?.sampledAt)
  liveSample = state
  if (!Number.isFinite(t) || t <= samples.at(-1)?.t) return
  samples.push({
    t,
    load: state.gpu?.utilizationPct,
    power: state.gpu?.powerW,
    temp: state.gpu?.temperatureC,
    memory: state.gpu?.usedMiB,
    ram: state.ram?.freeGiB,
    device: state.gpu?.name,
  })
  if (samples.length > 90) samples.shift()
}
export function trace(series, max, now) {
  const paths = []
  let previous
  for (const p of series) {
    if (!Number.isFinite(p.v) || now - p.t > 60000 || p.t > now) {
      previous = null
      continue
    }
    const x = (390 - ((now - p.t) * 380) / 60000).toFixed(2)
    const y = (83 - 76 * Math.max(0, Math.min(1, p.v / max))).toFixed(2)
    if (!previous || p.t - previous.t > 10000) paths.push([])
    paths.at(-1).push([x, y])
    previous = p
  }
  return paths
    .map((points) => {
      const line = 'M' + points.map((p) => p.join(',')).join(' L')
      const [x, y] = points.at(-1)
      return `<path d="${line} L${x},87 H${points[0][0]} Z" fill="url(#fade)"/><path d="${line}" stroke="currentColor" stroke-width="2" fill="none" vector-effect="non-scaling-stroke"/><circle cx="${x}" cy="${y}" r="3" fill="currentColor"/>`
    })
    .join('')
}
function monitorGraph(s) {
  const gpu = s?.gpu
  const utilization = Number.isFinite(gpu?.utilizationPct)
  const now = Date.parse(s?.sampledAt)
  const series = samples
    .filter((p) => p.device === gpu?.name)
    .map((p) => ({ t: p.t, v: utilization ? p.load : p.ram }))
  const unit = utilization ? '%' : ' GiB'
  const metric = utilization ? 'GPU utilization' : 'Available RAM'
  const latest = utilization ? gpu.utilizationPct : s?.ram?.freeGiB
  const current = value(latest, unit, utilization ? 0 : 1)
  const limit = utilization ? 100 : s?.ram?.totalGiB
  return `<div class="between"><span>${metric}</span><strong>${current}</strong></div>
    <svg class="signal" role="img" aria-label="${metric} over the last minute, latest ${current}" viewBox="0 0 400 90" preserveAspectRatio="none">
      <defs><linearGradient id="fade" x1="0" x2="0" y1="0" y2="1"><stop stop-color="currentColor" stop-opacity=".17"/><stop offset="1" stop-color="currentColor" stop-opacity=".03"/></linearGradient></defs>
      <path d="M0 8H400M0 46H400M0 84H400" stroke="#d8dce4" stroke-dasharray="3 4"/>
      ${limit && Number.isFinite(now) ? trace(series, limit, now) : ''}
    </svg>
    <div class="between signal-axis"><span>60s ago</span><span>${series.length < 2 ? 'Collecting samples' : 'Now'}</span></div>
    <div class="sensordata">${(gpu
      ? [
          ['Power', value(gpu.powerW, ' W')],
          ['Temperature', value(gpu.temperatureC, ' °C')],
          ['GPU clock', value(gpu.graphicsMHz, ' MHz')],
        ]
      : [
          ['Cores', value(s.cpu?.logicalCores, ' logical')],
          ['Platform', esc(s.os?.platform)],
          ['Architecture', esc(s.os?.arch)],
        ]
    )
      .map(([k, v]) => `<div><small>${k}</small><b>${v || '—'}</b></div>`)
      .join('')}</div>`
}
function memoryMeter(name, free, total) {
  if (!Number.isFinite(free) || !(total > 0)) return ''
  const percentage = Math.max(0, Math.min(100, ((total - free) * 100) / total))
  return `<div class="capacity"><div class="between"><b>${name}</b><span><strong>${value(free, '', 1)}</strong> of ${value(total, ' GiB', 1)} free</span></div>
    <div class="ticks" role="meter" aria-label="${name} used" aria-valuenow="${Math.round(percentage)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${percentage}%"></i></div></div>`
}
export function instruments(root, state) {
  const gpu = state?.gpu
  const cpu = state?.cpu
  const vr = Number.isFinite(gpu?.freeMiB) ? gpu.freeMiB : gpu?.totalMiB - gpu?.usedMiB
  if (!state) {
    showLoad(root)
    root.textContent = 'Live readings unavailable. Reconnect to the local server.'
    return
  }
  const live = state === liveSample
  const device = gpu ? 'gpu:' + gpu.index + ':' + gpu.name : 'cpu'
  const sameDevice = root.dataset.device === device && root.querySelector('.device-drawing')
  if (sameDevice && root.dataset.at === state.sampledAt && root.dataset.live === String(live)) return
  root.dataset.at = state.sampledAt || ''
  root.dataset.live = String(live)
  if (!sameDevice) {
    showLoad(root)
    root.dataset.device = device
    root.innerHTML = `<div class="device-drawing">${gpu ? board() : cpuDiagram()}<span>${gpu ? 'GPU · ' + String(gpu.index ?? 0).padStart(2, '0') : 'CPU'} / ${esc(state.os?.arch || 'local')}</span></div><div class="device-facts"></div><div class="readings"></div>`
  }
  showLoad(root, live ? gpu?.utilizationPct : null, state.sampledAt)
  root.querySelector('.device-facts').innerHTML =
    `<h2>${esc(gpu?.name || cpu?.name || 'System memory')}</h2><p>${esc(gpu ? cpu?.name : state.os?.name) || 'Hardware details unavailable'}</p>
   ${gpu ? memoryMeter('VRAM', vr / 1024, gpu.totalMiB / 1024) : ''}
   ${memoryMeter('RAM', state.ram?.freeGiB, state.ram?.totalGiB)}
   ${!gpu ? '<small>GPU counters unavailable. Use manual settings for a GPU budget.</small>' : ''}`
  root.querySelector('.readings').innerHTML = monitorGraph(state)
}
function cpuDiagram() {
  return `<svg class="board" viewBox="0 0 310 168" aria-hidden="true" fill="none" stroke="#434750">
    <g transform="translate(155 83) rotate(20) skewX(-22) scale(1 .75)">
    <rect x="-74" y="-74" width="148" height="148" rx="5" fill="#dddfe4"/>
    ${Array.from({ length: 4 }, (_, i) => `<path transform="rotate(${90 * i})" stroke-width="3" d="M-64 -80H64" stroke-dasharray="3 3"/>`).join('')}
    <rect x="-56" y="-56" width="112" height="112" rx="10" fill="white"/>
    <rect x="-34" y="-37" width="68" height="74" fill="#ebedf3"/>
    <path d="M0 -37V37M-34 0H34M-34 18H34M-34 -18H34"/></g></svg>`
}
export function monitorDetail(state) {
  const g = state.gpu
  return [
    [
      'Operating system',
      [state.os?.name, state.os?.release, state.os?.arch].filter(Boolean).join(' · '),
    ],
    ['Processor', state.cpu?.name],
    ['Logical cores', state.cpu?.logicalCores],
    ...(state.gpus ?? []).flatMap((gpu, i) => [
      ['GPU ' + i, gpu.name + ' · ' + value(gpu.totalMiB / 1024, ' GiB', 1)],
    ]),
    ['NVIDIA driver', g?.driver],
    ['GPU power limit', value(g?.powerLimitW, ' W')],
    ...(g && Number.isFinite(g.utilizationPct)
      ? [['Blade motion', 'Illustrates GPU utilization. Fan speed is not measured.']]
      : []),
    ['Memory clock', value(g?.memoryMHz, ' MHz')],
    ['Tracked apps', state.apps?.join(', ') || 'None detected'],
    ['Sampled', state.sampledAt && new Date(state.sampledAt).toLocaleTimeString()],
  ]
    .filter(([, v]) => v != null && v !== '' && v !== '—')
    .map(([k, v]) => `<div class="specrow"><span>${k}</span><b>${esc(v)}</b></div>`)
    .join('')
}
