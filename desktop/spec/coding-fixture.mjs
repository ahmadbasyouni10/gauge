import { fixture } from './browser.mjs'

// Synthetic display data only. Rust owns grading, ordering and admission.
// Outcomes arrive in manifest order, one block of five per round.
const tasks = [
  ['intervals','Fix timeline merging',5],
  ['lru','Add expiration to an LRU cache',6],
  ['pages','Sync a paginated change feed',7],
  ['pool','Cancel queued work without stealing a slot',6],
  ['csv','Parse streamed CSV across chunk boundaries',6],
].map(([id,title,hiddenTotal],i) => ({id,title,hiddenTotal,publicTotal:3,fingerprint:String(i).repeat(64)}))
export const opencode = {id:'opencode',title:'OpenCode',version:'1.19.6',mode:'Build agent · file tools'}
const aider = {id:'aider',title:'Aider',version:'0.86.2',mode:'Whole-file edits'}
export const studyId = 'coding-' + '1'.repeat(64)
export const pair = {model:'large',client:'aider'}

export function row(modelId, client, results, seconds) {
  const large = modelId === 'large'
  const outcomes = [...results].map((result,i) => {
    const index = i % tasks.length
    const task = tasks[index]
    const solved = result === '+'
    const timeout = result === 'T'
    // Four minutes per slot, reversing models, tasks and clients in round two.
    const first = i < 5
    const leader = index%2 ? aider : opencode
    const step = 2*index + Number(client !== leader)
    const slot = (first ? 0 : 20) + (first === large ? 19-step : step)
    return {taskId:task.id, round:first ? 1 : 2, at:Date.UTC(2026,11,14,0,31+4*slot),
      status:timeout ? 'timeout' : 'complete', wallMs:timeout ? 180000 : seconds*1000,
      solved, edited:!timeout, publicPassed:timeout ? 0 : 3,
      hiddenPassed:timeout ? 0 : task.hiddenTotal-Number(!solved), calls:1, output:300}
  })
  return {modelId,client,title:large ? 'Fixture 35B A3B' : 'Fixture 9B',
    quant:large ? 'IQ3_XXS' : 'Q4_K_M', identity:large ? ['a','b'].map(x=>x.repeat(64)).join('.') : 'c'.repeat(64),
    layers:large ? 42 : 33, cpuExperts:large ? 29 : 0, attempts:outcomes.length, outcomes,
    solved:outcomes.filter(o=>o.solved).length,
    reliable:tasks.filter((_,i)=>outcomes[i].solved && outcomes[i+5].solved).length,
    wallMs:outcomes.reduce((ms,o)=>ms+o.wallMs,0),medianMs:seconds*1000}
}

export function data() {
  const home = fixture()
  home.machine.appsKnown = true
  const rows = [
    row('small',opencode,'+----+----',18), row('small',aider,'----------',12),
    row('large',opencode,'++-+-++---',45), row('large',aider,'++++-+++T-',36),
  ]
  const study = {id:studyId,at:Date.UTC(2026,11,14,3,7),tasks,rows,rounds:2,context:16384,
    engine:'llama.cpp b13171',hardware:'Fixture GPU',environment:'Windows + WSL2',cache:'q8_0',
    policy:{tokens:2048,seconds:180,calls:8,temperature:0,seed:42}}
  const local = {machine:{...home.machine,at:Date.UTC(2026,11,14,0,30)},
    threads:8,build:'b13171-win-cuda',
    workingSetMiB:8192,sha256:'d'.repeat(64),protocol:'e'.repeat(64)}
  home.coding = {report:{study,local},clients:true,mapped:false,blocked:null,missing:false,
    advice:{pick:3,order:[3,2,0,1],sameDriver:true,sameApps:true,grades:rows.map(()=>'cooked')}}
  return home
}
