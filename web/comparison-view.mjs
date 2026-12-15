import { compareRuns } from './comparison.mjs'
import { num, depth, validate } from './data.mjs'

const fmt = (value, precision = 1) => (Number.isFinite(value) ? num(value, precision) : '—')
const time = (ms) => (ms == null ? '—' : ms >= 1000 ? fmt(ms / 1000, 2) + ' s' : fmt(ms, 0) + ' ms')
const key = (i) => String.fromCharCode(65 + i)
const name = (run) =>
  run.rows[0].model_filename
    .split(/[\\/]/)
    .pop()
    .replace(/(-00001-of-\d+)?\.gguf$/i, '')
const order = (r) => Number(r.meta.series?.index) || 0

// Recalculate the findings from validated samples. Ignore exported rankings and IDs.
export function readComparison(data, id) {
  if (
    data?.schema !== 'gauge.comparison.v1' ||
    !Array.isArray(data.runs) ||
    data.runs.length < 2 ||
    data.runs.length > 5
  )
    throw Error('Choose an exported comparison with two to five runs.')
  const runs = data.runs.map((raw, i) => {
    const { rows, meta } = validate(raw)
    return {
      id: id + '-' + i,
      rows,
      imported: true,
      meta: { ...meta, series: { id, index: i + 1, count: data.runs.length } },
    }
  })
  if (!compareRuns(runs, data.depth).depths.includes(data.depth))
    throw Error('Comparison depth is missing from these measurements.')
  return runs
}

