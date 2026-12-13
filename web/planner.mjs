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

export async function searchHub(query, signal) {
  const term = query.trim()
  if (!term) return []
  const url = new URL('https://huggingface.co/api/models')
  url.search = new URLSearchParams({
    filter: 'gguf',
    search: term,
    limit: '15',
    sort: 'downloads',
    direction: '-1',
  })
  const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!response.ok) throw new Error('Hugging Face search returned HTTP ' + response.status)
  const records = await response.json()
  return records
    .filter((r) => !r.private && /^[\w.-]+\/[\w.-]+$/.test(r.id))
    .map((r) => ({ name: r.id, url: 'https://huggingface.co/' + r.id, downloads: r.downloads ?? 0 }))
}
