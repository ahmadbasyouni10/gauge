const width = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8]
const maxHeader = 16 * 1024 * 1024
const text = new TextDecoder('utf-8', { fatal: true })

class NeedMore extends Error {}

// GGUF v2 and v3 use length-prefixed strings and little-endian metadata by default.
// Skip tokenizer strings and tensor payloads. Only short labels and integer fields leave the reader.
function parse(buffer, fileBytes) {
  const view = new DataView(buffer)
  let offset = 0
  function take(n) {
    if (!Number.isSafeInteger(n) || n < 0 || n > maxHeader - offset || n > fileBytes - offset)
      throw Error('GGUF header is truncated or exceeds the 16 MiB scan limit.')
    const start = offset
    offset += n
    if (offset > buffer.byteLength) throw new NeedMore()
    return start
  }
  const u32 = () => view.getUint32(take(4), true)
  const u64 = () => Number(view.getBigUint64(take(8), true))
  function str(limit) {
    const n = u64()
    const start = take(n)
    return n <= limit ? text.decode(new Uint8Array(buffer, start, n)) : undefined
  }
  function scalar(type) {
    if (type === 8) return str(512)
    if (type === 9) {
      const kind = u32()
      const count = u64()
      if (kind >= width.length || kind === 9 || count > 2_000_000)
        throw Error('Unsupported GGUF array.')
      if (kind === 8) for (let i = 0; i < count; i++) take(u64())
      else take(width[kind] * count)
      return undefined
    }
    if (type >= width.length) throw Error('Unknown GGUF field type.')
    const pos = take(width[type])
    switch (type) {
      case 0:
        return view.getUint8(pos)
      case 1:
        return view.getInt8(pos)
      case 2:
        return view.getUint16(pos, true)
      case 3:
        return view.getInt16(pos, true)
      case 4:
        return view.getUint32(pos, true)
      case 5:
        return view.getInt32(pos, true)
      case 10:
        return Number(view.getBigUint64(pos, true))
      case 11:
        return Number(view.getBigInt64(pos, true))
    }
  }
  if (u32() !== 0x46554747 || ![2, 3].includes(u32()))
    throw Error('Choose a little-endian GGUF v2 or v3 file.')
  const tensors = u64(),
    count = u64()
  if (!tensors || tensors > 1e7 || count > 65536) throw Error('Invalid tensor or metadata count.')
  const fields = new Map()
  for (let i = 0; i < count; i++) {
    const key = str(4096)
    if (!key || fields.has(key)) throw Error('Invalid or repeated GGUF field.')
    fields.set(key, scalar(u32()))
  }
  // Each tensor descriptor has at least a name length, dimension count, type and offset.
  if (offset + 24 * tensors >= fileBytes) throw Error('GGUF has a truncated tensor directory.')
  const arch = fields.get('general.architecture')
  const field = (k) => fields.get(arch + '.' + k)
  const has = (k) => fields.has(arch + '.' + k)
  return {
    name: fields.get('general.name'),
    type: fields.get('general.type'),
    architecture: arch,
    license: fields.get('general.license'),
    index: fields.get('split.no'),
    parts: fields.get('split.count'),
    totalTensors: fields.get('split.tensors.count'),
    tensors,
    config: {
      model_type: arch,
      max_position_embeddings: field('context_length'),
      num_hidden_layers: field('block_count'),
      hidden_size: field('embedding_length'),
      num_attention_heads: field('attention.head_count'),
      num_key_value_heads: field('attention.head_count_kv'),
      head_dim: field('attention.key_length'),
      value_head_dim: field('attention.value_length'),
      full_attention_interval: field('full_attention_interval'),
      num_experts: field('expert_count'),
      num_experts_per_tok: field('expert_used_count'),
      sliding_window: field('attention.sliding_window'),
      specialized:
        has('attention.indexer.top_k') ||
        has('attention.compress_ratios') ||
        has('attention.kv_lora_rank') ||
        has('ple.ngram_size'),
      recurrent: has('ssm.state_size'),
    },
  }
}

export async function readHeader(file) {
  if (!Number.isSafeInteger(file.size) || file.size < 24) throw Error('GGUF header is too short.')
  for (const limit of [65536, maxHeader]) {
    const buffer = await file.slice(0, Math.min(file.size, limit)).arrayBuffer()
    try {
      return parse(buffer, file.size)
    } catch (e) {
      if (!(e instanceof NeedMore)) throw e
    }
  }
  throw Error('GGUF metadata exceeds the scan limit.')
}
