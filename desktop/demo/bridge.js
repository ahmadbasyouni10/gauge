// Stands in for the Rust side when the interface runs in an ordinary browser.
// Everything it returns was saved from one RTX 3060 or computed for a simulated
// computer by native/examples/simulate.rs. The memory splits come from
// native/examples/splits.rs. The installed app never loads this.
const {home, board, index, traces, machines, splits} = await (await fetch('/demo/sample.json')).json()
const picked = new URLSearchParams(location.search).get('computer')
const simulated = machines[picked]
const base = simulated ?? home
const wait = ms => new Promise(done => setTimeout(done,ms))
const copy = structuredClone

let session = 0
let stage = {stage:'idle', fraction:null, output:'', run:null, error:null}
const move = (next, id = session) => { if (id === session) stage = {...stage,...next,sessionId:String(id)} }

const reading = sample => ({...home.machine, at:Date.now(), ramAvailable:sample.ramAvailable, gpus:[{...home.machine.gpus[0],
  used:sample.vramUsed, free:sample.vramFree, temperature:sample.temperature, utilization:sample.utilization, watts:sample.watts, fan:sample.fan}]})

/** Play a saved test back at its recorded speed. */
async function replay(run, trace) {
  const id = ++session
  stage = {job:'test', stage:'preflight', fraction:null, output:'', run:null, error:null, sessionId:String(id)}
  await wait(500)
  for (let i = 0; i <= 10; i++) { move({stage:'verify',fraction:i/10},id); await wait(90) }
  const started = performance.now()
  const samples = trace.samples ?? []
  while (id === session) {
    const ms = performance.now()-started
    if (ms > (trace.finishedMs ?? samples.at(-1)?.ms ?? 0)) break
    const sample = samples.findLast?.(s => s.ms <= ms)
    move({stage:ms < trace.promptMs ? 'load' : 'generate', fraction:ms < trace.promptMs ? ms/trace.promptMs : null,
      machine:sample && ms < trace.promptMs ? reading(sample) : undefined},id)
    await wait(60)
  }
  for (const [i] of run.checks.entries()) { move({stage:'check',fraction:i/run.checks.length},id); await wait(260) }
  move({stage:'complete',fraction:1,run},id)
}

const quote = choices => {
  const row = !simulated && index.rows.find(row => row.setup.model.id === choices.selected)
  // One model per simulated computer. The saved chat tests say nothing about other jobs.
  const only = simulated ? base.projection.files.filter(f => f.id === base.setup.model.id) : base.projection.files
  const chat = ['quick','standard','deep'].includes(choices.level)
  return copy({...base, choices, ruledOutChat:chat ? base.ruledOutChat : 0, machine:{...base.machine,at:Date.now()},
    setup:row ? {...row.setup,context:choices.context} : base.setup,
    projection:row ? {...base.projection,...splits[choices.selected]} : {...base.projection,files:only}})
}

const commands = {
  home: ({choices}) => quote(choices),
  sample: () => ({...base.machine,at:Date.now()}),
  board: () => simulated ? {tests:0,elsewhere:0,rows:[]} : board,
  browse: ({choices}) => {
    if (simulated) throw 'The demo has a model list for the RTX 3060 only.'
    return {...index,choices,rows:index.rows.map(row => ({...row,setup:{...row.setup,context:choices.context}}))}
  },
  rendered: () => null,
  edit_status: () => null,
  simulate: ({profile,choices}) => ({...machines[profile],choices}),
  history_page: ({after}) => {
    const at = after === null ? 0 : base.history.findIndex(run => run.id === after)+1
    const runs = base.history.slice(at,at+40)
    return {runs, next:at+runs.length < base.history.length ? runs.at(-1).id : null, skipped:0, reviewable:base.reviewable ?? {}}
  },
  replay: ({id}) => traces[id] ?? null,
  start: ({offer}) => {
    if (offer.job !== 'test') throw 'Chat needs the installed app. The demo has no model to talk to.'
    const run = home.history.find(run => traces[run.id] && offer.model === index.rows.find(row =>
      row.setup.model.files.map(file => file.sha256).join('.') === run.identity)?.setup.model.id)
    if (!run) throw 'The demo has no recording of this model. Open Models and pick one marked “tokens/s”.'
    void replay(run,traces[run.id])
  },
  status: () => stage,
  stop: () => { session++; stage = {...stage,stage:'cancelled'} },
  open_source: ({url}) => { open(url,'_blank','noopener') },
}

window.__TAURI__ = {core:{invoke:async (name,args = {}) => {
  if (!commands[name]) throw 'This part needs the installed app.'
  return copy(commands[name](args) ?? null)
}}}

const labels = {'':'RTX 3060, saved tests','nvidia-8':'NVIDIA, 8 GB','nvidia-24':'NVIDIA, 24 GB',amd:'AMD',intel:'Intel Arc',
  'apple-8':'Mac, 8 GB','apple-128':'Mac, 128 GB',cpu:'No graphics card',low:'Almost out of memory',hot:'Running hot',
  missing:'Missing readings',offline:'Offline'}
const bar = document.createElement('form')
bar.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:20;display:flex;align-items:center;gap:8px;padding:6px 6px 6px 12px;font:var(--body);color:var(--soft);background:var(--raised);border-radius:var(--medium);box-shadow:var(--shadow)'
bar.innerHTML = `<label for="computer">Demo data</label><select id="computer" name="computer" style="font:inherit;color:var(--ink);background:var(--surface);border:1px solid var(--edge);border-radius:var(--small);padding:4px 8px">${
  Object.entries(labels).map(([id,label]) => `<option value="${id}"${id === (picked ?? '') ? ' selected' : ''}>${label}</option>`).join('')}</select>`
bar.onchange = () => bar.submit()
document.body.append(bar)
// Tickets are drawn by the installed app.
document.head.insertAdjacentHTML('beforeend','<style>[data-action=ticket] { display: none }</style>')
await import('/app.js')
