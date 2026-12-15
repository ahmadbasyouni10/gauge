const positive = (n) => Number.isSafeInteger(n) && n > 0
const basename = (name) => name.split('/').at(-1)
const invalid = 'Choose a valid Gauge test plan exported from Models.'
const maxBytes = 1_000_000

function relative(name) {
  return (
    typeof name === 'string' &&
    name.length <= 500 &&
    name.isWellFormed() &&
    !/[\\:,<>"|?*\p{Cc}\p{Cf}]/u.test(name) &&
    name.split('/').every((part) => part && !part.startsWith('.') && part.trim() === part)
  )
}

function parse(text) {
  if (typeof text !== 'string') throw Error(invalid)
  if (text.length > maxBytes || new TextEncoder().encode(text).length > maxBytes)
    throw Error('Choose a test plan up to 1 MB.')
  let data
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw Error(invalid)
  }
  const { schema, options, plannedDownloadGB, variants } = data ?? {}
  if (
    schema !== 'gauge.candidates.v1' ||
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    !Number.isFinite(plannedDownloadGB) ||
    plannedDownloadGB < 0 ||
    !Array.isArray(variants) ||
    !variants.length ||
    variants.length > 5
  )
    throw Error(invalid)
  const { context = null, trialLimit = 5 } = options
  if (!positive(trialLimit) || trialLimit > 5 || variants.length > trialLimit) throw Error(invalid)
  if (context !== null && (!positive(context) || context > 2 ** 31)) throw Error(invalid)
  return { variants, context }
}

function trial(variant) {
  const { name, quant, bytes, files, status, selectionReason } = variant ?? {}
  if (
    status !== 'candidate' ||
    typeof selectionReason !== 'string' ||
    !selectionReason.trim() ||
    !relative(name) ||
    typeof quant !== 'string' ||
    !/^[\w-]{1,64}$/.test(quant) ||
    !positive(bytes) ||
    !Array.isArray(files) ||
    !files.length ||
    files.length > 256
  )
    throw Error(invalid)
  const sha256 = files.map((file) => {
    if (!relative(file?.name) || !positive(file.bytes)) throw Error(invalid)
    if (file.sha256 == null) return null
    if (typeof file.sha256 !== 'string' || !/^[a-f\d]{64}$/i.test(file.sha256)) throw Error(invalid)
    return file.sha256.toLowerCase()
  })
  if (files.reduce((sum, file) => sum + file.bytes, 0) !== bytes) throw Error(invalid)
  return { name: basename(name), quant, sha256 }
}

function identify({ files, bytes, name }, inventory) {
  const unavailable = (status, reason) => ({ path: null, status, reason })
  if (files.length > 32 || files.some((file) => !/\.gguf$/i.test(file.name)))
    return unavailable('unsupported', 'Choose a GGUF model with at most 32 parts.')

  // The planner exports one stem and a sequence of shards in load order.
  const first = files[0].name
  const extension = first.slice(-5)
  const split = files.length > 1 || first !== name + extension
  for (const [i, file] of files.entries()) {
    const number = String(i + 1).padStart(5, '0')
    const suffix = split ? '-' + number + '-of-' + String(files.length).padStart(5, '0') : ''
    if (file.name !== name + suffix + extension) throw Error(invalid)
  }

  // Never use the plan's folder or URL to break a tie between local copies.
  const target = basename(name) + extension
  const local = inventory.filter((entry) => entry?.name === target)
  const matches = local.filter(
    (entry) =>
      entry.complete === true &&
      relative(entry.path) &&
      basename(entry.path) === basename(first) &&
      entry.shards === files.length &&
      entry.expectedShards === files.length &&
      entry.bytes === bytes &&
      (entry.fileBytes === undefined ||
        (Array.isArray(entry.fileBytes) &&
          entry.fileBytes.length === files.length &&
          files.every((file, i) => file.bytes === entry.fileBytes[i]))),
  )
  if (matches.length > 1)
    return unavailable('ambiguous', 'Several installed copies match. Choose a copy manually.')
  if (!matches.length) {
    if (!local.length) return unavailable('missing', 'No installed file with this name.')
    if (local.every((entry) => entry.complete === false))
      return unavailable('missing', 'The installed model is incomplete. Check all parts.')
    return unavailable('mismatch', 'The installed filenames, parts or sizes differ from the plan.')
  }
  const [match] = matches
  const sizes =
    files.length > 1 && !match.fileBytes
      ? 'Only the combined size is available. Verify individual part sizes.'
      : 'Filenames and sizes match.'
  const hashes = files.filter((file) => file.sha256).length
  const verification = hashes
    ? `SHA-256 verification pending for ${hashes} of ${files.length} files.`
    : 'No SHA-256 in the plan. Verify the source before running.'
  return { path: match.path, status: 'ready', reason: sizes + ' ' + verification }
}

export function matchPlan(text, inventory) {
  if (!Array.isArray(inventory) || inventory.length > 4096) throw Error('Refresh the local inventory.')
  const { variants, context } = parse(text)
  const items = variants.map((variant) => ({ ...trial(variant), ...identify(variant, inventory) }))
  const paths = items.map((item) => item.path)
  for (const item of items) {
    if (!item.path || paths.indexOf(item.path) === paths.lastIndexOf(item.path)) continue
    item.status = 'ambiguous'
    item.path = null
    item.reason = 'Several trials match the same local copy. Verify each source first.'
  }
  return { items, context }
}
