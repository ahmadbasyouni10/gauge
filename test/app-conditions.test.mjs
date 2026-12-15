import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = name => readFileSync(new URL('../'+name,import.meta.url),'utf8')
const raw = read('docs/research/apps.json')
const study = JSON.parse(raw)
const {runs} = study
const notes = read('docs/research/apps.md')
const fields = (value,names) => assert.deepEqual(Object.keys(value).sort(),names.split(/\s+/).sort())

test('the saveable app study contains only reviewed facts from eight complete trials',()=>{
  fields(study,`title quant identity method build backend cpu gpu threads layers cpuExperts context cache
    depth prompt output repeats checkLevel os driver ramBytes vramBytes cliSha256 encoderSha256 videoSha256 checks runs`)
  assert.equal(createHash('sha256').update(raw).digest('hex'),
    'ec7ea856b153c6f229707e311c4e62a3b227be76a6b8faf1e782fc1a21bd1fa4')
  const {models} = JSON.parse(read('native/data/models.json'))
  const file = models.find(m=>m.id==='q35-9')
  assert.deepEqual([study.title,study.quant,study.identity,study.layers],
    [file.title,file.quant,file.files[0].sha256,file.layers+1])
  assert.deepEqual([study.checkLevel,study.output,study.repeats],['quick',128,1])
  assert.deepEqual(study.checks,['Chat follow-up','Follow instructions','Extract JSON'])
  assert.equal(runs.length,8)
  assert.equal(new Set(runs.map(r=>r.inputSha256)).size,8)
  for (const [i,r] of runs.entries()) {
    fields(r,`atUtc conditions inputSha256 outcomes loadMs firstMs prefill decode elapsedMs
      checkMs ramAvailable vramFree`)
    assert.deepEqual(r.conditions,'ABBABAAB'[i]==='A'?[]:['rendering'])
    assert.deepEqual(r.outcomes,[true,false,true])
    assert.match(r.inputSha256,/^[a-f0-9]{64}$/)
    assert.equal(new Date(r.atUtc).toISOString().slice(0,10),'2026-12-15')
    if (i) assert.ok(r.atUtc>runs[i-1].atUtc)
    assert.ok(r.ramAvailable>0 && r.ramAvailable<=study.ramBytes)
    assert.ok(r.vramFree>0 && r.vramFree<=study.vramBytes)
    assert.ok(r.elapsedMs>r.loadMs+r.firstMs+r.checkMs)
  }
})

test('recompute every comparison from the individual samples, including the first pair',()=>{
  const groups = [0,1].map(n=>runs.filter(r=>r.conditions.length===n))
  const sort = (rows,key) => rows.map(r=>r[key]).sort((a,b)=>a-b)
  const median = ([,a,b]) => (a+b)/2
  const checkRow = cells => assert.ok(notes.includes('| '+cells.join(' | ')+' |'),cells.join(' / '))
  const guide = read('docs/guide/activity.mjs')
  for (const [key,scale,digits] of [
    ['decode',1,2],['prefill',1,2],['firstMs',1,1],['loadMs',1000,3],['elapsedMs',1000,3],
  ]) {
    const values = groups.map(rows=>(median(sort(rows,key))/scale).toFixed(digits))
    checkRow(values)
    if (key==='decode') assert.ok(guide.includes(values.join(' and ')+' tokens/s'))
  }
  checkRow(groups.map(rows=> {
    const v = sort(rows,'decode')
    return v[0].toFixed(2)+'–'+v.at(-1).toFixed(2)
  }))
  const pair = runs.slice(0,2)
  for (const doc of [notes,guide]) assert.ok(doc.includes(pair.map(r=>r.decode.toFixed(2)).join(' and ')+' tokens/s'))
  for (const row of [...pair,...groups.map(g=>({decode:median(sort(g,'decode'))}))]) {
    assert.equal((500/row.decode).toFixed(1),'9.1')
  }
})

test('the WSL storage comparison uses the same file, setup and outcomes on both volumes',()=>{
  const contents = read('docs/research/storage.json')
  const volume = JSON.parse(contents)
  assert.equal(createHash('sha256').update(contents).digest('hex'),
    '5bab093dacf61c5683a395eb039c5e38761c53490c95ab5e4ec3f06155f282ee')
  assert.deepEqual(volume.mountTypes,{A:'9p',B:'ext4'})
  for (const key of ['identity','driver','gpu','cpu','quant','backend','build','layers',
    'threads','cpuExperts','context','output','prompt','checkLevel','method','cache']) {
    assert.equal(volume[key],study[key])
  }
  assert.equal(volume.stage.sha256,volume.identity)
  assert.equal(volume.runs.map(r=>r.volume).join(''),'ABBABAAB')
  for (const row of volume.runs) {
    assert.deepEqual(row.outcomes,[true,false,true])
    assert.ok(row.loadMs>0 && row.elapsedMs>row.loadMs+row.checkMs)
  }
  const data = read('docs/research/storage.md')
  const guide = read('docs/guide/activity.mjs')
  for (const key of ['loadMs','elapsedMs','decode','firstMs']) {
    const formatted = ['A','B'].map(id=>{
      const [,lo,hi] = volume.runs.filter(r=>r.volume===id).map(r=>r[key]).sort((a,b)=>a-b)
      const mid = (lo+hi)/2
      if (key==='firstMs') return mid+' ms'
      const word = key==='decode' ? mid.toFixed(2)+' tokens/s' : (Math.round(mid)/1000).toFixed(3)+' s'
      assert.ok(guide.includes(word.split(' ')[0]))
      return word
    })
    assert.ok(data.includes('| '+formatted.join(' | ')+' |'))
  }
  assert.ok(guide.includes((volume.stage.bytes / 2**30).toFixed(2)+' GiB'))
  assert.ok(guide.includes((volume.stage.copySeconds+volume.stage.verifySeconds).toFixed(2)+' seconds'))
})
