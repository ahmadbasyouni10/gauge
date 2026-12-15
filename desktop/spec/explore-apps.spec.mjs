import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { answerComparison, answerFor, eligible, reviewLevel, sameApps, trialFor } from '../dist/explore-data.js'

const home = JSON.parse(readFileSync(new URL('rtx3060.json',import.meta.url)))

// Synthetic answer checks and environment readings for two file variants.
function trials(backend = 'cuda') {
  const {machine,setup} = structuredClone(home)
  const {platform,arch,threads} = machine
  const gpu = machine.gpus[0]
  gpu.backend = backend
  if (backend !== 'cuda') gpu.driver = null
  Object.assign(machine,{apps:[],appsKnown:true,gpus:backend === 'cpu' ? [] : [gpu]})
  Object.assign(setup,{backend,gpu:backend === 'cpu' ? null : gpu.name,layers:backend === 'cpu' ? 0 : 33})
  const rows = ['Q4_K_M','Q5_K_M'].map((quant,i) => {
    const s = structuredClone(setup)
    s.model.quant = quant
    const identity = s.model.files[0].sha256 = String(i).repeat(64)
    const answer = s.last = {...s.last,quant,identity,backend,gpu:s.gpu ?? '',layers:s.layers,apps:[],
      environment:{platform,arch,threads,driver:gpu.driver,status:'stable'},
      checkLevel:'quick',checks:['Chat follow-up','Follow instructions','Extract JSON'].map(name=>({name,passed:true})),
      verdict:{grade:'cooking',passed:3,expected:3}}
    return {setup:s,answer,ruledOut:false}
  })
  return {machine,rows,choices:{level:'quick'}}
}

test('only a complete current scan can confirm even an empty set of categories',()=>{
  for (const apps of [[],['browser']]) {
    const data = trials()
    const row = data.rows[0]
    data.machine.apps = row.answer.apps = apps
    assert(eligible(data,row,'chat',true))
    for (const current of [{appsKnown:false},{appsKnown:undefined},{appsKnown:true,unavailable:true}]) {
      Object.assign(data.machine,current)
      assert(!sameApps(data,row.answer))
      assert(!eligible(data,row,'chat',true))
      assert(eligible(data,row,'chat',false))
    }
  }
})

test('interrupted or mismatched trials still count as answers but cannot join exact comparisons',()=>{
  for (const change of [
    {status:'missing'}, {status:'unknown'}, {status:'conflict'}, {status:'changed'},
    {driver:'different'}, {driver:null}, {driver:' '}, {threads:8}, {platform:'linux'}, {arch:'aarch64'},
  ]) {
    const data = trials()
    const [a,b] = data.rows
    Object.assign(b.answer.environment,change)
    for (const job of ['chat','json']) {
      assert(eligible(data,b,job,false))
      assert(!eligible(data,b,job,true),JSON.stringify(change))
    }
    for (const row of [a,b]) assert.equal(answerComparison(row,data.rows),'',JSON.stringify(change))
  }
})

test('matching CPU runs need no driver, while CUDA needs two known versions',()=>{
  for (const backend of ['cpu','cuda']) {
    const data = trials(backend)
    const row = data.rows[0]
    assert(eligible(data,row,'chat',true))
    const note = answerComparison(row,data.rows)
    assert.match(note,/had the same result/)
    assert.doesNotMatch(note,/driver/)
    if (backend === 'cpu') continue
    for (const value of [null,'  ','unknown','N/A']) {
      data.machine.gpus[0].driver = value
      for (const r of data.rows) r.answer.environment.driver = value
      assert(!eligible(data,row,'chat',true))
      assert.equal(answerComparison(row,data.rows),'')
    }
  }
})

test('the same three-question count cannot bridge chat, JSON and other tasks',()=>{
  const data = trials('cpu')
  const [row,other] = data.rows
  const json = row.focused = {...structuredClone(row.answer),id:'json',checkLevel:'json',
    checks:['Extract JSON','List open orders','Apply a correction'].map(name=>({name,passed:true}))}
  data.choices.level = 'json'
  assert.equal(trialFor(row,'json'),json)
  assert.equal(trialFor(row,'quick'),row.answer)
  assert.equal(trialFor(row,'math'),null)
  assert.equal(reviewLevel(data,row),'json')
  assert(eligible(data,row,'json',true))
  assert(eligible(data,other,'json',false))
  assert(!eligible(data,other,'json',true))
  assert.equal(answerComparison(row,data.rows,'json'),'')
  for (const invalid of [
    {verdict:{...json.verdict,expected:6}},
    {verdict:{...json.verdict,passed:2}},
    {checks:json.checks.slice(0,2)},
    {checks:json.checks.map((q,i)=>({...q,passed:i!==2}))},
    {verdict:{grade:'ungraded'}},
  ]) {
    row.focused = {...json,...invalid}
    assert(!eligible(data,row,'json',false))
    assert(!eligible(data,row,'json',true))
  }
  row.focused = {...json,verdict:{grade:'cooked',reason:'failed',passed:2,expected:3}}
  assert(!eligible(data,row,'json',false))
  assert(!eligible(data,other,'json',true))
  // A reference to the overlapping question must still come from chat.
  row.setup.last = json
  row.taskRunIds = {'Extract JSON':json.id}
  assert.equal(answerFor(row,'Extract JSON'),null)
  row.answer = json
  data.choices.level = 'quick'
  assert(!eligible(data,row,'chat',false))
  assert(!eligible(data,row,'chat',true))
})

test('Metal and Vulkan allow two unreported versions but reject one or an ambiguous GPU',()=>{
  for (const backend of ['metal','vulkan']) {
    const data = trials(backend)
    const [a,b] = data.rows
    const gpu = data.machine.gpus[0]
    assert(eligible(data,a,'chat',true))
    assert.match(answerComparison(a,data.rows),/Graphics driver versions weren’t available/)
    gpu.driver = b.answer.environment.driver = 'known'
    assert(!eligible(data,a,'chat',true))
    for (const row of data.rows) assert.equal(answerComparison(row,data.rows),'')
    a.answer.environment.driver = gpu.driver
    assert(eligible(data,a,'chat',true))
    data.machine.gpus.push({...gpu,index:1})
    assert(!eligible(data,a,'chat',true))
  }
})
