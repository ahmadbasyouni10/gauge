import { get, stages, num, depth } from './data.mjs'
export const colors = ['#204cdb', '#b44616']

export function draw(target, runs, gen, selected) {
  const w = target.clientWidth,
    h = target.clientHeight
  if (!w || !h) return
  const points = runs.map((run) => stages(run).map((d) => get(run, d, gen)))
  const vals = points.flat().map((p) => p.avg_ts)
  const max = Math.max(...vals),
    min = Math.min(...vals),
    range = Math.max(max - min, max * 0.08)
  const factor = 10 ** Math.floor(Math.log10(range / 4))
  const step = ([1, 2, 2.5, 3, 4, 5, 7.5, 10].find((k) => k * factor >= range / 4) ?? 10) * factor
  const lower = Math.max(0, Math.floor((min - step * 0.2) / step) * step),
    upper = Math.ceil((max + step * 0.2) / step) * step
  const ds = [...new Set(runs.flatMap(stages))].sort((a, b) => a - b),
    end = ds.at(-1)
  const left = gen ? 37 : 53,
    right = w - 24,
    top = 22,
    bottom = h - 30
  const X = (d) => (end ? left + ((right - left) * d) / end : (left + right) / 2)
  const Y = (v) => bottom - ((v - lower) / (upper - lower)) * (bottom - top)
  const out = [
    `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${gen ? 'Decode' : 'Prefill'} speed in tokens per second by prior context">
    <defs><pattern id="ink" width="6" height="6" patternUnits="userSpaceOnUse"><path d="M-1 1l2 -2M0 6l6 -6M5 7l2 -2" stroke="#254bd6" opacity=".23" stroke-width="1"/></pattern></defs>`,
  ]
  for (let n = lower; n <= upper + step * 0.01; n += step) {
    out.push(
      `<line x1="${left}" y1="${Y(n)}" x2="${right}" y2="${Y(n)}" stroke="#dadbdf" stroke-dasharray="2 3"/><text x="${left - 12}" y="${Y(n) + 4}" text-anchor="end">${num(n, Number.isInteger(step) ? 0 : 1)}</text>`,
    )
  }
  let prev = -Infinity
  for (const d of ds) {
    if ((X(d) - prev < 36 || X(end) - X(d) < 36) && d !== end) continue
    prev = X(d)
    out.push(`<text x="${X(d)}" y="${h - 6}" text-anchor="middle">${depth(d)}</text>`)
  }
  const hits = []
  points.forEach((series, i) => {
    const color = colors[i]
    const path = series.map((p) => X(p.n_depth) + ',' + Y(p.avg_ts)).join(' ')
    if (!i)
      out.push(
        `<polygon fill="url(#ink)" points="${X(0)},${bottom} ${path} ${X(series.at(-1).n_depth)},${bottom}"/>`,
      )
    out.push(
      `<polyline class="trace" points="${path}" fill="none" stroke="${color}" stroke-linejoin="round" stroke-width="2.5" ${i ? 'stroke-dasharray="7 4"' : ''}/>`,
    )
    series.forEach((p) => {
      const x = X(p.n_depth),
        y = Y(p.avg_ts)
      const active = !i && p.n_depth === selected
      const tip = `${i ? 'B' : 'A'} · ${num(p.n_depth, 0)} prior tokens\n${num(p.avg_ts, 2)} ± ${num(p.stddev_ts, 2)} tokens/s\nTrials: ${p.samples_ts.map((v) => num(v, 2)).join(' · ')}`
      if (active)
        out.push(
          `<path d="M${x} ${y}V${bottom}" stroke="${color}" stroke-dasharray="3 3"/><circle cx="${x}" cy="${y}" r="11" fill="${color}" opacity=".14"/>`,
        )
      out.push(
        `<circle cx="${x}" cy="${y}" r="4.5" stroke="${color}" stroke-width="2.5" fill="${active ? color : 'white'}"/>`,
      )
      if (
        points.length === 1 &&
        series.length <= 4 &&
        (w > 380 || p.n_depth === 0 || p.n_depth === end)
      )
        out.push(
          `<text class="point" x="${x}" y="${y - 14}" text-anchor="${x === left ? 'start' : x === right ? 'end' : 'middle'}">${num(p.avg_ts)}</text>`,
        )
      hits.push(
        `<button class="hit" style="left:${x}px;top:${y}px" data-do="inspect:${i}:${p.n_depth}" data-tip="${tip}" aria-label="${tip}"></button>`,
      )
    })
  })
  target.innerHTML = out.join('') + '</svg>' + hits.join('')
}
