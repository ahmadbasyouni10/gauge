const GiB = 2 ** 30
const runtimeAllowance = GiB

// FP16 keys and values, one sequence. Windowed layers keep only recent tokens.
const kv = (layers, heads, width, tokens) => 2 * 2 * layers * heads * width * tokens
const qwen35 = (tokens) => kv(8, 4, 256, tokens)
const gptOss = (tokens) => kv(12, 8, 64, tokens + Math.min(tokens, 128))
const gemma = (tokens) => kv(8, 1, 512, tokens) + kv(40, 8, 256, Math.min(tokens, 1024))

// Byte lengths from the Hub's file metadata. Text inference excludes vision projectors.
const catalog = {
  small: {
    name: 'Qwen3.5-4B',
    quant: 'Q4_K_M',
    bytes: 2740937888,
    cache: qwen35,
    repo: 'unsloth/Qwen3.5-4B-GGUF',
    note: 'Smallest download and memory footprint.',
  },
  base: {
    name: 'Qwen3.5-9B',
    quant: 'Q4_K_M',
    bytes: 5680522464,
    cache: qwen35,
    repo: 'unsloth/Qwen3.5-9B-GGUF',
    note: 'General coding and chat baseline.',
  },
  precision: {
    name: 'Qwen3.5-9B',
    quant: 'Q8_0',
    bytes: 9527502048,
    cache: qwen35,
    repo: 'unsloth/Qwen3.5-9B-GGUF',
    note: 'Compare precision against the same 9B model at Q4.',
  },
  gemma: {
    name: 'Gemma 4 12B IT',
    quant: 'Q4_K_M',
    bytes: 7121861440,
    cache: gemma,
    repo: 'unsloth/gemma-4-12b-it-GGUF',
    stem: 'gemma-4-12b-it',
    note: 'Alternative instruction model for a cross-family comparison.',
  },
  reasoning: {
    name: 'GPT-OSS-20B',
    quant: 'MXFP4',
    bytes: 12109566624,
    cache: gptOss,
    repo: 'ggml-org/gpt-oss-20b-GGUF',
    stem: 'gpt-oss-20b',
    maxContext: 131072,
    note: 'Reasoning candidate. Include thinking time in latency tests.',
  },
  coder: {
    name: 'Qwen3-Coder-30B-A3B',
    quant: 'Q4_K_M',
    bytes: 18556689568,
    cache: (tokens) => kv(48, 4, 128, tokens),
    repo: 'unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF',
    stem: 'Qwen3-Coder-30B-A3B-Instruct',
    note: 'Code-specialized MoE. Test tool calls with your chosen harness.',
  },
}

// These are trial orders, not measured quality scores.
const trials = {
  code: ['coder', 'precision', 'base', 'reasoning', 'gemma', 'small'],
  agent: ['coder', 'reasoning', 'precision', 'base', 'gemma', 'small'],
  math: ['reasoning', 'precision', 'base', 'gemma', 'coder', 'small'],
  chat: ['gemma', 'precision', 'base', 'small', 'reasoning', 'coder'],
}
const round = (n) => Math.round(n * 100) / 100

