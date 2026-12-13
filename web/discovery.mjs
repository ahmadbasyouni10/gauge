import { searchHub, inspectHub, compareVariants, contextCeiling, fromLocal } from './planner.mjs'
import { readHeader } from './gguf-header.mjs'

const fmt = (x, n = 2) => x.toLocaleString('en-US', { maximumFractionDigits: n })
const gib = (n) => fmt(n) + ' GiB'
const bytes = (n) => gib(n / 2 ** 30)
const examples = { code: 'coder', agent: 'tool calling', chat: 'instruct', math: 'math' }
const pageSize = 6

export async function readSelection(files, signal) {
  if (!files.length || files.length > 32)
    throw Error('Choose 1 to 32 GGUF files, including every shard.')
  const local = []
  for (const file of files) {
    signal?.throwIfAborted()
    if (!/\.gguf$/i.test(file.name)) throw Error('Please choose only .gguf files.')
    local.push({ path: file.name, bytes: file.size, header: await readHeader(file) })
  }
  const result = fromLocal(local)
  if (!result.sources.length) throw Error('No text model weights were found in the selection.')
  return result
}

function node(tag, value, cls) {
  const el = document.createElement(tag)
  if (value != null) el.textContent = value
  if (cls) el.className = cls
  return el
}
function button(label, handler) {
  const el = node('button', label)
  el.type = 'button'
  el.onclick = handler
  return el
}
function link(label, url) {
  const el = node('a', label, 'link')
  el.href = url
  el.target = '_blank'
  el.rel = 'noreferrer'
  return el
}
function item(name, description) {
  const el = node('span')
  el.append(node('b', name), node('small', description))
  return el
}
const statusLabels = { review: 'Review', excluded: 'Excluded' }
const statusTitle = (r) => statusLabels[r.status] ?? r.placement

function fileLink(source, file) {
  const path = file.path.split('/').map(encodeURIComponent).join('/')
  return 'https://huggingface.co/' + source.id + '/blob/' + source.revision + '/' + path
}

function details(row, context) {
  const { variant: v, source: s, cache } = row
  const detail = node('details')
  const name = s.local ? v.name.split('/').pop() : s.id
  const label =
    row.reason ||
    (row.placement === 'Hybrid'
      ? 'Needs CPU placement. Test partial offload.'
      : 'Estimate only. Verify with a short trial.')
  const download =
    row.download == null ? 'Unknown size' : s.local ? 'Local file' : fmt(row.download) + ' GB'
  const profile = node('span')
  profile.append(node('b', '›  ' + name), node('small', label))
  const summary = node('summary', null, 'model')
  summary.style.padding = '0'
  summary.style.borderBottom = 'none'
  summary.append(
    profile,
    item(v.quant, download),
    item(row.estimate === null ? '—' : gib(row.estimate), 'Est. total'),
    node('span', statusTitle(row), 'badge' + (row.status === 'candidate' ? ' good' : '')),
  )
  detail.append(summary)
  const metadata = [
    s.architecture || 'Unknown architecture',
    row.moe,
    row.maxContext ? fmt(row.maxContext) + ' context limit' : null,
    s.license ? 'License · ' + s.license : null,
    row.signals ? 'Workload keyword match' : null,
  ]
    .filter(Boolean)
    .join('   /   ')
  detail.append(node('p', metadata))
  if (row.estimate !== null) {
    detail.append(
      node(
        'p',
        bytes(v.bytes) +
          ' file size + ' +
          bytes(cache.bytes) +
          ' FP16 cache + 1 GiB runtime allowance. At ' +
          fmt(context) +
          ' tokens the estimate uses ' +
          fmt(cache.full) +
          ' full layers, ' +
          fmt(cache.windowed) +
          ' windowed layers and ' +
          fmt(cache.heads) +
          ' KV heads.',
      ),
    )
    const notes = []
    if (cache.linear)
      notes.push(
        'Recurrent state in ' + fmt(cache.linear) + ' other layers is not independently sized.',
      )
    if (row.headroom >= 0)
      notes.push(
        gib(row.headroom) +
          ' margin in the ' +
          (row.placement === 'GPU' ? 'GPU' : 'selected memory') +
          ' budget.',
      )
    else notes.push(gib(-row.headroom) + ' over the selected memory budget.')
    const ceiling = contextCeiling(row, row.gpu + row.host)
    if (ceiling !== null) {
      const single = contextCeiling(row, row.gpu)
      const gpu = row.gpu ? (single ? fmt(single) + ' on GPU' : 'model exceeds GPU budget') + ' · ' : ''
      notes.push('Estimated context ceiling in tokens — ' + gpu + fmt(ceiling) + ' overall.')
    }
    detail.append(node('p', notes.join(' ')))
  } else if (v.bytes) detail.append(node('p', bytes(v.bytes) + ' on disk. Runtime memory is unknown.'))
  if (s.warning) detail.append(node('p', s.warning))
  if (s.tableHint) detail.append(node('p', s.tableHint))
  if (!s.local) {
    const refs = node('p', null, 'wrap')
    refs.append(link('Hub revision ' + s.revision.slice(0, 10) + ' ↗', s.url))
    if (s.configUrl) refs.append(link('Base configuration ↗', s.configUrl))
    detail.append(refs)
  }
  for (const f of v.files) {
    const line = node('p')
    line.append(s.local ? f.path : link(f.path + ' ↗', fileLink(s, f)))
    if (Number.isSafeInteger(f.bytes)) line.append(' · ' + fmt(f.bytes) + ' bytes')
    if (f.sha256) line.append(node('br'), node('small', 'SHA-256  ' + f.sha256))
    detail.append(line)
  }
  return detail
}

