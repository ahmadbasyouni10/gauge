import { keyFor, repository, changeSince, parseLibrary, mergeLibrary, fromLink } from './library.mjs'

const categories = {
  models: 'Models',
  harnesses: 'Coding agents',
  runtimes: 'Runtimes',
  tools: 'On this computer',
  saved: 'Saved',
}
const descriptions = {
  models:
    'Select up to five Hugging Face repositories to compare their GGUF files. No weights are downloaded.',
  tools:
    'Command names found in the local server environment. A match cannot verify the publisher, version or model support.',
  harnesses:
    'GitHub projects that mention coding agents. Review their permissions and local model support.',
  runtimes:
    'GitHub projects related to inference. Check your hardware and model format against their documentation.',
  saved:
    'Select up to five repositories to check for updates, or compare the selected models. Checking updates saves the latest revision or push date.',
}
const storageKey = 'gauge.library.v1'
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
const date = (s) =>
  s
    ? new Date(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
    : '—'
const encode = (items) => JSON.stringify({ schema: storageKey, items }, null, 2)
const bookmark = (on) =>
  `<svg class="i" viewBox="0 0 24 24" stroke="currentColor" fill="${on ? 'currentColor' : 'none'}" aria-hidden="true"><path stroke-linejoin="round" d="M6 3H18V21L12 16L6 21Z"/></svg>`

export function catalog(root, { api, snapshot, launch, esc, icon, compare }) {
  const section = location.hash.split('/')[1]
  let kind = Object.hasOwn(categories, section) ? section : 'models',
    saved = [],
    rows = [],
    sequence = 0,
    warning = ''
  const selected = new Map()
  const checks = new Map()
  let search
  const previous = new Map()
  try {
    const list = localStorage.getItem(storageKey)
    if (list) saved = parseLibrary(list)
  } catch {
    warning = 'Saved list unavailable. Use Export to keep a copy before closing this view.'
  }
  const $ = (selector) => root.querySelector(selector)
  root.innerHTML = `<div class="heading between wrap"><div><h1>Discover</h1><p>Find a model, the software to run it and an agent to code with it.</p></div>
   <div class="row"><button data-add>${icon('plus')}Save a link</button><a class="btn" href="#models">Open planner ${icon('arrow-right')}</a></div></div>
   <form data-link class="panel wrap" hidden><input type="url" required maxlength="2048" aria-label="Shared repository URL" placeholder="Paste a Hugging Face or GitHub link">
   <label>For GitHub<select><option value="harnesses">Coding agent</option><option value="runtimes">Runtime</option></select></label>
   <button class="primary">Save locally</button><small>Only the repository name is saved. Links are unverified.</small></form>
   <section class="panel catalog"><div class="between wrap"><div class="shelves" role="group" aria-label="Discovery source"></div>
   <div class="row" data-files hidden><button data-export>Export</button><button data-import>Import</button><input type="file" accept=".json" hidden></div></div>
   <p data-intro></p>
   <form data-filter class="wrap"><input type="search" maxlength="80" aria-label="Search public repositories">
   <select aria-label="Order"><option value="trending">Active</option><option value="popular">Popular</option><option value="new">Recent</option></select>
   <button class="primary">${icon('search')}Search</button><button type="button" data-refresh>Refresh</button></form>
   <div class="between wrap catalog-meta"><small data-info role="status"></small><div class="wrap"><button data-check hidden>Check updates</button><button class="primary" data-compare hidden></button></div></div>
   <p data-warning role="status"></p><div data-items></div>
   <details><summary>What gets checked?</summary>
   <p>Opening a category sends a public search to Hugging Face or GitHub through the local server. Only the search and filters leave this computer. The first 30 matches are filtered. GitHub results can include adjacent projects. Stars and downloads measure attention, not quality.</p>
   <p>The server reuses results for five minutes. This browser remembers the last unfiltered page per category and sort, saved links and the current tab’s model comparison. A change means a new Hub revision or a later GitHub push time. Checking updates sends selected repository names to their providers. Nothing here runs a repository or downloads its weights.</p>
   <button data-clear>Clear cached pages</button></details></section>`
  const info = $('[data-info]'),
    list = $('[data-items]'),
    form = $('[data-filter]'),
    term = form.querySelector('input'),
    order = form.querySelector('select')
  const message = (msg) => {
    $('[data-warning]').textContent = [warning, msg].filter(Boolean).join(' ')
  }
  function store(next) {
    saved = next
    try {
      localStorage.setItem(storageKey, encode(next))
      warning = ''
    } catch {
      warning = 'Temporary list only. Export it before closing this view.'
    }
    message('')
  }
  function tabs() {
    $('.shelves').innerHTML = Object.entries(categories)
      .map(
        ([id, label]) =>
          `<button data-kind="${id}" aria-pressed="${kind === id}">${label}${id === 'saved' ? ' · ' + saved.length : ''}</button>`,
      )
      .join('')
  }
  const modelIds = () => [...selected.values()].filter((r) => r.kind === 'models').map((r) => r.id)
  function selection() {
    const btn = $('[data-compare]')
    const ids = modelIds()
    btn.hidden = !ids.length
    btn.textContent = 'Compare models (' + ids.length + ')'
    $('[data-check]').hidden = kind !== 'saved' || !!snapshot || !selected.size
    $('.catalog-meta').classList.toggle('has-selection', !!selected.size)
  }
  function draw(items) {
    rows = items
    tabs()
    selection()
    const marked = new Set(saved.map(keyFor))
    const personal = kind === 'saved'
    if (personal) {
      info.textContent = saved.length
        ? 'Saved in this browser · ' + saved.length + ' / 100'
        : 'No saved links yet.'
      $('[data-export]').disabled = !saved.length
    }
    list.innerHTML =
      items
        .map((r, i) => {
          const model = r.kind === 'models',
            on = marked.has(keyFor(r))
          const count = model ? r.downloads : r.stars
          const [owner, name] = r.id.split('/')
          const checked = checks.get(keyFor(r))
          const change = personal
            ? checked?.label
            : previous.size && changeSince(previous.get(keyFor(r)), r)
          const meta = model
            ? r.tags
                .filter((t) => !/^base_model|^region|^gguf$|^text-generation$/.test(t))
                .slice(0, 3)
                .join(' · ')
            : r.description
          return `<article class="catalog-entry">
       ${personal || model ? `<input type="checkbox" data-pick="${i}" ${selected.has(keyFor(r)) ? 'checked' : ''} aria-label="Select ${esc(r.id)}">` : `<span class="rank">${String(i + 1).padStart(2, '0')}</span>`}
       <div><a class="repo" href="${esc(r.url)}" target="_blank" rel="noreferrer"><span>${esc(owner)} / </span>${esc(name)} ${icon('arrow-up-right')}</a>
       ${change ? `<strong>${esc(change)}</strong>` : ''}
       <small>${esc(meta || (r.updated ? r.description : categories[r.kind] + ' · Saved link'))}</small></div>
       <div class="popularity">${count == null ? '—' : compact.format(count)}<small>${model ? 'Downloads' : 'Stars'}</small></div>
       <div class="catalog-date">${date(r.updated)}<small>${r.revision ? 'Rev. ' + r.revision.slice(0, 7) : r.updated ? 'Updated' : 'Unverified'}</small></div>
       <div class="row">${model ? `<button data-view="${i}">Inspect</button>` : `<a class="btn" href="${esc(r.url)}" target="_blank" rel="noreferrer">GitHub ${icon('arrow-up-right')}</a>`}
       <button class="plain" data-mark="${i}" aria-label="${on ? 'Remove' : 'Save'} ${esc(r.id)}" title="${on ? 'Remove from saved' : 'Save for later'}" aria-pressed="${on}">${bookmark(on)}</button></div></article>`
        })
        .join('') ||
      (personal ? '<p>Save a repository from a category or paste a public link above.</p>' : '')
  }
  async function tools(ticket) {
    draw([])
    if (snapshot) {
      info.innerHTML = 'Use the local server to check commands. ' + launch
      return
    }
    info.textContent = 'Checking local command names…'
    try {
      const items = await api('tools', {})
      if (ticket !== sequence) return
      info.textContent =
        items.filter((t) => t.found).length +
        ' of ' +
        items.length +
        ' commands found · No programs started'
      list.innerHTML =
        ['harnesses', 'runtimes']
          .map(
            (group) => `<section class="tool-list"><h3>${categories[group]}</h3>
      <p>${group === 'harnesses' ? 'An agent manages tools, file edits and prompts.' : 'A runtime loads the weights and generates tokens.'}</p>
      ${items
        .filter((t) => t.kind === group)
        .map(
          (
            t,
          ) => `<div><a class="repo" href="https://github.com/${esc(t.id)}" target="_blank" rel="noreferrer">${esc(t.title)} ${icon('arrow-up-right')}</a>
        <code>${esc(t.command)}</code><span class="${t.found ? 'found' : ''}">${t.found ? 'Found · ' + esc(t.origin) : 'Not found'}</span></div>`,
        )
        .join('')}</section>`,
          )
          .join('') +
        `<p>Checks common commands in LocalAI and the server’s PATH. Separate WSL distributions, isolated environments and desktop-only installs may be invisible.</p><div class="wrap"><button data-rescan>Scan again</button><a class="btn" href="#coding">Example coding comparison ${icon('arrow-right')}</a></div>`
      $('[data-rescan]').onclick = refresh
    } catch (e) {
      if (ticket !== sequence) return
      info.textContent = 'Command list unavailable'
      message(e.message)
    }
  }
  async function refresh() {
    search?.abort()
    const ticket = ++sequence
    message('')
    previous.clear()
    selected.clear()
    const personal = kind === 'saved'
    $('[data-files]').hidden = !personal
    $('[data-intro]').textContent = descriptions[kind]
    form.hidden = personal || kind === 'tools' || !!snapshot
    term.placeholder = kind === 'models' ? 'Search GGUF models' : 'Search GitHub projects'
    if (personal) return draw(saved)
    if (kind === 'tools') return tools(ticket)
    const query = term.value.trim(),
      sort = order.value
    const key = query ? null : pageKey(kind, sort)
    let backup
    if (key)
      try {
        const page = JSON.parse(localStorage.getItem(key))
        if (page && Number.isFinite(Date.parse(page.time)) && page.items.length <= 30) {
          backup = { time: page.time, items: page.items.map((r) => repository(kind, r)) }
          for (const r of backup.items) previous.set(keyFor(r), r)
        }
      } catch {}
    draw(backup?.items ?? [])
    if (snapshot) {
      info.innerHTML = 'Use the live app for public discovery. ' + launch
      return
    }
    info.textContent = 'Checking ' + (kind === 'models' ? 'Hugging Face' : 'GitHub') + '…'
    try {
      search = new AbortController()
      const feed = await api('discover', { kind, query, sort }, search.signal)
      if (ticket !== sequence) return
      if (!feed.fetchedAt) throw Error(feed.warning || 'No data available.')
      const items = []
      for (const record of feed.items) {
        try {
          items.push(repository(kind, record))
        } catch {
          feed.partial = true
        }
      }
      if (key && !feed.stale && !feed.partial)
        try {
          localStorage.setItem(key, JSON.stringify({ time: feed.fetchedAt, items }))
        } catch {}
      info.textContent = [
        feed.source,
        feed.ranking,
        items.length + ' results',
        feed.stale ? 'Offline copy' : feed.cached ? 'Cached' : 'Checked',
        new Date(feed.fetchedAt).toLocaleString(),
      ].join(' · ')
      message(
        [
          feed.warning,
          feed.partial ? 'Partial results.' : null,
          !items.length ? 'No matches. Try a broader term.' : null,
        ]
          .filter(Boolean)
          .join(' '),
      )
      draw(items)
    } catch (e) {
      if (ticket !== sequence) return
      info.textContent = backup ? 'Last saved page · ' + date(backup.time) : 'Search unavailable'
      message(e.message)
    }
  }
  function pageKey(category, sort) {
    return 'gauge.page.v1.' + category + '.' + sort
  }
  function switchTo(next) {
    kind = next
    if (!snapshot) history.replaceState(null, '', next === 'models' ? '#discover' : '#discover/' + next)
    term.value = ''
    refresh()
  }
  $('.shelves').onclick = (e) => {
    const btn = e.target.closest('[data-kind]')
    if (btn) switchTo(btn.dataset.kind)
  }
  $('[data-clear]').onclick = () => {
    for (const name of Object.keys(categories))
      for (const opt of order.options)
        try {
          localStorage.removeItem(pageKey(name, opt.value))
        } catch {}
    message('Cached pages cleared. Saved links were kept.')
  }
  form.onsubmit = (e) => {
    e.preventDefault()
    refresh()
  }
  order.onchange = refresh
  $('[data-refresh]').onclick = refresh
  $('[data-compare]').onclick = () => compare(modelIds())
  const check = $('[data-check]')
  check.onclick = async () => {
    const ticket = ++sequence
    check.disabled = true
    message('Checking saved repositories…')
    try {
      const items = [...selected.values()].map(({ kind, id }) => ({ kind, id }))
      const result = await api('revisions', { items })
      if (ticket !== sequence) return
      const updates = []
      for (const item of result.items) {
        const match = saved.find((r) => keyFor(r) === keyFor(item))
        if (!match) continue
        const label =
          item.error ||
          (!(match.updated || match.revision)
            ? 'First check'
            : changeSince(match, item) || 'No change detected')
        checks.set(keyFor(item), { label })
        if (!item.error) updates.push({ ...match, updated: item.updated, revision: item.revision })
      }
      store(mergeLibrary(saved, updates))
      draw(saved)
      info.textContent = 'Checked ' + items.length + ' · ' + new Date(result.checkedAt).toLocaleString()
    } catch (e) {
      if (ticket === sequence) message(e.message)
    } finally {
      check.disabled = false
    }
  }
  list.onchange = (e) => {
    const box = e.target
    const row = rows[box.dataset.pick]
    if (!row) return
    if (box.checked && selected.size === 5) {
      box.checked = false
      return message('Choose up to five repositories at a time.')
    }
    if (box.checked) selected.set(keyFor(row), row)
    else selected.delete(keyFor(row))
    message('')
    selection()
  }
  list.onclick = (e) => {
    const button = e.target.closest('button')
    if (!button) return
    if (button.hasAttribute('data-view')) return compare([rows[button.dataset.view].id])
    if (!button.hasAttribute('data-mark')) return
    const row = rows[button.dataset.mark]
    if (!row) return
    try {
      const keep = saved.filter((r) => keyFor(r) !== keyFor(row))
      store(keep.length === saved.length ? mergeLibrary(saved, [row]) : keep)
      if (kind === 'saved') selected.delete(keyFor(row))
      checks.delete(keyFor(row))
      draw(kind === 'saved' ? saved : rows)
      list.querySelector('[data-mark="' + button.dataset.mark + '"]')?.focus({ preventScroll: true })
    } catch (err) {
      message(err.message)
    }
  }
  const link = $('[data-link]'),
    url = link.querySelector('input')
  $('[data-add]').onclick = () => {
    link.hidden = !link.hidden
    if (!link.hidden) url.focus()
  }
  link.onsubmit = (e) => {
    e.preventDefault()
    try {
      store(mergeLibrary(saved, [fromLink(url.value.trim(), link.querySelector('select').value)]))
      link.hidden = true
      url.value = ''
      switchTo('saved')
    } catch (err) {
      message(err.message)
    }
  }
  const file = $('input[type=file]')
  $('[data-import]').onclick = () => file.click()
  file.onchange = async () => {
    const f = file.files[0]
    file.value = ''
    if (!f) return
    try {
      if (f.size > 512000) throw Error('List exceeds 512 KB.')
      const incoming = parseLibrary(await f.text())
      if (!root.contains(file)) return
      store(mergeLibrary(saved, incoming))
      switchTo('saved')
    } catch {
      if (root.contains(file))
        message('Choose a Gauge list under 512 KB. Up to 100 unique repositories fit.')
    }
  }
  $('[data-export]').onclick = () => {
    const a = document.createElement('a')
    a.download = 'gauge-library.json'
    a.href = URL.createObjectURL(new Blob([encode(saved)], { type: 'application/json' }))
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }
  refresh()
  return {
    dispose() {
      search?.abort()
      sequence++
    },
  }
}