export function plan({
  gpuGiB,
  ramGiB,
  reserveGiB = 0,
  context = 16384,
  workload = 'code',
  priority = 'balanced',
  models = [],
  downloadGB = Infinity,
}) {
  if (
    !Object.hasOwn(trials, workload) ||
    !['balanced', 'speed', 'quality'].includes(priority) ||
    !(Number.isFinite(downloadGB) || downloadGB === Infinity) ||
    ![gpuGiB, ramGiB, reserveGiB].every((n) => Number.isFinite(n) && n >= 0) ||
    !Number.isSafeInteger(context) ||
    context < 1 ||
    !(downloadGB >= 0)
  ) {
    throw new RangeError('Check the memory, context, and download limits.')
  }
  const available = Math.max(0, gpuGiB - reserveGiB)
  const files = new Set(models.map((path) => path.split(/[\\/]/).pop().toLowerCase()))
  const candidates = trials[workload].map((id) => {
    const m = catalog[id]
    const filename = (m.stem ?? m.name) + '-' + m.quant + '.gguf'
    const installed = files.has(filename.toLowerCase())
    const cost = installed ? 0 : m.bytes / 1e9
    const size = (m.bytes + runtimeAllowance + m.cache(context)) / GiB
    const placement =
      size <= available
        ? 'GPU'
        : size > available + ramGiB
          ? 'No fit'
          : available > 0
            ? 'Hybrid'
            : 'CPU'
    const issues = []
    if (context > (m.maxContext ?? 262144)) issues.push('Context exceeds the native limit.')
    if (placement === 'No fit') issues.push('Estimated memory exceeds the available budget.')
    if (cost > downloadGB) issues.push('Download exceeds your limit.')
    return {
      name: m.name,
      quant: m.quant,
      installed,
      downloadGB: Math.ceil(cost * 100) / 100,
      weightsGiB: round(m.bytes / GiB),
      estimatedGiB: round(size),
      placement,
      reason: issues.length ? issues.join(' ') : m.note,
      url: 'https://huggingface.co/' + m.repo + '/blob/main/' + filename,
      eligible: !issues.length,
    }
  })

  // Stable sort leaves workload order intact for equally suitable candidates.
  const tier = { GPU: 0, Hybrid: 1, CPU: 2, 'No fit': 3 }
  return candidates.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1
    if (priority === 'quality') return 0
    if (a.placement !== b.placement) return tier[a.placement] - tier[b.placement]
    if (priority === 'speed') return a.estimatedGiB - b.estimatedGiB
    return Number(b.installed) - Number(a.installed)
  })
}

const hub = 'https://huggingface.co'
const validRepo = (id) =>
  typeof id === 'string' && /^[\w-][\w.-]{0,95}\/[\w-][\w.-]{0,95}$/.test(id) && !id.includes('..')
const revision = (s) => typeof s === 'string' && /^[a-f0-9]{40}$/i.test(s)
const caption = (s) =>
  typeof s === 'string' &&
  s.length <= 180 &&
  s.isWellFormed() &&
  !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(s)
    ? s
    : null
const integer = (x) => Number.isSafeInteger(x) && x > 0

async function request(url, signal, limit = 4 * 1024 * 1024) {
  try {
    return await readMetadata(url, signal, limit)
  } catch (error) {
    if (signal?.aborted) throw error
    if (error.name === 'TimeoutError') throw Error('Hub request timed out. Try again.')
    if (error instanceof SyntaxError) throw Error('Hugging Face returned invalid metadata.')
    if (error instanceof TypeError)
      throw Error(
        'The browser could not read Hugging Face metadata. Check your connection or browser restrictions, or open a local GGUF.',
      )
    throw error
  }
}

// Request only public metadata, never the model payload or executable repository code.
async function readMetadata(url, signal, limit) {
  const timeout = AbortSignal.timeout(15000)
  const response = await fetch(url, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  })
  if (!response.ok) {
    if (response.status === 401 || response.status === 403)
      throw Error(
        'Anonymous access denied (HTTP ' + response.status + '). Check access or open a local GGUF.',
      )
    if (response.status === 429)
      throw Error('Hugging Face rate limit reached. Wait a few minutes and try again.')
    throw Error('Hugging Face returned HTTP ' + response.status + '. Check the public model ID.')
  }
  if (!response.body) throw Error('No metadata returned.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let data = '',
    size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      throw Error('Metadata is too large for a browser preview.')
    }
    data += decoder.decode(value, { stream: true })
  }
  return { data: JSON.parse(data + decoder.decode()), commit: response.headers.get('x-repo-commit') }
}

