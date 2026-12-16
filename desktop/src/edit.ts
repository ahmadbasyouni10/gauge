import { api } from './bridge.js'
import { pick } from './coding.js'
import type { Comparison, EditStatus, Pairing, Proposal, Snippet } from './coding-types.js'
import { duration, esc } from './format.js'
import { icon } from './icons.js'

const example: Snippet = {
  source: 'export function present(xs) {\n  return xs.filter(Boolean)\n}\n',
  instruction: 'Remove only null and undefined. Keep zero, false and empty strings. Preserve the function signature.',
}

const bytes = (s: string) => new TextEncoder().encode(s).length

function pairLabel(row: Pairing) {
  return `${esc(row.title)} ${esc(row.quant)} · ${esc(row.client.title)}`
}

function heading(row: Pairing) {
  return `<button class="link" data-action="coding">${icon('back')}Coding</button>
    <p class="kicker">${pairLabel(row)}</p>`
}

function form(c: Comparison): string {
  return `<section class="editor">${heading(pick(c)!)}
    <h1>Try one repair</h1>
    <p>Use the example or paste a small JavaScript function without secrets. The tool can edit one temporary file. Gauge won’t run it or save your code.</p>
    <form id="snippet" autocomplete="off">
      <label for="source">JavaScript <span id="source-count"></span></label>
      <textarea id="source" wrap="off" spellcheck="false" autocorrect="off" autocapitalize="off" rows="5" required aria-describedby="source-count"></textarea>
      <label for="instruction">What should change? <span id="request-count"></span></label>
      <textarea id="instruction" spellcheck="false" autocorrect="off" rows="2" required aria-describedby="request-count"></textarea>
      ${c.mapped ? `<label class="check"><input type="checkbox" id="allow" required>
        <span>Load parts of the model from disk as needed. Other apps may slow down.</span></label>` : ''}
      <div class="actions">
        <button class="primary" type="submit">Suggest a change</button>
        <span class="note">Up to 3 min after loading · No download</span>
      </div>
      <p class="editor-note" role="status"></p>
    </form></section>`
}

// Show full lines around one changed region. No HTML, executable preview
// or quadratic alignment of long output from the client.
function difference(before: string, after: string): DocumentFragment {
  const left = before.split('\n')
  const right = after.split('\n')
  const shorter = Math.min(left.length, right.length)
  let start = 0
  let end = 0
  while (start < shorter && left[start] === right[start]) start++
  while (start + end < shorter && left.at(-end-1) === right.at(-end-1)) end++
  const result = document.createDocumentFragment()
  function add(lines: string[], mark: 'span' | 'del' | 'ins', prefix: string) {
    if (!lines.length) return
    const line = document.createElement(mark)
    line.textContent = lines.map(s => prefix + s).join('\n') + '\n'
    result.append(line)
  }
  add(left.slice(0,start), 'span', '  ')
  add(left.slice(start,left.length-end), 'del', '− ')
  add(right.slice(start,right.length-end), 'ins', '+ ')
  add(right.slice(right.length-end), 'span', '  ')
  return result
}