export function comparisonView(root, { history, esc, stamp, icon, seriesId, tip }) {
  const latest = seriesId || history.find((r) => r.meta.series?.count > 1)?.meta.series?.id
  const grouped = latest
    ? history.filter((r) => r.meta.series?.id === latest).sort((a, b) => order(a) - order(b))
    : []
  let selected = (grouped.length ? grouped : history.slice(0, 2)).slice(0, 5)
  let point = Number(location.hash.split('/')[2] ?? 0)
  if (!Number.isSafeInteger(point) || point < 0) point = 0
  root.innerHTML = `<div class="heading between wrap"><div><h1>Compare runs</h1><p>Measured reading and writing speeds at the same context depth.</p></div><div class="wrap">
   <a class="btn" href="#history">${icon('history')}Results</a><button data-export>Export comparison</button></div></div>
   <details class="panel run-select" ${selected.length < 2 ? 'open' : ''}><summary>Choose measurements <small></small></summary>
   <div class="between wrap"><p>Select two to five runs. Your selection order sets the chart labels.</p><button data-clear>Clear selection</button></div>
   ${history
     .map(
       (r, i) => `<label><input type="checkbox" value="${i}" ${selected.includes(r) ? 'checked' : ''}>
   <span>${esc(name(r))}</span><small>${esc(r.meta.profile)} · ${esc(stamp(r))}</small></label>`,
     )
     .join('')}
   <button data-done>Done</button></details>
   <div class="panel rates-panel"><div class="between wrap"><h2>Throughput</h2><label>Prior tokens<select data-depth></select></label></div>
   <div data-summary aria-live="polite"></div><div data-chart></div></div>
   <section class="panel" data-times></section>`
  const $ = (s) => root.querySelector(s)
  const picker = $('details'),
    boxes = [...picker.querySelectorAll('input')],
    select = $('[data-depth]')
  const title = (r) => esc(name(r))
  function draw() {
    $('summary small').textContent = ' · ' + selected.length + ' selected'
    $('[data-export]').disabled = select.disabled = selected.length < 2
    for (const box of boxes) box.disabled = selected.length === 5 && !box.checked
    $('[data-times]').hidden = selected.length < 2
    if (selected.length < 2) {
      $('[data-summary]').innerHTML =
        '<p>Choose at least two results. Run a comparison or import results to add more.</p><a class="btn" href="#benchmarks">Benchmarks</a>'
      $('[data-chart]').replaceChildren()
      select.replaceChildren()
      return
    }
    let result = compareRuns(selected, point)
    if (!result.depths.includes(point)) result = compareRuns(selected, (point = 0))
    const { rows, warnings, comparable, summary, depths } = result
    const times = rows.map((row) => row.writeMs)
    const gap = Math.abs(times[0] - times[1])
    const short =
      comparable && rows.length === 2 && gap >= 1
        ? `<p class="time-difference"><b>${key(times[0] < times[1] ? 0 : 1)}</b> took <b>${time(gap)} less</b> to write 128 tokens in this test.</p>`
        : ''
    select.replaceChildren(...depths.map((n) => new Option(depth(n), n, false, n === point)))
    const series = selected[0].meta.series
    const incomplete =
      series?.id &&
      selected.every((r) => r.meta.series?.id === series.id) &&
      series.count > selected.length
    $('[data-summary]').innerHTML =
      `${short}<p><span class="badge ${comparable ? 'good' : ''}">${comparable ? 'Matched controls' : 'Review settings'}</span> ${esc(summary)}</p>
      ${incomplete ? '<p class="caution">Only part of this queue is shown. The comparison covers selected results.</p>' : ''}
      ${warnings.map((w) => `<p class="caution">${esc(w)}</p>`).join('')}`
    function plot(metric, heading, help) {
      const max = Math.max(...rows.map((r) => r[metric] || 0))
      return `<section><h3>${heading} ${tip(heading, help)}</h3><small>Tokens per second · higher is faster</small>
      ${rows.map((row, i) => `<div class="rate-line"><b>${key(i)}</b><div><i style="width:${max ? (100 * (row[metric] || 0)) / max : 0}%"></i></div><strong>${fmt(row[metric])}</strong></div>`).join('')}</section>`
    }
    $('[data-chart]').innerHTML =
      `<div class="rate-key">${selected.map((r, i) => `<div><b>${key(i)}</b><span>${title(r)}</span></div>`).join('')}</div>
    <div class="rate-panels">${plot('prefill', 'Reading · prefill', 'How fast the engine processes the next 512 input tokens. It affects how long you wait before generation starts.')}
    ${plot('decode', 'Writing · decode', 'How fast the engine generates 128 new tokens. Reading and writing use separate scales.')}</div>`
    $('[data-times]').innerHTML = `<h2>Time per task</h2>
      <p>Lower is faster. Times exclude loading weights and preparing earlier context. Layer counts show requested settings.</p>
      <div class="tablewrap"><table><thead><tr><th>Configuration</th><th>Read 512</th><th>Write 128</th><th>Variation ${tip('Decode variation', 'Standard deviation divided by the mean generation rate, expressed as a percentage. A single measurement cannot show variation.')}</th><th>Samples</th><th></th></tr></thead>
      <tbody>${rows
        .map((row, i) => {
          const r = selected[i],
            f = r.rows[0]
          return `<tr><td><b>${key(i)} · ${title(r)}</b><small>${esc(f.n_gpu_layers ?? '—')} GPU layers · ${esc(f.n_cpu_moe ?? 0)} CPU expert layers · ${esc(f.type_k ?? '—')} cache</small></td>
        <td data-metric="Read 512">${time(row.readMs)}</td><td data-metric="Write 128">${time(row.writeMs)} ${row.fastest ? '<span class="badge good">Fastest decode</span>' : ''}</td>
        <td data-metric="Variation">${row.variation == null ? '—' : fmt(row.variation, 2) + '%'}</td>
        <td data-metric="Samples">${f.samples_ts.length}</td><td><button data-do="view:${history.indexOf(r)}">Details</button></td></tr>`
        })
        .join('')}</tbody></table></div>
      <p>Check task correctness separately with <a class="link" href="#coding">coding trials</a>. This test measures speed only.</p>`
    $('[data-export]').onclick = () => {
      const a = document.createElement('a')
      a.download = 'gauge-comparison.json'
      a.href = URL.createObjectURL(
        new Blob(
          [
            JSON.stringify(
              { schema: 'gauge.comparison.v1', depth: point, result, runs: selected },
              null,
              2,
            ),
          ],
          { type: 'application/json' },
        ),
      )
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 2000)
    }
  }
  picker.onchange = (e) => {
    const run = history[Number(e.target.value)]
    selected = e.target.checked ? [...selected, run] : selected.filter((r) => r !== run)
    draw()
  }
  $('[data-clear]').onclick = () => {
    selected = []
    for (const b of boxes) b.checked = false
    draw()
  }
  $('[data-done]').onclick = () => {
    picker.open = false
  }
  select.onchange = () => {
    point = Number(select.value)
    draw()
  }
  draw()
}
