import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Script } from 'node:vm'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { manual } from './manual.mjs'
import { graph, recording, chatStudies, pairedStudies, jobStudy, questionNames } from './examples.mjs'

const here = import.meta.dirname
const root = resolve(here, '../..')
const source = process.env.GAUGE_GUIDE_SOURCE || root
const output = join(root, 'Inside-Will-It-Cook.html')
const normalized = path => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
const read = path => normalized(join(source, path))
const asset = path => normalized(join(here, path))
const digest = text => createHash('sha256').update(text).digest('base64')

// Ambiguous excerpts fail the build. A line moved by rustfmt is still the same
// example, but a second occurrence requires an editor to choose the right one.
function excerpt(file, anchor, extent, offset = 0) {
  const lines = read(file).split('\n')
  const matches = line => typeof anchor === 'string' ? line.includes(anchor) : anchor.test(line)
  const hits = lines.flatMap((line, i) => matches(line) ? [i] : [])
  assert.equal(hits.length, 1, `${file} needs one occurrence of “${anchor}”, found ${hits.length}`)
  const start = hits[0] + offset
  assert(start >= 0, `Anchor is too near the start of ${file}`)
  const length = typeof extent === 'number'
    ? extent
    : lines.slice(start, start+20).findIndex(line => line.includes(extent)) + 1
  assert(length > 0, `Missing end marker “${extent}” near ${file}:${start + 1}`)
  const snippet = lines.slice(start, start + length)
  assert.equal(snippet.length, length, `Incomplete excerpt in ${file}`)
  return { file, line: start + 1, code: snippet.join('\n') }
}

const catalogFile = 'native/data/models.json'
const catalog = JSON.parse(read(catalogFile))
assert(Number.isFinite(Date.parse(catalog.asOf)))
function model(id) {
  const entry = catalog.models.find(m => m.id === id)
  assert(entry, `Missing worked example ${id}`)
  const { title, quant, layers, kvBytes, experts, repo, files } = entry
  return { title, quant, layers, kvBytes, experts, repo,
    bytes: files.reduce((n, f) => n + f.bytes, 0), sha256: files.map(f => f.sha256).join('.') }
}
const variants = ['q35-9', 'q35-9-q5_k_m', 'q35-9-q8_0'].map(model)

// These studies are independent of the desktop writing test.
function timing() {
  const file = ['tests/fixtures/Baseline.json', 'Baseline.json'].find(f => existsSync(join(source, f)))
  assert(file, 'Missing public llama-bench example')
  const { rows, meta } = JSON.parse(read(file))
  assert.equal(meta.sha256.toLowerCase(), variants[0].sha256)
  const reference = rows[0]
  const pairs = rows.filter(r => r.n_prompt > 0).map(prompt => {
    const decode = rows.find(r => r.n_depth === prompt.n_depth && r.n_gen > 0)
    assert(decode && decode.n_prompt === 0 && prompt.n_gen === 0, 'Need two isolated phases at this context depth')
    for (const row of [prompt, decode]) {
      for (const key of ['build_number','gpu_info','model_filename','type_k','type_v']) {
        assert.equal(row[key], reference[key], `Unexpected timing variant ${key}`)
      }
      assert(row.avg_ts > 0 && row.stddev_ts >= 0 && row.samples_ts.length > 0)
      assert.equal(row.type_k,row.type_v)
      assert.equal(row.test_time.slice(0,10),reference.test_time.slice(0,10))
    }
    const stats = r => ({ mean: r.avg_ts, spread: r.stddev_ts, samples: r.samples_ts,
      tokens: r.n_prompt + r.n_gen, at: r.test_time })
    return { depth: prompt.n_depth, read: stats(prompt), write: stats(decode) }
  })
  return { file, build: reference.build_number, device: reference.gpu_info, cache: reference.type_k, pairs }
}

function study() {
  const file = 'web/coding-sample.mjs'
  const sample = JSON.parse(read(file).replace(/^export default /, ''))
  const { clients, models, rounds, attempts, policy, tasks } = sample
  const outcomes = attempts.map(a => {
    assert(clients.some(c => c.id === a.client) && models.some(m => m.id === a.model))
    assert(a.round >= 1 && a.round <= rounds && ['budget', 'complete'].includes(a.status))
    const task = tasks.find(t => t.id === a.taskId)
    assert(task && task.fingerprint === a.fingerprint, 'Study task changed')
    for (const suite of ['public', 'hidden']) {
      assert.equal(a[suite].length, task.tests[suite].length)
      assert(a[suite].length && a[suite].every(v => typeof v === 'boolean' || v === null))
    }
    const cases = [...a.public, ...a.hidden]
    let example
    if (a.taskId === 'intervals' && a.round === 1) {
      const lines = a.edits['ranges.mjs'].split('\n').map(s => s.trim())
      const sort = lines.find(s => s.includes('.sort('))
      const push = lines.find(s => s.startsWith('merged.push('))
      assert(sort && push, 'Review the updated timeline patch before quoting it')
      const copiedArray = sort.includes('[...ranges]')
      const copiedPair = !push.includes('push(range)')
      assert.equal(cases.every(Boolean), copiedArray && copiedPair, 'Review the updated explanation of the timeline patch')
      example = { sort, push }
    }
    return { model: a.model, client: a.client, task: task.title, round: a.round,
      passed: a.status === 'complete' && cases.every(Boolean), at: a.started, status: a.status,
      public: a.public, example,
      misses: task.tests.hidden.filter((_, i) => a.hidden[i] === false) }
  })
  assert.equal(outcomes.length, models.length * clients.length * rounds * tasks.length)
  assert.equal(new Set(outcomes.map(a=>[a.model,a.client,a.round,a.task].join('/'))).size, outcomes.length)
  assert.equal(outcomes.filter(a=>a.example).length,models.length * clients.length)
  return { file, clients, models, policy, rounds, outcomes, engine: sample.engine }
}

