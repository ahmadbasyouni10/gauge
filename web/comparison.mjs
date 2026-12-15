import { durationSeconds, get, num, stages } from './data.mjs'

const controls = [
  ['Benchmark builds', ['build_commit', 'build_number']],
  ['Processors or backends', ['cpu_info', 'gpu_info', 'backends']],
  ['Batch sizes', ['n_batch', 'n_ubatch']],
  ['CPU settings', ['n_threads', 'cpu_mask', 'cpu_strict', 'poll']],
  ['Attention or cache settings', ['type_k', 'type_v', 'flash_attn', 'no_kv_offload']],
  ['Device settings', ['main_gpu', 'split_mode', 'tensor_split', 'tensor_buft_overrides']],
  [
    'Runtime settings',
    [
      'load_mode',
      'lazy_mode',
      'embeddings',
      'no_op_offload',
      'no_host',
      'repack',
      'fit_target',
      'fit_min_ctx',
    ],
  ],
]
const offload = ['n_gpu_layers', 'n_cpu_moe']
const distinct = (items) => new Set(items).size > 1
const clean = (v) => (typeof v === 'string' ? v.trim() : v)
const signature = (row, fields) => JSON.stringify(fields.map((key) => clean(row[key])))
const positive = (v) => Number.isFinite(v) && v > 0

function gpuIdentity(gpus) {
  return JSON.stringify(
    gpus.map((gpu) => {
      const parts = gpu.split(',').map(clean)
      // The second nvidia-smi column is a changing memory reading.
      if (parts.length === 4 && /^\d+(?: MiB)?$/.test(parts[1])) parts.splice(1, 1)
      return parts
    }),
  )
}

function fixedArgs(run) {
  const args = run.meta.args
  const fixed = []
  for (let i = 0; i < args.length; i++) {
    if (['-ngl', '--gpu-layers', '--n-gpu-layers', '-ncmoe', '--n-cpu-moe'].includes(args[i])) i++
    else if (args[i] === '--device' && args[i + 1] === 'none' && run.rows[0]?.n_gpu_layers === 0) i++
    else fixed.push(args[i])
  }
  return JSON.stringify(fixed)
}

function checkRun(run, issues) {
  const { meta, rows } = run
  const first = rows[0]
  if (
    !first ||
    !clean(meta.profile) ||
    !clean(first.build_commit) ||
    !clean(first.cpu_info) ||
    !clean(first.backends) ||
    !first.model_filename ||
    !positive(first.n_threads) ||
    !positive(first.n_batch) ||
    !positive(first.n_ubatch) ||
    !first.type_k ||
    !first.type_v ||
    first.flash_attn == null ||
    !Number.isInteger(first.n_gpu_layers)
  )
    issues.add('Essential benchmark settings are missing.')
  if (
    distinct(
      rows.map((r) => signature(r, ['model_filename', 'model_size', 'model_type', 'model_n_params'])),
    )
  )
    issues.add('A run mixes different models.')
  if (distinct(rows.map((r) => signature(r, offload)))) issues.add('Offload changed within a run.')
  const depths = stages(run)
  for (const d of depths) {
    const pre = get(run, d, 0),
      gen = get(run, d)
    if (pre?.n_prompt !== 512 || gen?.n_prompt !== 0 || rows.length !== 2 * depths.length)
      issues.add('Each depth needs one 512-token read and one 128-token generation.')
  }
  if (
    rows.some(
      (r) =>
        !positive(r.avg_ts) ||
        !r.samples_ts.every(positive) ||
        (r.samples_ns != null &&
          (!Array.isArray(r.samples_ns) ||
            r.samples_ns.length !== r.samples_ts.length ||
            !r.samples_ns.every(positive))),
    )
  )
    issues.add('A measurement has missing or invalid samples.')
  const params = meta.parameters
  if (
    (params &&
      (JSON.stringify(params.depths) !== JSON.stringify(depths) ||
        params.repeats !== first?.samples_ts.length ||
        (params.threads && params.threads !== first?.n_threads) ||
        params.layers !== first?.n_gpu_layers ||
        params.cpuExperts !== (first?.n_cpu_moe ?? 0) ||
        (params.cache && (params.cache !== first?.type_k || params.cache !== first?.type_v)))) ||
    (meta.build &&
      (meta.build.commit !== first?.build_commit || meta.build.number !== first?.build_number))
  )
    issues.add('Recorded settings disagree with the benchmark output.')
  return depths
}

