export const num = (n, d = 1) =>
  n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
export const depth = (d) => (d === 0 ? '0' : d % 1024 === 0 ? d / 1024 + 'K' : num(d, 0))
export const stages = (run) => [...new Set(run.rows.map((r) => r.n_depth))].sort((a, b) => a - b)
export const get = (run, d, gen = 128) => run.rows.find((r) => r.n_depth === d && r.n_gen === gen)
export const retained = (run, d, gen = 128) => (100 * get(run, d, gen).avg_ts) / get(run, 0, gen).avg_ts

export function validate(run) {
  if (
    run.meta?.schema !== 1 ||
    !Array.isArray(run.rows) ||
    run.rows.length < 2 ||
    run.rows.length > 128
  )
    throw Error('Choose a Gauge result.json file.')
  if (
    !Number.isFinite(run.meta.freeKiB) ||
    !Array.isArray(run.meta.args) ||
    !Array.isArray(run.meta.gpu) ||
    !run.meta.gpu.every((v) => typeof v === 'string')
  )
    throw Error('Missing run metadata.')
  const key = new Set()
  for (const r of run.rows) {
    const id = r.n_depth + '-' + r.n_gen
    if (
      key.has(id) ||
      !Number.isSafeInteger(r.n_depth) ||
      r.n_depth < 0 ||
      !Number.isFinite(r.avg_ts) ||
      r.avg_ts < 0.0001 ||
      r.avg_ts > 1e12 ||
      !Number.isFinite(r.stddev_ts) ||
      r.stddev_ts < 0 ||
      !Array.isArray(r.samples_ts) ||
      !r.samples_ts.length ||
      !r.samples_ts.every(Number.isFinite) ||
      typeof r.model_filename !== 'string' ||
      !((r.n_prompt === 512 && r.n_gen === 0) || (r.n_prompt === 0 && r.n_gen === 128))
    )
      throw Error('Unsupported or incomplete benchmark.')
    key.add(id)
  }
  if (!key.has('0-0') || stages(run).some((d) => !get(run, d) || !get(run, d, 0)))
    throw Error('Missing paired measurements.')
  return run
}

export function scoreTip(run, d, gen = 128) {
  const a = get(run, 0, gen).avg_ts,
    b = get(run, d, gen).avg_ts,
    pct = (100 * b) / a
  return `At ${num(d, 0)} prior tokens, ${gen ? 'decode' : 'prefill'} runs at ${num(b, 2)} ÷ ${num(a, 2)} = ${num(pct)}% of its empty-context speed. ${pct === 100 ? 'This is the baseline.' : num(Math.abs(100 - pct)) + '% ' + (pct < 100 ? 'slower' : 'faster') + '.'} This measures speed only.`
}
export function durationSeconds(row) {
  return row.avg_ns > 0 && Number.isFinite(row.avg_ns)
    ? row.avg_ns / 1e9
    : (row.n_prompt + row.n_gen) / row.avg_ts
}
export function duration(row) {
  const s = durationSeconds(row)
  return s < 1 ? num(s * 1000, 0) + ' ms' : num(s, 2) + ' s'
}