const example = recording(read, variants[0])
// Keep the original readings and speed samples. Rust regenerates today's
// estimates for this computer in native/tests/catalog_placements.rs.
const layouts = JSON.parse(read('native/data/layouts.json'))
const layout = layouts.layouts.find(item=>item.identity === variants[0].sha256)
assert(layout && layout.blocks.length === variants[0].layers)
const order = [layout.output, ...layout.blocks.toReversed()]
assert.equal(order.reduce((sum,n)=>sum+n,0)+layout.host+layout.header+layout.mapped, variants[0].bytes)
const points = JSON.parse(read('desktop/spec/slider-placements.json'))
assert.equal(points.length, example.points.length)
let assigned = 0
for (const [n,forecast] of points.entries()) {
  const point = example.points[n]
  if (n) assigned += order[n-1]
  point.placed = assigned
  Object.assign(point,forecast)
  const {hostKv,deviceKv,hostState,deviceState} = forecast.contextMemory
  assert.equal(hostKv + deviceKv,example.context * variants[0].kvBytes)
  assert.equal(point.gpuNeeded,assigned+deviceKv+deviceState+(n?768:0)*2**20)
  assert.equal(point.ramNeeded,variants[0].bytes-assigned+hostKv+hostState+(n?384:512)*2**20)
  assert(point.gpuNeeded + point.reserveGpu <= example.gpuFree && point.ramNeeded + point.reserveRam <= example.ramFree)
}
const buffers = JSON.parse(read('docs/research/cache-loads.json'))
assert.equal(buffers.sha256['q35-9'],variants[0].sha256)
assert.equal(buffers.cache,example.cache)
assert.equal(buffers.unit,'MiB')
example.loads = buffers.loads.filter(row=>row.model==='q35-9')
for (const reading of example.loads) {
  const point = points[reading.layers].contextMemory
  for (const field of ['hostKv','deviceKv','hostState','deviceState']) {
    const scale = field.endsWith('Kv') ? reading.context/example.context : 1
    if (!point[field]) assert(!(field in reading))
    else assert(Math.abs(point[field]*scale/2**20-reading[field])<=.005)
  }
}
example.cacheDate = JSON.parse(read('native/data/cache.json')).asOf
example.layoutDate = layouts.asOf
const questions = questionNames(read('native/src/checks.rs'))
assert.equal(questions.length, 6, 'Review the retest example against the new chat suite')
const chat = chatStudies(read, catalog, questions)
const jobs = jobStudy(read, catalog, questions)
const paired = pairedStudies(read, catalog)
const book = { ...manual(excerpt, example), example, graph: graph(asset, example, variants[0]),
  catalogFile, asOf: catalog.asOf, variants, questions, chat, jobs, paired,
  moe: model('q4-35'), timing: timing(), study: study() }
const code = ['drawing.js', 'figures.js', 'evidence.js', 'lessons.js', 'reader.js'].map(asset).join('\n')
const script = `"use strict"\nconst book = ${JSON.stringify(book, null, 2).replaceAll('<','\\u003c')}\n${code}`
new Script(script, {filename:'Inside-Will-It-Cook.html'})
const font = readFileSync(join(source, 'web/inter.woff2')).toString('base64')
const content = { script, hash: digest(script), style: asset('style.css'), font,
  license: read('web/Inter-LICENSE.txt').replaceAll('<','&lt;') }
const html = asset('page.html').replace(/\{\{(\w+)\}\}/g, (_, key) => {
  assert(Object.hasOwn(content, key), `Unknown template field ${key}`)
  return content[key]
})
if (process.argv.includes('--check')) {
  if (!existsSync(output) || normalized(output) !== html) {
    console.error('Guide is stale. Read changes in the referenced files, update the explanations, then run node docs/guide/build.mjs.')
    process.exitCode = 1
  }
} else {
  writeFileSync(output, html)
}