function review(root: HTMLElement, row: Pairing, source: string, reply: Proposal['suggestion'], elapsed: number, platform: string) {
  const text = reply.text!
  const total = elapsed >= reply.wallMs ? `${duration(elapsed)} including setup.` : 'Setup time excluded.'
  root.innerHTML = `<section class="editor">${heading(row)}
    <h1>Review the change</h1>
    <p>Ungraded · ${duration(reply.wallMs)} · ${reply.calls} ${reply.calls === 1 ? 'call' : 'calls'} after loading. ${total} The model has stopped. Nothing ran against your files.</p>
    <pre class="change" role="region" tabindex="0" aria-label="Proposed edit"></pre>
    <div class="actions">
      <button class="primary" id="take">${icon('copy')}Copy suggestion</button>
      <button class="link" data-action="coding">Discard</button>
    </div>
    <p class="editor-note"><span id="copy-note" role="status"></span></p></section>`
  // Leave room for the focus outline and its offset even in a short window.
  function reveal(target: HTMLElement) {
    const bounds = target.getBoundingClientRect()
    if (bounds.top < 4 || bounds.bottom + 4 > innerHeight) target.scrollIntoView({block:'center'})
  }
  const change = root.querySelector('pre')!
  change.append(difference(source,text))
  change.onfocus = () => { if (change.matches(':focus-visible')) reveal(change) }
  const feedback = root.querySelector<HTMLElement>('.editor-note')!
  const note = feedback.querySelector<HTMLElement>('#copy-note')!
  const copy = root.querySelector<HTMLButtonElement>('#take')!
  const following = () => document.activeElement === copy || document.activeElement === document.body
  copy.onclick = async () => {
    copy.disabled = true
    note.textContent = ''
    feedback.querySelector('textarea')?.remove()
    try {
      await navigator.clipboard.writeText(text)
      if (!copy.isConnected) return
      note.textContent = 'Copied the suggestion. Test it before using it.'
      if (following()) note.scrollIntoView({block:'nearest'})
    } catch {
      if (!copy.isConnected) return
      const shortcut = platform === 'macos' ? '⌘C' : platform === 'windows' || platform === 'linux' ? 'Ctrl+C' : ''
      const area = document.createElement('textarea')
      area.setAttribute('aria-label','Suggested code')
      area.setAttribute('aria-describedby',note.id)
      area.readOnly = true
      area.value = text
      feedback.append(area)
      if (!following()) {
        note.textContent = 'Select the suggested code below and copy it.'
        return
      }
      note.textContent = shortcut ? `Press ${shortcut} to copy the selected change.` : 'Copy the selected change.'
      area.focus({preventScroll:true})
      area.select()
      reveal(feedback)
    } finally {
      copy.disabled = false
      if (copy.isConnected && following()) copy.focus({preventScroll:true})
    }
  }
  root.focus()
  window.scrollTo({top:0})
}

const messages = {
  missing: 'No code change came back. Your draft is still here.',
  unchanged: 'The tool left the function unchanged.',
  budget: 'The tool hit its limit before finishing. Try a smaller change.',
  timeout: 'The tool ran out of time. Try a smaller change.',
  'out of scope': 'The tool didn’t return a single usable file. No suggestion was kept.',
}

const steps = {
  checking: ['Checking the tested pair','Gauge is checking the saved result, available memory and current load.'],
  verifying: ['Verifying the files','Checking each model file against its saved fingerprint.'],
  loading: ['Loading the model','Starting the local server and checking where the layers run.'],
  editing: ['Editing a temporary copy','The coding tool has up to three minutes to change one file.'],
} as const

function waiting(root: HTMLElement, cancel: () => void, stopping = false, row?: Pairing) {
  root.innerHTML = `<section class="focus">
    <p class="kicker">${row ? pairLabel(row) : 'Local coding tool'}</p>
    <h1 class="stage">${steps.checking[0]}</h1>
    <p class="reason edit-step" role="status">${steps.checking[1]}</p>
    <button class="secondary" type="button">Cancel edit</button></section>`
  const button = root.querySelector('button')!
  const status = root.querySelector<HTMLElement>('[role="status"]')!
  const heading = root.querySelector('h1')!
  let stopRequested = false
  const stop = () => {
    stopRequested = true
    heading.textContent = 'Stopping the edit'
    button.disabled = true
    status.textContent = 'Stopping the local tool and releasing memory…'
  }
  button.onclick = () => { stop(); cancel() }
  if (stopping) {
    stop()
    button.hidden = true
  } else button.focus()
  let confirmed = stopping
  return {
    update(state: EditStatus) {
      if (state.stopping) return this.confirm()
      if (stopRequested || !state.phase) return
      const [title, detail] = steps[state.phase]
      if (heading.textContent !== title) {
        heading.textContent = title
        status.textContent = detail
      }
    },
    confirm() {
      if (!confirmed) stop()
      button.hidden = true
      confirmed = true
    },
    failed() {
      if (confirmed) return
      heading.textContent = 'The coding tool may still be running'
      status.textContent = 'Couldn’t confirm the stop. Try again or close Gauge.'
      button.disabled = false
      if (button.isConnected && document.activeElement === document.body) button.focus()
    },
  }
}