export async function searchHub(query, signal) {
  const term = query.trim()
  if (!term) return []
  if (term.length > 200) throw Error('Use at most 200 characters for a search.')
  const url = new URL(hub + '/api/models')
  url.search = new URLSearchParams({
    filter: 'gguf',
    search: term,
    limit: '15',
    sort: 'downloads',
    direction: '-1',
  })
  const { data } = await request(url, signal)
  if (!Array.isArray(data)) throw Error('Invalid Hub search response.')
  return data
    .filter((r) => r && !r.private && !r.disabled && validRepo(r.id))
    .slice(0, 15)
    .map((r) => ({
      name: r.id,
      url: hub + '/' + r.id,
      downloads: integer(r.downloads) ? r.downloads : 0,
    }))
}

const auxiliary =
  /(?:^|[-_.\/])(?:mmproj|projector|vision|encoder|vocab|tokenizer|imatrix|ngram|mtp|adapter|lora|eagle\d*|draft|clip|controlnet|vae)(?:[-_.\/]|$)/i
const sharded = /^(.+)-(\d{5})-of-(\d{5})$/i
const quantization =
  /(?:^|[-_.\/])((?:UD[-_])?(?:I?Q\d+|TQ\d+|BF16|F(?:16|32|64)|MXFP[46]|NVFP4)(?:_[a-z0-9]+)*)$/i

function variantGroups(files) {
  const groups = new Map()
  let skipped = 0
  for (const f of files) {
    const path = f?.path
    if (typeof path !== 'string' || !path.toLowerCase().endsWith('.gguf')) continue
    if (
      path.length > 500 ||
      path.split('/').some((c) => !caption(c) || c === '.' || c === '..') ||
      path.includes('\\') ||
      auxiliary.test(path)
    ) {
      skipped++
      continue
    }
    const stem = path.slice(0, -5)
    const split = stem.match(sharded)
    const name = split?.[1] ?? stem
    const total = split ? Number(split[3]) : 1
    const index = split ? Number(split[2]) : 1
    const key = JSON.stringify([name, total, !!split])
    if (!groups.has(key))
      groups.set(key, {
        name,
        total,
        files: [],
        quant: name.match(quantization)?.[1]?.toUpperCase() ?? 'Unknown',
      })
    const group = groups.get(key)
    if (!split && /\d+-of-\d+$/i.test(stem)) group.error = 'Unrecognized shard numbering.'
    group.files.push({ ...f, index })
  }
  for (const g of groups.values()) {
    g.files.sort((a, b) => a.index - b.index)
    if (g.total !== g.files.length || g.files.some((f, i) => f.index !== i + 1))
      g.error = 'Missing or duplicate shards. Check the publisher’s instructions.'
    const bytes = g.files.every((f) => integer(f.bytes))
      ? g.files.reduce((n, f) => n + f.bytes, 0)
      : null
    if (!integer(bytes)) g.error = 'File size missing or inconsistent.'
    g.bytes = g.error ? null : bytes
  }
  return { variants: [...groups.values()], skipped }
}

function targetBase(record) {
  const listed = record.cardData?.base_model
  const tagged = Array.isArray(record.tags)
    ? record.tags
        .filter((s) => typeof s === 'string' && s.startsWith('base_model:'))
        .map((s) => s.slice(11))
    : []
  const ids = new Set([...(Array.isArray(listed) ? listed : [listed]), ...tagged].filter(validRepo))
  return ids.size === 1 ? [...ids][0] : null
}

function normalizeArch(s) {
  return caption(s)?.toLowerCase().replace(/[_-]/g, '').replace(/text$/, '')
}

