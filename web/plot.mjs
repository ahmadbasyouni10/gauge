import { get, stages, num, depth } from './data.mjs'
export const colors = ['#68e4bc', '#ad9aff']

export function spark(values, color) {
  if (values.length < 2) return ''
  const lo = Math.min(...values),
    range = Math.max(...values) - lo || 1
  const points = values.map((n, i) => [
    4 + (i * 100) / (values.length - 1),
    6 + 30 * (1 - (n - lo) / range),
  ])
  return `<svg class="spark" viewBox="0 0 108 44" aria-hidden="true"><polyline points="${points.join(' ')}" stroke="${color}" stroke-width="2" fill="none" stroke-linejoin="round"/>${points.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3" fill="${color}" stroke="#15181e"/>`).join('')}</svg>`
}

export function draw(target, runs, gen) {
  const w = target.clientWidth,
    h = target.clientHeight
  if (!w || !h) return
  const points = runs.map((run) => stages(run).map((d) => get(run, d, gen)))
  const vals = points.flat().map((p) => p.avg_ts)
  const max = Math.max(...vals),
    min = Math.min(...vals),
    range = Math.max(max - min, max * 0.08)
  const factor = 10 ** Math.floor(Math.log10(range / 4))
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10].find((k) => k * factor >= range / 4) * factor
  const lower = Math.max(0, Math.floor((min - step * 0.3) / step) * step),
    upper = Math.ceil((max + step * 0.3) / step) * step
  const ds = [...new Set(runs.flatMap(stages))].sort((a, b) => a - b),
    end = ds.at(-1)
  const left = gen ? 34 : 48,
    right = w - 26,
    top = 22,
    bottom = h - 31
  const X = (d) => (end ? left + ((right - left) * d) / end : (left + right) / 2)
  const Y = (v) => bottom - ((v - lower) / (upper - lower)) * (bottom - top)
  const out = [
    `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${gen ? 'Decode' : 'Prefill'} speed in tokens per second at each measured context depth">`,
  ]
  for (let n = lower; n <= upper + step * 0.01; n += step) {
    out.push(
      `<line x1="${left}" y1="${Y(n)}" x2="${right}" y2="${Y(n)}" stroke="#30353e" stroke-dasharray="3 4"/><text x="${left - 11}" y="${Y(n) + 4}" text-anchor="end">${num(n, Number.isInteger(step) ? 0 : 1)}</text>`,
    )
  }
  let prev = -Infinity
  for (const d of ds) {
    if (X(d) - prev < 35 && d !== end) continue
    prev = X(d)
    out.push(`<text x="${X(d)}" y="${h - 7}" text-anchor="middle">${depth(d)}</text>`)
  }
  const hits = []
  points.forEach((series, i) => {
    const color = colors[i]
    const path = series.map((p) => X(p.n_depth) + ',' + Y(p.avg_ts)).join(' ')
    out.push(`<defs><linearGradient id="shade${i}" x2="0" y2="1"><stop stop-color="${color}" stop-opacity=".24"/><stop offset="1" stop-color="${color}" stop-opacity=".012"/></linearGradient></defs>
      <polygon points="${X(0)},${bottom} ${path} ${X(series.at(-1).n_depth)},${bottom}" fill="url(#shade${i})"/>
      <polyline pathLength="1" class="trace" points="${path}" fill="none" stroke="${color}" stroke-linejoin="round" stroke-width="2.5"/>`)
    series.forEach((p) => {
      const x = X(p.n_depth),
        y = Y(p.avg_ts)
      const tip = `${i ? 'B' : 'A'} · ${num(p.n_depth, 0)} prior tokens\n${num(p.avg_ts, 2)} ± ${num(p.stddev_ts, 2)} tok/s\nTrials: ${p.samples_ts.map((v) => num(v, 2)).join(' · ')}`
      out.push(
        `<circle cx="${x}" cy="${y}" r="8" fill="${color}" opacity=".14"/><circle cx="${x}" cy="${y}" r="4.5" stroke="${color}" stroke-width="2.5" fill="#15181e"/>`,
      )
      if (
        points.length === 1 &&
        (series.length <= 4 || p.n_depth === end) &&
        (w > 375 || p.n_depth === 0 || p.n_depth === end)
      )
        out.push(
          `<text class="point" x="${x}" y="${y - 16}" text-anchor="${x === left ? 'start' : x === right ? 'end' : 'middle'}">${num(p.avg_ts)}</text>`,
        )
      hits.push(
        `<button class="hit" style="left:${x}px;top:${y}px" data-tip="${tip}" aria-label="${tip}"></button>`,
      )
    })
  })
  target.innerHTML = out.join('') + '</svg>' + hits.join('')
}