function metrics(run, depth, index) {
  const read = get(run, depth, 0),
    write = get(run, depth)
  const pre = read?.n_prompt === 512 && positive(read.avg_ts) ? read : null
  const gen = write?.n_prompt === 0 && positive(write.avg_ts) ? write : null
  const variation = gen && gen.samples_ts.length > 1 ? (100 * gen.stddev_ts) / gen.avg_ts : null
  return {
    id: run.id ?? index,
    model: run.rows[0]?.model_filename.split(/[\\/]/).pop() || 'Unknown model',
    prefill: pre?.avg_ts ?? null,
    decode: gen?.avg_ts ?? null,
    readMs: pre ? 1000 * durationSeconds(pre) : null,
    writeMs: gen ? 1000 * durationSeconds(gen) : null,
    variation: Number.isFinite(variation) ? variation : null,
    fastest: false,
  }
}

export function compareRuns(runs, depth = 0) {
  if (
    !Array.isArray(runs) ||
    runs.length < 2 ||
    runs.length > 5 ||
    !Number.isSafeInteger(depth) ||
    depth < 0
  )
    throw new RangeError('Choose two to five runs and a nonnegative context depth.')
  const issues = new Set()
  const warnings = []
  const schedules = runs.map((run) => checkRun(run, issues))
  const depths = schedules[0].filter((d) => schedules.every((schedule) => schedule.includes(d)))
  const rows = runs.map((run, i) => metrics(run, depth, i))
  const all = runs.flatMap((run) => run.rows)
  if (new Set(rows.map((row) => row.id)).size !== runs.length || new Set(runs).size !== runs.length)
    issues.add('Choose distinct runs.')
  if (!depths.includes(depth)) issues.add('The selected depth was not measured in every run.')
  if (distinct(schedules.map((ds) => ds.join(',')))) issues.add('Context depth schedules differ.')
  if (distinct(runs.map((run) => clean(run.meta.profile)))) issues.add('Desktop profiles differ.')
  if (
    distinct(runs.map((run) => signature(run.meta, ['os', 'totalKiB']))) ||
    distinct(runs.map((run) => gpuIdentity(run.meta.gpu)))
  )
    issues.add('System or GPU metadata differs.')
  if (distinct(all.map((row) => row.samples_ts.length))) issues.add('Sample counts differ.')
  for (const [name, fields] of controls)
    if (distinct(all.map((row) => signature(row, fields)))) issues.add(name + ' differ.')
  const devices = all.map((r) => (r.n_gpu_layers === 0 && r.devices === 'none' ? 'auto' : r.devices))
  if (distinct(devices)) issues.add('Device settings differ.')
  if (distinct(runs.map(fixedArgs))) issues.add('Benchmark arguments differ.')
  if (distinct(runs.map((run) => signature(run.rows[0] ?? {}, offload))))
    warnings.push(
      'GPU layer or CPU expert counts differ. Compare whole configurations, including offload.',
    )
  if (all.some((row) => row.samples_ts.length === 1))
    warnings.push('One sample cannot show run-to-run variation.')
  if (issues.size)
    return {
      comparable: false,
      warnings: [...issues, ...warnings],
      rows,
      depths,
      summary: 'Conditions differ or are incomplete. Rates are shown without a ranking.',
    }
  const best = Math.max(...rows.map((row) => row.decode))
  const digits = best < 0.01 ? 4 : 2
  for (const row of rows) row.fastest = row.decode === best
  const leaders = rows.filter((row) => row.fastest)
  if (leaders.length === 1) {
    const leader = rows.indexOf(leaders[0])
    const samples = runs.map((run) => get(run, depth).samples_ts)
    const low = samples[leader].reduce((a, b) => Math.min(a, b))
    const high = samples[leader].reduce((a, b) => Math.max(a, b))
    if (
      samples.some(
        (values, i) => i !== leader && values.some((v) => v >= low) && values.some((v) => v <= high),
      )
    )
      warnings.push('Observed decode ranges overlap. Repeat in reverse order before choosing.')
    else if (rows.some((row, i) => i !== leader && num(row.decode, digits) === num(best, digits)))
      warnings.push('The top rates round to the same value. Repeat before choosing.')
  }
  const result =
    leaders.length > 1 ? leaders.length + ' runs tied for fastest decode' : 'Highest measured decode'
  return {
    comparable: true,
    warnings,
    rows,
    depths,
    summary:
      result + ' at ' + num(best, digits) + ' tokens/s. Speed alone does not measure answer quality.',
  }
}