function save(rows, settings) {
  const variants = rows.map((r) => {
    const { source: s, variant: v } = r
    return {
      source: s.local ? 'local' : s.id,
      revision: s.revision,
      config: s.configUrl,
      architecture: s.architecture,
      license: s.license,
      contextLimit: r.maxContext,
      name: v.name,
      quant: v.quant,
      bytes: v.bytes,
      files: v.files.map((f) => ({
        name: f.path,
        bytes: f.bytes,
        sha256: f.sha256,
        url: s.local ? undefined : fileLink(s, f),
      })),
      status: r.status,
      reasons: r.reason,
      placement: r.status === 'candidate' ? r.placement : null,
      estimatedGiB: r.estimate,
      cache: r.cache,
    }
  })
  const { models, ...options } = settings
  const data = { schema: 'gauge.candidates.v1', created: new Date().toISOString(), options, variants }
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const a = node('a')
  a.download = 'gauge-candidates.json'
  a.href = URL.createObjectURL(blob)
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

export function mountDiscovery(root, initial = null) {
  root.style.overflowWrap = 'anywhere'
  root.style.gridTemplateColumns = 'minmax(0,1fr)'
  root.innerHTML = `<div><h2>Inspect more models</h2>
 <p>Search public Hugging Face GGUF repositories or choose files on this device.</p></div>
 <form class="wrap">
 <input class="grow" type="search" required maxlength="195" style="min-width:min(100%,210px)" aria-label="Public model or owner/model">
 <button type="submit" class="primary">Search Hub</button>
 <button type="button" data-local>Open local GGUFs</button>
 <input type="file" accept=".gguf" hidden multiple>
 </form>
 <small>Only search terms and public metadata requests go to the Hub. Inspecting a repository also looks up its tagged base configuration. Local files stay here. Choose all shards together.</small>
 <details style="padding-bottom:0">
 <summary>Memory layout and assumptions</summary>
 <div class="stats" style="margin-top:14px">
 <label>Memory layout<select data-mode><option value="discrete">Dedicated GPU + RAM</option><option value="unified">Unified memory</option><option value="cpu">CPU only</option></select></label>
 <label>Available RAM · GiB<input type="number" data-ram step="any" min="0" max="1000000" required></label>
 <label>RAM to keep free · GiB<input type="number" data-keep step="any" min="0" max="1000000" value="0" required></label>
 </div>
 <p>These controls affect inspected files only. Unified devices and CPU mode count available RAM once and ignore VRAM. Use the free space in that single pool. Set reserves for the other apps you need.</p>
 <p>One sequence, FP16 keys and values, weights at file size and a 1 GiB runtime allowance. Paging, offload granularity, compute buffers and backend support vary. A base configuration can differ from a conversion. Confirm fit with a trial. A Hub file counts against the download limit even if a local file shares its name.</p>
 <p>Balanced mode favors local files and starts with Q4_K_M when comparable. Small footprint prioritizes size. Task suitability puts workload keywords first. These hints come from names and tags. A smaller file can free memory but can also reduce answer quality. Always check licensing, the model card and runtime support.</p>
 </details>
 <div role="status" hidden></div>
 <div data-results hidden></div>
 <div data-selection hidden>
 <div class="wrap" data-sources></div>
 <div class="stats" style="margin:18px 0">
 <label>Show<select data-filter><option value="all">All variants</option><option value="candidate">Within budget</option><option value="review">Needs review</option><option value="excluded">Excluded</option></select></label>
 <label>Quantization<select data-quant></select></label>
 <label>Workload hints<select data-hint><option value="">Any model</option><option value="match">Keyword matches only</option></select></label>
 </div>
 <div class="wrap between"><b data-summary></b><button type="button" data-save>Export filtered JSON</button></div>
 <p data-budget></p>
 <div data-trial hidden style="border-left:3px solid var(--blue);padding:12px 16px;margin:14px 0;background:var(--faint)"></div>
 <div data-rows></div>
 <div class="wrap" data-nav></div>
 </div>`
  const $ = (q) => root.querySelector(q)
  const search = $('input[type=search]'),
    file = $('input[type=file]'),
    form = $('form')
  const message = $('[role=status]'),
    results = $('[data-results]'),
    selection = $('[data-selection]'),
    list = $('[data-rows]')
  const filter = $('[data-filter]'),
    quant = $('[data-quant]'),
    hint = $('[data-hint]'),
    memory = $('[data-mode]'),
    ram = $('[data-ram]'),
    keep = $('[data-keep]')
  const sources = new Map()
  let budget = null,
    lastRequest,
    page = 0,
    manualRam = false

  function notify(text) {
    message.hidden = !text
    message.textContent = text
  }
  function render() {
    selection.hidden = sources.size === 0
    if (selection.hidden) return
    const bar = $('[data-sources]')
    bar.replaceChildren()
    for (const [id, s] of sources) {
      const remove = button((s.local ? 'Local · ' : '') + s.id + '  ×', () => {
        sources.delete(id)
        notify('')
        page = 0
        render()
      })
      remove.style.maxWidth = '100%'
      remove.style.whiteSpace = 'normal'
      remove.style.overflowWrap = 'anywhere'
      remove.setAttribute('aria-label', 'Remove ' + s.id)
      bar.append(remove)
    }
    const summary = $('[data-summary]'),
      note = $('[data-budget]'),
      nav = $('[data-nav]'),
      download = $('[data-save]')
    const trial = $('[data-trial]')
    trial.hidden = true
    nav.replaceChildren()
    list.replaceChildren()
    download.hidden = true
    note.textContent = ''
    if (!budget || !ram.validity.valid || !keep.validity.valid) {
      summary.textContent = 'Check memory and download settings.'
      return
    }
    const options = {
      ...budget,
      memory: memory.value,
      ramGiB: ram.valueAsNumber,
      hostReserveGiB: keep.valueAsNumber,
    }
    let ranked
    try {
      ranked = compareVariants([...sources.values()], options)
    } catch {
      summary.textContent = 'Check memory and download settings.'
      return
    }
    const quants = [...new Set(ranked.map((r) => r.variant.quant))].sort()
    const prev = quant.value
    quant.replaceChildren(new Option('All formats', ''), ...quants.map((q) => new Option(q, q)))
    if (quants.includes(prev)) quant.value = prev
    const rows = ranked.filter(
      (r) =>
        (filter.value === 'all' || filter.value === r.status) &&
        (!quant.value || quant.value === r.variant.quant) &&
        (!hint.value || r.signals),
    )
    const matches = rows.filter((r) => r.status === 'candidate').length
    summary.textContent = rows.length
      ? matches + ' of ' + rows.length + ' within estimated budget'
      : 'No variants match the filters.'
    const first = ranked[0]
    note.textContent = first
      ? (first.gpu ? gib(first.gpu) + ' GPU + ' : '') +
        gib(first.host) +
        ' available RAM · ' +
        fmt(budget.context ?? 16384) +
        ' tokens. Expand a row for sources and limits.'
      : ''
    if (page * pageSize >= rows.length) page = 0
    if (matches && page === 0) {
      const top = rows[0]
      const trialName = top.variant.name
      const guidance = {
        code: 'Check a real bug fix with tests before comparing generation speed.',
        agent: 'Measure tool calls, tests passed and total time in the same harness.',
        math: 'Compare exact answers and total time, including reasoning tokens.',
        chat: 'Measure first-token delay and time to finish a typical reply.',
      }
      trial.hidden = false
      trial.replaceChildren(
        node('b', 'First trial · ' + trialName),
        node('p', guidance[budget.workload ?? 'code']),
      )
    }
    download.hidden = !rows.length
    download.onclick = () => save(rows, options)
    const pages = Math.ceil(rows.length / pageSize)
    for (const row of rows.slice(page * pageSize, (page + 1) * pageSize))
      list.append(details(row, budget.context ?? 16384))
    if (pages > 1) {
      const go = (n) => {
        page = n
        render()
        bar.scrollIntoView({ block: 'nearest' })
      }
      const back = button('Previous', () => go(page - 1)),
        next = button('Next', () => go(page + 1))
      back.disabled = page === 0
      next.disabled = page === pages - 1
      nav.append(back, node('small', page + 1 + ' / ' + pages), next)
    }
  }
  function add(items, skipped = 0) {
    const batch = new Map(items.map((s) => [(s.local ? 'local:' : 'hub:') + s.id, s]))
    if (new Set([...sources.keys(), ...batch.keys()]).size > 12)
      throw Error('Compare up to 12 sources. Remove one first.')
    for (const [id, source] of batch) sources.set(id, source)
    filter.value = 'all'
    quant.value = ''
    hint.value = ''
    page = 0
    render()
    notify(
      skipped
        ? skipped +
            (skipped === 1
              ? ' auxiliary or unsupported file skipped.'
              : ' auxiliary or unsupported files skipped.')
        : '',
    )
  }
  function displayResults(matches) {
    results.replaceChildren()
    results.hidden = !matches.length
    if (!matches.length) return notify('No public GGUF repositories matched. Try a shorter name.')
    notify('')
    const title = node('div', null, 'between wrap')
    title.append(
      node('b', matches.length + ' public results'),
      button('Dismiss', () => {
        results.hidden = true
      }),
    )
    results.append(title)
    const more = node('details')
    more.append(node('summary', 'Show remaining results'))
    for (const [i, m] of matches.entries()) {
      const line = node('div', null, 'between wrap')
      line.style.padding = '9px 0'
      const target = button('Inspect', () => inspect(m.name))
      target.setAttribute('aria-label', 'Inspect ' + m.name)
      const left = node('div')
      left.append(
        link(m.name + ' ↗', m.url),
        node('br'),
        node('small', fmt(m.downloads) + ' Hub downloads'),
      )
      line.append(left, target)
      ;(i < 4 ? results : more).append(line)
    }
    if (matches.length > 4) results.append(more)
  }
  async function load(text, fetcher, done) {
    lastRequest?.abort()
    const control = new AbortController()
    lastRequest = control
    notify(text)
    message.append(
      ' ',
      button('Cancel', () => {
        control.abort()
        notify('')
      }),
    )
    try {
      const data = await fetcher(control.signal)
      if (!control.signal.aborted) done(data)
    } catch (e) {
      if (control.signal.aborted) return
      notify(e.name === 'TimeoutError' ? 'Hub request timed out. Try again.' : e.message)
    }
  }
  const inspect = (id) =>
    load(
      'Reading public metadata…',
      (signal) => inspectHub(id, signal),
      (source) => {
        add([source], source.skipped)
        results.hidden = true
      },
    )
  form.onsubmit = (e) => {
    e.preventDefault()
    const term = search.value.trim()
    if (!term) return
    results.hidden = true
    if (term.includes('/')) inspect(term)
    else load('Searching for GGUF repositories…', (signal) => searchHub(term, signal), displayResults)
  }
  $('[data-local]').onclick = () => file.click()
  file.onchange = () => {
    const files = Array.from(file.files)
    file.value = ''
    if (!files.length) return
    results.hidden = true
    load(
      'Reading local headers…',
      (signal) => readSelection(files, signal),
      ({ sources, skipped }) => add(sources, skipped),
    )
  }
  ram.oninput = () => {
    manualRam = true
    render()
  }
  keep.oninput = render
  for (const control of [memory, filter, quant, hint])
    control.onchange = () => {
      page = 0
      render()
    }
  function update(options) {
    budget = options
    search.placeholder = 'Search ' + (examples[options?.workload] ?? 'coder') + ' or enter owner/model'
    if (!manualRam) ram.value = String(options?.ramGiB ?? 0)
    render()
  }
  update(initial)
  return { update, dispose: () => lastRequest?.abort() }
}
