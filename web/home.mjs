import { shortlist } from './fit.mjs'
import { instruments, monitorDetail } from './monitor.mjs'
import { machineControl } from './machine.mjs'
import { board } from './hardware.mjs'
import { depth, num } from './data.mjs'

const workloads = [
  ['chat', 'General'],
  ['code', 'Coding'],
  ['agent', 'Agents'],
  ['math', 'Math'],
]
const contexts = [4096, 8192, 16384, 32768, 65536, 131072]
const store = { workload: 'chat', context: 8192, manual: null, expanded: false }
export function preferences() {
  return { ...store }
}
const time = (s) =>
  new Date(s).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const gib = (n) => num(n, 1) + ' GiB'
const q = (id) => document.getElementById(id)

export function home(
  root,
  { state, history, icon, esc, tip, dialog, newRun, snapshot, launch, refresh },
) {
  let live = state
  let scan = state
  let fit
  const manual = () => store.manual
  function panel() {
    const custom = manual()
    const detected = !!live && !custom
    const title = detected
      ? 'Your hardware'
      : custom
        ? 'Memory budget'
        : 'Find a model for your hardware'
    root.innerHTML = `<div class="workbench">
      <div class="between wrap workhead"><div class="row"><h1>${title}</h1>${detected ? '<span class="now"><i></i>Live</span>' : ''}</div>
        <div class="row">${detected ? `<button id="specs">${icon('cpu')}System details</button>` : ''}
        ${custom && live ? '<button id="automatic">Use live readings</button>' : ''}
        ${detected || custom ? `<button id="customize">${icon('sliders-horizontal')}Edit budget</button>` : ''}</div>
      </div>
      ${
        detected
          ? '<section class="decks" id="instruments"></section>'
          : custom
            ? `<section class="panel budgetline">${icon('memory-stick')}<b>${esc(custom.name || 'Manual settings')}</b> ${custom.memory === 'discrete' ? gib(custom.gpu) + ' available VRAM · ' : ''} ${gib(custom.ram)} available ${custom.memory === 'unified' ? 'unified memory' : 'RAM'} <span>${esc(custom.captured || '')}</span></section>`
            : `<section class="welcome"><div class="device-drawing">${board()}<span>Hardware illustration</span></div>
        <div><h2>${snapshot ? 'Open the local app to detect this computer' : 'Waiting for hardware readings'}</h2><p>${snapshot ? 'This offline file cannot read GPU counters. Start Gauge.cmd or run node server/app.mjs in the project folder. You can also estimate fit with a memory budget.' : 'Retry the connection or enter the memory available on your system.'}</p>
        <div class="wrap">${snapshot ? launch : '<button id="retry">Check again</button>'}<button id="customize">Enter memory or import JSON</button> <a class="btn" href="#examples">Examples</a></div></div></section>`
      }
      <section class="picks">
        <div class="between wrap pickhead"><div><h2>Models to try</h2><p id="fitline"></p></div>
          <div class="wrap choices"><div class="segment" aria-label="Workload">${workloads.map(([id, name]) => `<button data-use="${id}" aria-pressed="${store.workload === id}">${name}</button>`).join('')}</div>
          <select id="size" aria-label="Context window">${contexts.map((n) => `<option value="${n}" ${n === store.context ? 'selected' : ''}>${depth(n)} context</option>`).join('')}</select></div></div>
        <div id="recommendations"></div>
        <div class="between wrap fitfoot"><span id="fitnote"></span><a href="#discover">Discover more models ${icon('arrow-right')}</a></div>
      </section>
      <div id="inventory"></div>
    </div>`
    if (detected) instruments(q('instruments'), live)
    if (q('customize')) q('customize').onclick = edit
    if (q('specs'))
      q('specs').onclick = () =>
        live &&
        dialog(
          'System details',
          monitorDetail(live) +
            '<p>Read-only snapshot. Utilization and power cover the whole device. The illustration is a generic graphics card.</p>',
        )
    if (q('automatic'))
      q('automatic').onclick = () => {
        store.manual = null
        scan = live
        panel()
      }
    if (q('retry'))
      q('retry').onclick = async () => {
        await refresh()
        scan = live
        panel()
      }
    for (const b of root.querySelectorAll('[data-use]'))
      b.onclick = () => {
        store.workload = b.dataset.use
        for (const v of root.querySelectorAll('[data-use]')) v.setAttribute('aria-pressed', v === b)
        render()
      }
    q('size').onchange = (e) => {
      store.context = +e.target.value
      render()
    }
    render()
  }
  function edit() {
    const prev = manual()
    const gpu = prev?.gpu ?? fit?.gpuGiB
    const ram = prev?.ram ?? fit?.ramGiB
    const chosen = prev?.memory || fit?.memory || 'discrete'
    const field = (id, name, v) =>
      `<label>${name}<input id="${id}" type="number" min="0" max="1000000" step="any" required value="${Number.isFinite(v) ? Math.floor(v * 100) / 100 : ''}"></label>`
    dialog(
      'Available memory',
      `<p>Enter free memory after opening the apps you want to keep. Leave out disk space and swap.</p>
    <form id="manual"><label>Memory layout<select id="memtype">${[
      ['discrete', 'Separate GPU memory'],
      ['unified', 'Unified memory'],
      ['cpu', 'CPU only'],
    ]
      .map(([id, t]) => `<option value="${id}" ${id === chosen ? 'selected' : ''}>${t}</option>`)
      .join('')}</select></label>
    <div class="split">${field('vgib', 'Free VRAM · GiB', gpu)}${field('rgib', 'Free RAM · GiB', ram)}</div>
    <button class="primary">Apply budget</button></form><div class="stack" id="snapshotPicker"></div>`,
    )
    const update = () => {
      q('vgib').disabled = q('memtype').value !== 'discrete'
      q('vgib').parentElement.hidden = q('vgib').disabled
    }
    update()
    q('memtype').onchange = update
    let imported
    machineControl(q('snapshotPicker'), (m, g) => {
      imported = m
      q('vgib').value = g ? Math.floor(g.free * 100) / 100 : ''
      q('rgib').value = m.ram == null ? '' : Math.floor(m.ram * 100) / 100
      q('memtype').value = g ? 'discrete' : /darwin|macos/i.test(m.name) ? 'unified' : 'cpu'
      update()
    })
    q('manual').oninput = () => {
      imported = null
    }
    q('manual').onsubmit = (e) => {
      e.preventDefault()
      store.manual = {
        gpu: q('vgib').disabled ? 0 : +q('vgib').value,
        ram: +q('rgib').value,
        memory: q('memtype').value,
        name: imported?.name,
        captured: imported?.captured,
      }
      q('modal').close()
      panel()
    }
  }
  function render() {
    const budget = manual()
    const machine = budget
      ? { gpu: { freeMiB: budget.gpu * 1024 }, ram: { freeGiB: budget.ram } }
      : scan
    fit =
      machine &&
      shortlist({
        state: machine,
        history: budget ? [] : history,
        memory: budget?.memory,
        context: store.context,
        workload: store.workload,
      })
    const rows = fit?.candidates || []
    const matches = rows.filter((r) => r.eligible)
    root.querySelector('.picks').hidden = !fit?.ready
    const list = q('recommendations')
    q('fitline').textContent = fit?.ready
      ? matches.length + ' of ' + rows.length + ' starter configurations fit the estimated budget.'
      : 'Choose a memory budget to see estimates.'
    if (!fit?.ready) return
    const canRun = (r) =>
      r.installed && live?.capabilities?.benchmark && live?.models.includes(r.filename) && !budget
    list.innerHTML = `<div class="fitrows">
      <div class="pickrow columnheads"><span>Model / quantization</span><span>Estimated use ${tip('Memory estimate', 'Weights, estimated FP16 key and value memory for one sequence and 1 GiB for the runtime. Actual allocations vary.')}</span><span>Placement</span><span>Measured speed ${tip('Measured speed', 'Generation speed from a matching saved run. Check the recorded depth before comparing speeds.')}</span><span></span></div>
      ${rows
        .slice(0, store.expanded ? rows.length : 3)
        .map((r, i) => {
          const size = r.placement === 'GPU' ? fit.usableGpuGiB : fit.usableGpuGiB + fit.usableRamGiB
          const width = size ? Math.min(100, (r.estimatedGiB * 100) / size) : 100
          return `<div class="pickrow ${!r.eligible ? 'unlikely' : ''}">
        <div class="picktitle"><button data-why="${i}">${esc(r.name)} ${icon('chevron-right')}</button>
        <small>${esc(r.quant)} · ${r.installed ? 'On disk' : num(r.downloadGB, 1) + ' GB download'}</small></div>
        <div class="need"><b>${gib(r.estimatedGiB)}</b><div aria-hidden="true"><i style="width:${width}%"></i></div></div>
        <div class="place"><span>${!r.eligible ? 'Over budget' : r.placement === 'Hybrid' ? 'GPU + CPU' : r.placement}</span></div>
        <div class="recorded">${r.measured ? `<a href="#overview" data-do="view:${history.findIndex((a) => a.id === r.measured.id)}">${num(r.measured.decode)} tok/s</a><small>${r.measured.depth ? depth(r.measured.depth) + ' prior tokens' : 'Empty context'}</small>` : '<small>Untested</small>'}</div>
        <div class="pickaction">${!r.eligible ? `<button data-why="${i}">Why?</button>` : canRun(r) ? `<button data-runfile="${i}" class="primary">${icon('play')}Benchmark</button>` : `<a class="btn" href="${esc(r.url)}" target="_blank" rel="noreferrer">View file ${icon('arrow-up-right')}</a>`}</div></div>`
        })
        .join('')}
      <div class="pickmore between wrap"><button class="plain" id="expandModels">${store.expanded ? 'Show fewer' : 'Show all ' + rows.length} ${icon(store.expanded ? 'arrow-up' : 'chevron-down')}</button>
      <span>${budget ? 'Manual estimate' : `<span id="scanTime">${scan?.sampledAt ? 'Budget at ' + time(scan.sampledAt) : 'Current budget'}</span> <button id="rescan" class="plain">${icon('refresh-cw')}Rescan</button>`}</span></div>
    </div>`
    q('fitnote').textContent =
      (fit.memory === 'discrete' ? 'Reserves 1 GiB VRAM and 2 GiB RAM. ' : 'Reserves 2 GiB RAM. ') +
      'A memory estimate alone cannot predict accuracy.'
    q('expandModels').onclick = () => {
      store.expanded = !store.expanded
      render()
      q('expandModels').focus({ preventScroll: true })
    }
    if (q('rescan'))
      q('rescan').onclick = async (e) => {
        const b = e.currentTarget
        b.disabled = true
        await refresh()
        if (!b.isConnected) return
        if (live) {
          scan = live
          render()
          q('scanTime').textContent = 'Budget checked at ' + time(Date.now())
        } else {
          b.disabled = false
          q('scanTime').textContent = 'Connection lost'
        }
      }
    list
      .querySelectorAll('[data-runfile]')
      .forEach((b) => (b.onclick = () => newRun(rows[+b.dataset.runfile].filename)))
    list.querySelectorAll('[data-why]').forEach(
      (b) =>
        (b.onclick = () => {
          const r = rows[+b.dataset.why]
          dialog(
            r.name,
            `<p>${esc(r.quant)} at ${depth(store.context)} context · ${r.placement}</p>
      <div class="specrow">Weights <b>${gib(r.weightsGiB)}</b></div><div class="specrow">Estimated context memory <b>${gib(Math.max(0, r.estimatedGiB - r.weightsGiB - 1))}</b></div>
      <div class="specrow">Runtime allowance <b>1.0 GiB</b></div><div class="specrow">Total <b>${gib(r.estimatedGiB)}</b></div>
      <p>${esc(r.reason)} ${r.placement === 'Hybrid' ? 'Some layers may need system memory. Speed depends on the offload settings.' : ''}</p>
      <p>On-disk models and GPU fit influence the order. Run a task with known answers to check accuracy.</p>
      <a class="btn" target="_blank" rel="noreferrer" href="${esc(r.url)}">Open on Hugging Face ${icon('arrow-up-right')}</a>`,
          )
        }),
    )
    const extras = (budget ? [] : (scan?.inventory ?? [])).filter(
      (v) => !rows.some((r) => r.installed && r.filename === v.path),
    )
    q('inventory').innerHTML = extras.length
      ? `<section class="morefiles"><h2>Other local files</h2><p>Outside the starter catalog. Inspect the file metadata before choosing a configuration.</p>
      ${extras
        .map(
          (
            v,
          ) => `<div class="specrow"><span>${esc(v.name)}</span><b>${gib(v.bytes / 2 ** 30)} · ${v.shards}/${v.expectedShards} files</b>
      ${!v.complete ? 'Incomplete' : v.benchmarkable && live?.capabilities?.benchmark ? `<button data-extra="${esc(v.path)}">Benchmark</button>` : 'Manual setup'} ${v.complete ? `<a class="btn" href="#models/local/${encodeURIComponent(v.path)}">Inspect ${icon('arrow-right')}</a>` : ''}</div>`,
        )
        .join('')}</section>`
      : ''
    q('inventory')
      .querySelectorAll('[data-extra]')
      .forEach((b) => (b.onclick = () => newRun(b.dataset.extra)))
  }
  panel()
  return (next) => {
    const reconnected = !live && next
    live = next
    if (manual() || !root.querySelector('.workbench')) return
    if (reconnected) {
      scan = next
      panel()
      return
    }
    if (q('instruments')) instruments(q('instruments'), next)
    if (next && scan?.chat !== next.chat) {
      scan = next
      render()
    }
  }
}