export async function inspectHub(id, signal) {
  if (!validRepo(id)) throw Error('Enter a public owner/model ID.')
  const { data: m } = await request(new URL(hub + '/api/models/' + id + '?blobs=true'), signal)
  if (
    !m ||
    !validRepo(m.id) ||
    m.id.toLowerCase() !== id.toLowerCase() ||
    m.private ||
    m.disabled ||
    !revision(m.sha) ||
    !Array.isArray(m.siblings)
  )
    throw Error('This repository has no usable public snapshot.')
  const { variants, skipped } = variantGroups(
    m.siblings.map((f) => ({
      path: f?.rfilename,
      bytes:
        f?.lfs?.size != null && f.size != null && f.lfs.size !== f.size
          ? null
          : (f?.size ?? f?.lfs?.size),
      sha256:
        typeof f?.lfs?.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(f.lfs.sha256)
          ? f.lfs.sha256
          : null,
    })),
  )
  if (!variants.length) throw Error('No text model GGUF files were found.')
  const arch = caption(m.gguf?.architecture)
  const license = caption(m.cardData?.license)
  const source = {
    id: m.id,
    revision: m.sha,
    architecture: arch,
    license,
    variants,
    skipped,
    gated: !!m.gated,
    url: hub + '/' + m.id + '/tree/' + m.sha,
    maxContext: integer(m.gguf?.context_length) ? m.gguf.context_length : null,
    task: caption(m.pipeline_tag),
    tags: Array.isArray(m.tags) ? m.tags.map(caption).filter(Boolean).slice(0, 100) : [],
  }
  if (
    m.siblings.some(
      (f) => typeof f?.rfilename === 'string' && /(?:^|[-_.\/])ngram[-_.\/]/i.test(f.rfilename),
    )
  ) {
    source.tableHint =
      'Separate n-gram tables are listed. Follow the publisher’s mapping and inspect the assembled local shards together.'
  }
  const base = targetBase(m)
  if (!base)
    source.warning = 'The repository does not identify a single base model. Inspect a local GGUF.'
  if (base && variants.some((v) => !v.error)) {
    try {
      const { data, commit } = await request(
        new URL(hub + '/' + base + '/raw/main/config.json'),
        signal,
        512 * 1024,
      )
      const config = data?.text_config ?? data
      const type = caption(config?.model_type)
      if (!revision(commit)) source.warning = 'The base configuration revision could not be verified.'
      else if (!normalizeArch(arch) || !normalizeArch(type))
        source.warning = 'Missing architecture in the GGUF metadata or base configuration.'
      else if (normalizeArch(type) !== normalizeArch(arch))
        source.warning =
          'Architecture labels differ. GGUF reports ' +
          arch +
          ' and the base configuration reports ' +
          type +
          '.'
      else {
        source.config = config
        source.configUrl = hub + '/' + base + '/blob/' + commit + '/config.json'
      }
    } catch (e) {
      if (signal?.aborted) throw e
      source.warning = 'Base configuration unavailable. ' + e.message
    }
  }
  return source
}

