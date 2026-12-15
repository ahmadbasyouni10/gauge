import { matchPlan } from './plan-import.mjs'
import { num } from './data.mjs'

export function trialForm(root, machine, { esc, icon, plan, startSeries }) {
  const files = machine.inventory.filter((f) => f.complete && f.shards <= 32)
  const free = machine.gpu?.freeMiB
  const proofs = new Map()
  const initial = (file) => ({
    file,
    proof: proofs.get(file.path),
    layers: !Number.isFinite(free) ? 0 : file.bytes / 2 ** 20 + 1024 < free ? 99 : '',
    cpuExperts: 0,
  })
  let queue = files.length ? [initial(files[0])] : []
  let review = false
  let pending = false
  const select = (entries) =>
    entries.map(([value, title]) => `<option value="${value}">${esc(title)}</option>`).join('')
  const configurations = files.map((f, i) => [i, f.name + ' · ' + num(f.bytes / 2 ** 30, 2) + ' GiB'])
  root.innerHTML = `<form class="batch">
  <section class="panel">
    <div class="between wrap"><h2>Test queue</h2>
    <button type="button" data-load>${icon('upload')}Import plan</button><input type="file" hidden accept=".json"></div>
    ${machine.task?.message ? `<p class="run-problem" role="status">Last run · ${esc(machine.task.message)}</p>` : ''}
    <p>Test one configuration at a time. Use the same model twice to compare offload settings.</p>
    <div data-match></div>
    <div data-trials></div>
    <div class="between wrap"><button data-add type="button">${icon('plus')}Add trial</button>
    <a class="link" href="#models">Plan a comparison ${icon('arrow-right')}</a></div>
    <details><summary>How do I set GPU layers?</summary><p>Use 0 for CPU only or 99 to request up to 99 layers on the GPU. Lower it if memory is tight. For a mixture-of-experts model, CPU expert layers keeps expert weights from the first N layers in system memory. Use 0 for a dense model. A larger context depth also needs more memory.</p></details>
    <small>Measurements start after file verification and warmup. The runtime may cache file data between trials. Repeat close results in reverse order.</small>
  </section>
  <section class="panel">
    <h2>Shared settings</h2>
    <div class="batch-opts">
      <label>Desktop profile<select name="scenario">${select([
        ['Desktop', 'Everyday apps'],
        ['Quiet', 'Quiet desktop'],
        ['Busy', 'Heavy workload'],
      ])}</select></label>
      <label>Prior tokens<select name="depths">${select([
        ['0', '0 · Quick check'],
        ['0,4096', '0 and 4K'],
        ['0,4096,8192', '0, 4K and 8K'],
        ['0,4096,8192,16384', '0, 4K, 8K and 16K'],
      ])}</select></label>
      <label>Repeats per test<select name="repeats"><option>1</option><option selected>3</option><option>5</option><option>10</option></select></label>
      <label>KV cache<select name="cache"><option value="f16">FP16</option><option value="q8_0">Q8_0</option></select></label>
      <label>CPU threads<input type="number" name="threads" min="0" max="1024" value="0" required><small>0 uses the runtime default.</small></label>
    </div>
    <div data-review hidden></div>
    <p data-note role="status"></p>
    <div class="wrap"><button class="primary" data-start>Review trials ${icon('arrow-right')}</button><button type="button" data-edit hidden>Edit</button></div>
    <p>512 prompt tokens and 128 generated tokens per depth. Close other inference servers before starting. No automatic downloads.</p>
  </section>
  </form>`
  const $ = (s) => root.querySelector(s)
  const form = $('form'),
    trials = $('[data-trials]'),
    add = $('[data-add]'),
    input = $('input[type=file]'),
    note = $('[data-note]')
  function draw() {
    const enabled = files.length > 0
    add.disabled = !enabled || queue.length >= 5
    trials.innerHTML =
      queue
        .map(
          (
            { file, layers, cpuExperts, proof },
            i,
          ) => `<div class="trial-choice" data-trial-index="${i}">
      <div class="between"><b>Trial ${i + 1}</b><button type="button" class="plain" data-remove="${i}" aria-label="Remove trial ${i + 1}">Remove</button></div>
      <select aria-label="Trial ${i + 1} model" data-file>${select(configurations)}</select>
      <small>${esc(file.path)} · ${file.shards} ${file.shards === 1 ? 'file' : 'files'}${proof?.sha256.some(Boolean) ? ' · Check against plan SHA-256' : ''}</small>
      <div class="trial-fields">
        <label>GPU layers<input type="number" data-setting="layers" required min="0" max="999" value="${esc(layers)}" placeholder="Set explicitly"></label>
        <label>CPU expert layers<input type="number" data-setting="cpuExperts" required min="0" max="999" value="${esc(cpuExperts)}"></label>
      </div>
      ${Number.isFinite(free) && file.bytes / 2 ** 20 + 1024 >= free ? '<p class="caution">Weights and working memory may exceed available VRAM. Set offload explicitly and check available RAM.</p>' : ''}
      </div>`,
        )
        .join('') ||
      `<p class="empty-queue">${enabled ? 'Add a local trial to begin.' : 'Place a complete GGUF file or shard set in LocalAI beside this project, then refresh. You can still inspect a plan.'}</p>`
    trials.querySelectorAll('[data-file]').forEach((s, i) => (s.value = files.indexOf(queue[i].file)))
    $('[data-start]').disabled = !queue.length
  }
  function load(text) {
    const report = matchPlan(text, machine.inventory)
    const installed = report.items.filter((item) => item.status === 'ready')
    proofs.clear()
    for (const item of installed) proofs.set(item.path, item)
    queue = installed.map((item) => initial(files.find((f) => f.path === item.path)))
    $('[data-match]').innerHTML =
      `<div class="match-report"><b>${installed.length} of ${report.items.length} matched on disk</b>
    ${report.items.map((i) => `<p><b>${esc(i.name)}</b> · ${esc(i.reason)}</p>`).join('')}
    ${report.context ? `<p>Planned capacity was ${num(report.context, 0)} tokens. Choose the number of prior tokens to measure separately.</p>` : ''}</div>`
    note.textContent = ''
    draw()
  }
  $('[data-load]').onclick = () => input.click()
  input.onchange = async () => {
    const file = input.files[0]
    input.value = ''
    if (!file) return
    try {
      if (file.size > 1e6) throw Error('Select a test plan under 1 MB.')
      const text = await file.text()
      if (!review) load(text)
    } catch (e) {
      note.textContent = e.message
    }
  }
  add.onclick = () => {
    const file = files.find((f) => !queue.some((q) => q.file === f)) ?? files[0]
    queue.push(initial(file))
    draw()
    trials.lastElementChild.querySelector('select').focus()
  }
  trials.onclick = (e) => {
    const button = e.target.closest('[data-remove]')
    if (button) {
      queue.splice(Number(button.dataset.remove), 1)
      draw()
    }
  }
  trials.onchange = (e) => {
    const s = e.target
    const i = Number(s.closest('[data-trial-index]').dataset.trialIndex)
    if (s.hasAttribute('data-file')) {
      const file = files[Number(s.value)]
      queue[i] = initial(file)
      draw()
    }
  }
  trials.oninput = (e) => {
    if (e.target.dataset.setting)
      queue[Number(e.target.closest('[data-trial-index]').dataset.trialIndex)][
        e.target.dataset.setting
      ] = e.target.value
  }
  function freeze(value) {
    review = value
    for (const control of form.querySelectorAll('input,select,[data-remove],[data-add],[data-load]'))
      control.disabled = value
    add.disabled = value || !files.length || queue.length >= 5
    $('[data-review]').hidden = !value
    $('[data-edit]').hidden = !value
    $('[data-start]').textContent = value
      ? 'Start ' + queue.length + (queue.length === 1 ? ' trial' : ' trials')
      : 'Review trials'
  }
  $('[data-edit]').onclick = () => {
    freeze(false)
    note.textContent = ''
  }
  let payload
  form.onsubmit = async (e) => {
    e.preventDefault()
    if (!queue.length || pending) return
    if (!review) {
      const values = Object.fromEntries(new FormData(form))
      payload = {
        ...values,
        depths: values.depths.split(',').map(Number),
        threads: Number(values.threads),
        repeats: Number(values.repeats),
        trials: queue.map((q) => ({
          model: q.file.path,
          expectedBytes: q.file.bytes,
          expectedHashes: q.proof?.sha256,
          layers: Number(q.layers),
          cpuExperts: Number(q.cpuExperts),
        })),
      }
      if (payload.trials.some((t) => t.layers === 0 && t.cpuExperts > 0)) {
        note.textContent = 'Set CPU expert layers to 0 for CPU-only runs.'
        return
      }
      freeze(true)
      $('[data-review]').textContent =
        queue.length +
        ' configurations × ' +
        payload.depths.length +
        ' depths × 2 tests × ' +
        payload.repeats +
        ' repeats. Results are saved locally after each trial.'
      note.textContent =
        'This will use CPU, RAM and possibly GPU memory until the queue finishes or you cancel.'
      return
    }
    try {
      pending = true
      $('[data-start]').disabled = true
      $('[data-edit]').disabled = true
      await startSeries(payload)
    } catch (e) {
      note.textContent = e.message
      $('[data-start]').disabled = false
      $('[data-edit]').disabled = false
      pending = false
    }
  }
  draw()
  if (plan)
    try {
      load(plan)
    } catch (e) {
      note.textContent = e.message
    }
}
