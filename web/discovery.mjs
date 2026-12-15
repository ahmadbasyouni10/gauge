import { searchHub, inspectHub, compareVariants, contextCeiling, fromLocal } from './planner.mjs'
import { readHeader } from './gguf-header.mjs'
import { planTrials } from './tournament.mjs'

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

export function variantSummary(rows) {
  if (!rows.length) return 'No variants match the filters.'
  const candidates = rows.filter((row) => row.status === 'candidate').length
  const review = rows.filter((row) => row.status === 'review').length
  const excluded = rows.length - candidates - review
  return [
    candidates + ' of ' + rows.length + ' within estimated budget',
    review && review + ' for review',
    excluded && excluded + ' excluded',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function inspectionFailures(errors) {
  const groups = new Map()
  for (const { id, message } of errors) {
    if (!groups.has(message)) groups.set(message, [])
    groups.get(message).push(id)
  }
  return [...groups].map(([message, ids]) => ids.join(', ') + ' · ' + message).join(' / ')
}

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
  if (s.warning && !row.reason.includes(s.warning)) detail.append(node('p', s.warning))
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

export function candidateReport(rows, settings, plan) {
  const variants = (plan ? plan.picks.map((p) => p.row) : rows).map((r, i) => {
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
      selectionReason: plan?.picks[i].reason,
      warning: s.warning,
      placement: r.status === 'candidate' ? r.placement : null,
      estimatedGiB: r.estimate,
      cache: r.cache,
    }
  })
  const { models, ...options } = settings
  return {
    schema: 'gauge.candidates.v1',
    created: new Date().toISOString(),
    options,
    plannedDownloadGB: plan?.downloadGB,
    variants,
  }
}

function save(rows, settings, plan) {
  const data = candidateReport(rows, settings, plan)
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const a = node('a')
  a.download = plan ? 'gauge-test-plan.json' : 'gauge-candidates.json'
  a.href = URL.createObjectURL(blob)
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

export function mountDiscovery(root, initial = null, onPlan) {
  root.style.overflowWrap = 'anywhere'
  root.style.gridTemplateColumns = 'minmax(0,1fr)'
  root.innerHTML = `<div><h2>Find a GGUF model</h2>
 <p>Search public Hugging Face GGUF repositories or choose files on this device.</p></div>
 <form class="wrap">
 <input class="grow" type="search" required maxlength="195" style="min-width:min(100%,210px)" aria-label="Public model or owner/model">
 <button type="submit" class="primary">Search Hub</button>
 <button type="button" data-local>Open local GGUFs</button>
 <input type="file" accept=".gguf" hidden multiple>
 </form>
 <small>Only search terms and public metadata requests go to the Hub. Inspecting a repository also looks up its tagged base configuration. Local files stay here. Choose all shards together.</small>
 <details style="padding-bottom:0"><summary>How estimates work</summary>
 <p>One sequence, FP16 keys and values, weights at file size and a 1 GiB runtime allowance. Model architecture, runtime, cache format and offload settings can change the allocation. A Hub file counts against the download limit even if a local file shares its name.</p>
 <p>Balanced mode starts with Q4_K_M when variants are otherwise comparable. Workload suitability uses names and tags. Unknown architectures need manual review. Check licensing and verify the model with your own task.</p>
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
 <div class="wrap between"><b data-summary></b><div class="wrap"><label>Trial limit<select data-limit><option>1</option><option selected>3</option><option>5</option></select></label><button type="button" data-save>Export filtered JSON</button></div></div>
 <p data-budget></p>
 <div data-trial hidden class="trial-plan"></div>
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
    hint = $('[data-hint]')
  const sources = new Map()
  let budget = null,
    lastRequest,
    page = 0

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
    if (!budget) {
      summary.textContent = 'Check memory and download settings.'
      return
    }
    const options = budget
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
    summary.textContent = variantSummary(rows)
    const first = ranked[0]
    note.textContent = first
      ? (first.gpu ? gib(first.gpu) + ' GPU + ' : '') +
        gib(first.host) +
        ' available RAM · ' +
        fmt(budget.context ?? 16384) +
        ' tokens. Expand a row for sources and limits.'
      : ''
    if (page * pageSize >= rows.length) page = 0
    if (page === 0 && rows.some((row) => row.status === 'candidate')) {
      const plan = planTrials(rows, {
        limit: Number($('[data-limit]').value),
        downloadGB: options.downloadGB,
      })
      const guidance = {
        code: 'Check a real bug fix with tests before comparing generation speed.',
        agent: 'Measure tool calls, tests passed and total time in the same harness.',
        math: 'Compare exact answers and total time, including reasoning tokens.',
        chat: 'Measure first-token delay and time to finish a typical reply.',
      }
      trial.hidden = !plan.picks.length
      trial.replaceChildren(
        node('h3', 'Test plan · ' + plan.picks.length + ' of ' + plan.eligible + ' candidates'),
        node(
          'small',
          fmt(plan.downloadGB) +
            ' GB to download across all trials. Inspect the files below before downloading.',
        ),
        ...plan.picks.map(({ row, reason }, i) => {
          const item = node('div')
          const title = node('b', i + 1 + '. ' + row.variant.name)
          title.append(
            node(
              'small',
              (row.source.local ? 'Local file' : row.source.id) +
                ' · ' +
                row.placement +
                ' · ' +
                gib(row.estimate),
            ),
          )
          item.append(title, node('span', reason))
          return item
        }),
        node('p', guidance[budget.workload ?? 'code']),
        button('Export test plan', () =>
          save(rows, { ...options, trialLimit: Number($('[data-limit]').value) }, plan),
        ),
      )
      if (onPlan)
        trial.append(
          ' ',
          button('Check local files →', () =>
            onPlan(
              JSON.stringify(
                candidateReport(
                  rows,
                  { ...options, trialLimit: Number($('[data-limit]').value) },
                  plan,
                ),
              ),
            ),
          ),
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
  function add(items, skipped = 0, errors = []) {
    const batch = new Map(items.map((s) => [(s.local ? 'local:' : 'hub:') + s.id, s]))
    if (new Set([...sources.keys(), ...batch.keys()]).size > 12)
      throw Error('Compare up to 12 sources. Remove one first.')
    for (const [id, source] of batch) sources.set(id, source)
    filter.value = 'all'
    quant.value = ''
    hint.value = ''
    page = 0
    render()
    const skipNote = skipped
      ? skipped + ' auxiliary or unsupported ' + (skipped === 1 ? 'file' : 'files') + ' skipped.'
      : ''
    notify([skipNote, inspectionFailures(errors)].filter(Boolean).join(' '))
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
  for (const control of [filter, quant, hint, $('[data-limit]')])
    control.onchange = () => {
      page = 0
      render()
    }
  function update(options) {
    budget = options
    search.placeholder = 'Search ' + (examples[options?.workload] ?? 'coder') + ' or enter owner/model'
    render()
  }
  update(initial)
  return {
    update,
    inspectSet: (ids) =>
      load(
        'Reading public metadata…',
        async (signal) => {
          const found = [],
            errors = []
          for (const id of ids.slice(0, 5)) {
            signal.throwIfAborted()
            try {
              found.push(await inspectHub(id, signal))
            } catch (e) {
              if (signal.aborted) throw e
              errors.push({ id, message: e.message })
            }
          }
          return { found, errors }
        },
        ({ found, errors }) => {
          if (found.length)
            add(
              found,
              found.reduce((n, s) => n + (s.skipped || 0), 0),
              errors,
            )
          else notify(inspectionFailures(errors))
        },
      ),
    inspectLocal: (fetcher) =>
      load('Reading model metadata…', fetcher, ({ sources, skipped }) => add(sources, skipped)),
    dispose: () => lastRequest?.abort(),
  }
}