export function fromLocal(files) {
  const { variants, skipped } = variantGroups(files)
  const sources = variants.map((v) => {
    const first = v.files[0].header
    if (
      !first?.architecture ||
      typeof first.architecture !== 'string' ||
      (first.type && first.type !== 'model') ||
      /^(clip|adapter|vocab)$/i.test(first.architecture)
    )
      v.error ??= 'No model header in the first file.'
    const tensors = v.files.reduce((n, f) => n + f.header.tensors, 0)
    for (const { index, header: h } of v.files) {
      if (
        (h.parts ?? 1) !== v.total ||
        (h.index ?? 0) !== index - 1 ||
        (h.totalTensors != null && h.totalTensors !== tensors) ||
        (h.architecture && h.architecture !== first?.architecture)
      )
        v.error ??= 'The shard headers disagree with the filenames or tensor count.'
    }
    return {
      id: v.name,
      local: true,
      architecture: caption(first?.architecture),
      config: first?.config,
      license: caption(first?.license),
      variants: [v],
      maxContext: first?.config?.max_position_embeddings,
    }
  })
  return { sources, skipped }
}
// One sequence with half-precision keys and values. Only use explicitly supported cache layouts.
const architectures = new Set([
  'qwen2',
  'qwen2moe',
  'qwen3',
  'qwen3moe',
  'qwen35',
  'qwen35moe',
  'llama',
  'mistral',
  'mixtral',
  'gptoss',
  'phi3',
  'gemma',
])
export function cacheShape(c, tokens) {
  const arch = normalizeArch(c?.model_type)
  if (!architectures.has(arch) || c.specialized || c.kv_lora_rank || !integer(tokens)) return null
  const layers = c.num_hidden_layers,
    heads = c.num_key_value_heads
  const key = c.head_dim ?? c.hidden_size / c.num_attention_heads,
    value = c.value_head_dim ?? key
  if (![layers, heads, key, value].every((n) => integer(n) && n <= 65536)) return null
  let full = layers,
    windowed = 0
  if (c.layer_types != null) {
    if (
      !Array.isArray(c.layer_types) ||
      c.layer_types.length !== layers ||
      c.layer_types.some(
        (t) => !['full_attention', 'linear_attention', 'sliding_attention'].includes(t),
      )
    )
      return null
    full = c.layer_types.filter((t) => t === 'full_attention').length
    windowed = c.layer_types.filter((t) => t === 'sliding_attention').length
  } else if (c.full_attention_interval != null) {
    if (!integer(c.full_attention_interval)) return null
    full = Math.floor(layers / c.full_attention_interval)
  } else if (c.recurrent || ['qwen35', 'qwen35moe'].includes(arch)) return null
  if ((!full && !windowed) || (windowed && !integer(c.sliding_window))) return null
  const window = windowed ? Math.min(tokens, c.sliding_window) : 0
  const bytes = 2 * heads * (key + value) * (full * tokens + windowed * window)
  if (!integer(bytes)) return null
  return { bytes, heads, key, value, layers, full, windowed, window, linear: layers - full - windowed }
}

const workloadHints = {
  code: /(?:^|[^a-z])(?:code|coder|coding|devstral|programming)(?:[^a-z]|$)/i,
  agent: /(?:^|[^a-z])(?:agent|agentic|tool|tools|function.calling)(?:[^a-z]|$)/i,
  chat: /(?:^|[^a-z])(?:chat|instruct|it|conversation)(?:[^a-z]|$)/i,
  math: /(?:^|[^a-z])(?:math|reasoning|r1)(?:[^a-z]|$)/i,
}