// Only a recovered window needs a status read to infer completion. When
// the original request is alive, wait for its own result, even after idle.
function watch(root: HTMLElement, id: string, controls: ReturnType<typeof waiting>, done?: (releasedId: string) => void) {
  const current = root.firstElementChild
  const poll = async () => {
    if (current !== root.firstElementChild) return
    try {
      const state = await api.editStatus()
      if (current !== root.firstElementChild) return
      if (!state) { done?.(id); return }
      if (state.editId !== id) {
        if (done) reconnect(root, state, done)
        return
      }
      controls.update(state)
    } catch {
      // A missed poll cannot undo a confirmed stop. Keep checking the same ID.
    }
    window.setTimeout(poll, 500)
  }
  void poll()
}

export function reconnect(root: HTMLElement, status: EditStatus, done: (releasedId: string) => void) {
  const controls = waiting(root, () => void api.stopEdit(status.editId).then(controls.confirm, controls.failed), status.stopping)
  controls.update(status)
  watch(root,status.editId,controls,done)
}

export function editor(root: HTMLElement, c: Comparison, done: () => void, draft = example, issue?: { message: string, cancelled: boolean }) {
  const row = pick(c)
  if (!row || !c.clients || c.blocked) return done()
  root.innerHTML = form(c)
  window.scrollTo({top:0})
  const el = root.querySelector<HTMLFormElement>('#snippet')!
  const source = el.querySelector<HTMLTextAreaElement>('#source')!
  const request = el.querySelector<HTMLTextAreaElement>('#instruction')!
  const allow = el.querySelector<HTMLInputElement>('#allow')
  const note = el.querySelector<HTMLElement>('[role="status"]')!
  if (issue) {
    note.classList.add(issue.cancelled ? 'cancelled' : 'failed')
    note.textContent = issue.message
  }
  source.value = draft.source
  request.value = draft.instruction
  function check(input: HTMLTextAreaElement, id: string, limit: number) {
    const n = bytes(input.value)
    const label = el.querySelector<HTMLElement>(id)!
    label.textContent = `${n.toLocaleString('en-US')} / ${limit.toLocaleString('en-US')} bytes`
    input.setCustomValidity(n > limit ? 'Shorten this text to fit the byte limit.' :
      !input.value.trim() || input.value.includes('\0') ? 'Use plain text with at least one visible character.' : '')
    label.classList.toggle('invalid', !input.validity.valid)
  }
  el.oninput = () => { check(source, '#source-count',4096); check(request, '#request-count',600) }
  el.dispatchEvent(new Event('input'))
  el.onsubmit = async e => {
    e.preventDefault()
    if (!el.isConnected || !el.reportValidity()) return
    const snippet = {source:source.value, instruction:request.value}
    const pair = {model:row.modelId, client:row.client.id}
    const target = {study:c.report.study.id, pair, allowMapped:allow?.checked ?? false}
    let cancelled = false
    const started = performance.now()
    let id: string | undefined
    const controls = waiting(root, () => {
      cancelled = true
      if (id) void api.stopEdit(id).then(controls.confirm, controls.failed)
    },false,row)
    const retry = (message: string) => editor(root,c,done,snippet,{message,cancelled})
    try {
      id = await api.reserveEdit()
      if (cancelled) {
        await api.stopEdit(id)
        return retry('Cancelled before sending the code.')
      }
      watch(root,id,controls)
      const reply = await api.suggest(id,target,snippet)
      if (cancelled) return retry('Edit cancelled. The reply was discarded.')
      if (reply.pair.client !== pair.client || reply.pair.model !== pair.model)
        return retry('The pairing changed. No suggestion was kept.')
      const suggestion = reply.suggestion
      if (suggestion.status !== 'complete') return retry(messages[suggestion.status])
      if (!suggestion.text) return retry(messages.missing)
      review(root,row,snippet.source,suggestion,performance.now() - started,c.report.local.machine.platform)
    } catch (e) {
      // Only this window has the draft, and only for its own reservation.
      const released = (releasedId: string) => releasedId === id
        ? retry(messages.missing)
        : done()
      try {
        const running = await api.editStatus()
        if (running) return reconnect(root, running, released)
      } catch {
        if (id) return reconnect(root, {editId:id,stopping:false,phase:'checking'}, released)
      }
      retry(cancelled ? 'Edit cancelled. No suggestion was kept.' : String(e))
    }
  }
  if (issue) {
    note.tabIndex = -1
    note.focus()
  } else root.focus()
}