export function compareVariants(
  sources,
  {
    gpuGiB = 0,
    ramGiB = 0,
    reserveGiB = 0,
    hostReserveGiB = 0,
    memory = 'discrete',
    context = 16384,
    downloadGB = Infinity,
    workload = 'code',
    priority = 'balanced',
  } = {},
) {
  if (
    ![gpuGiB, ramGiB, reserveGiB, hostReserveGiB].every(
      (n) => Number.isFinite(n) && n >= 0 && n <= 1e6,
    ) ||
    !integer(context) ||
    context > 2 ** 31 ||
    !(downloadGB === Infinity || (Number.isFinite(downloadGB) && downloadGB >= 0)) ||
    !Object.hasOwn(workloadHints, workload) ||
    !['balanced', 'quality', 'speed'].includes(priority) ||
    !['discrete', 'unified', 'cpu'].includes(memory)
  )
    throw new RangeError('Check the memory, context and download limits.')
  const gpu = memory === 'discrete' ? Math.max(0, gpuGiB - reserveGiB) : 0
  const host = Math.max(0, ramGiB - hostReserveGiB)
  const budget = host + gpu
  const rows = sources.flatMap((source) => {
    const cfg = source.config
    const cache = cacheShape(cfg, context)
    const type = caption(cfg?.model_type) || caption(source.architecture)
    const cacheIssue =
      source.warning ||
      (type && !architectures.has(normalizeArch(type))
        ? 'Gauge cannot estimate the cache for ' + type + ' yet.'
        : 'Cache layout unknown. Check the model configuration.')
    const limits = [source.maxContext, cfg?.max_position_embeddings].filter(integer)
    const maxContext = limits.length ? Math.min(...limits) : null
    const experts = cfg?.num_experts ?? cfg?.num_local_experts
    const active = cfg?.num_experts_per_tok
    const moe = integer(experts)
      ? integer(active) && active <= experts
        ? active + ' of ' + experts + ' experts'
        : experts + ' experts'
      : /moe|mixtral|gptoss/i.test(normalizeArch(source.architecture))
        ? 'MoE'
        : null
    const signals = workloadHints[workload].test([source.id, ...(source.tags ?? [])].join(' '))
    return source.variants.map((variant) => {
      const blocked = [],
        review = []
      const { bytes, error } = variant
      const download = source.local ? 0 : bytes == null ? null : bytes / 1e9
      const estimate = bytes == null || !cache ? null : (bytes + cache.bytes + runtimeAllowance) / GiB
      const floor = bytes == null ? 0 : bytes / GiB
      let placement = 'Check'
      if (error) blocked.push(error)
      if (!source.local && download != null && download > downloadGB)
        blocked.push('Above download limit.')
      if (maxContext && context > maxContext) blocked.push('Above published context.')
      if (!cache) review.push(cacheIssue)
      if (!maxContext) review.push('Context limit unknown.')
      if (source.gated) review.push('Publisher approval may be required.')
      if (
        source.task &&
        !['text-generation', 'image-text-to-text', 'text2text-generation', 'any-to-any'].includes(
          source.task,
        )
      )
        review.push('Check the task type.')
      if (estimate != null) {
        if (estimate > budget) blocked.push('Above resident memory budget.')
        else if (memory === 'unified') placement = 'Unified'
        else if (gpu === 0) placement = 'CPU'
        else if (estimate <= gpu) placement = 'GPU'
        else placement = 'Hybrid'
      } else if (floor > budget) review.push('File exceeds the memory budget. Check memory mapping.')
      const status = blocked.length ? 'excluded' : review.length ? 'review' : 'candidate'
      return {
        source,
        variant,
        cache,
        maxContext,
        moe,
        signals,
        download,
        estimate,
        placement,
        status,
        reason: (blocked.length ? blocked : review).join(' '),
        gpu,
        host,
        headroom: estimate == null ? null : (placement === 'GPU' ? gpu : budget) - estimate,
      }
    })
  })
  const tiers = { candidate: 0, review: 1, excluded: 2 }
  const rank = (r) => Number(r.placement === 'Hybrid')
  const footprint = (r) => r.estimate ?? (r.variant.bytes ?? Infinity) / GiB
  const trialFormat = (r) =>
    r.variant.quant === 'Q4_K_M' ? 0 : /^(UD[-_])?I?Q[45](?:_|$)/.test(r.variant.quant) ? 1 : 2
  return rows.sort(
    (a, b) =>
      tiers[a.status] - tiers[b.status] ||
      (priority === 'speed' ? footprint(a) - footprint(b) : 0) ||
      (priority === 'quality' ? 0 : rank(a) - rank(b)) ||
      Number(b.signals) - Number(a.signals) ||
      Number(!!b.source.local) - Number(!!a.source.local) ||
      rank(a) - rank(b) ||
      trialFormat(a) - trialFormat(b) ||
      footprint(a) - footprint(b) ||
      a.variant.name.localeCompare(b.variant.name),
  )
}

// Search within the published context, allowing different saturation points for windowed layers.
export function contextCeiling(row, availableGiB) {
  if (
    !row.cache ||
    !row.maxContext ||
    !row.variant.bytes ||
    !Number.isFinite(availableGiB) ||
    availableGiB < 0
  )
    return null
  const allowed = availableGiB * GiB - row.variant.bytes - runtimeAllowance
  let lo = 0,
    hi = Math.min(2 ** 31, row.maxContext)
  while (lo < hi) {
    const mid = lo + Math.ceil((hi - lo) / 2)
    const shape = cacheShape(row.source.config, mid)
    if (shape && shape.bytes <= allowed) lo = mid
    else hi = mid - 1
  }
  return lo
}
