import { blocked, duration, esc, fileSize, gib, graphicsBlocked, memorySize, number, placementNote, rate, time, transfer } from './format.js'
import { checkList, grades, summary, totals } from './results.js'
import { changes, estimate, importedSettings, isChat, memoryObservation, question, sampleWarning, testName, tests } from './prediction.js'
import { fileIdentifiers, importedTest, measuredDevices, rows, sheet } from './panels.js'
import { answerComparison, answerFor, appStatus, day, importedSpeed, memoryBudget, olderWeek, pairs, publisherTime, purpose, recheckSpeed, reviewLevel, separateWriting, skipped, status, tooSlow, trialFor, type Entry, type Index, type Link, type Tool } from './explore-data.js'
import type { Run, Variant } from './types.js'
import { icon } from './icons.js'
import { dailyControl } from './daily.js'

export function sources(links: Link[]) {
  return `<div class="source-links">${links.map(l =>
    `<button class="link" data-index="source" data-url="${esc(l.url)}" title="${esc(l.url)}">
      ${esc(l.title)} ${icon('external')}<span class="sr"> Opens in your browser</span>
    </button>`).join('')}</div>
    <p class="source-error" role="status"></p>`
}

function repairs(data: Index, row: Entry) {
  const c = data.coding
  const results = pairs(data,row)
  if (!c || !results.length) return ''
  const {at,context} = c.report.study
  return `<h3>Code repairs</h3><p>Measured here on ${time(at,true)} with a ${number(context)}-token limit. Each attempt had to pass hidden tests.</p>
    ${rows(results.map(p => [p.client.title+' '+p.client.version,`${p.solved} of ${p.attempts} attempts passed`]))}
    <button class="link" data-index="comparison">Compare the tools ${icon('next')}</button>`
}

const conditions = {
  match: 'Same settings and app categories.',
  unreported: 'Same settings and app categories. Graphics driver versions weren’t available.',
  noScan: 'Gauge couldn’t check which apps are open now.',
  legacy: 'This test didn’t track open apps during the run.',
  missing: 'No recording to verify which apps were open.',
  unknown: 'App readings were incomplete during the test.',
  changed: 'App categories changed during the test.',
  conflict: 'Gauge detected a game or another AI engine during the test.',
  device: 'Gauge couldn’t verify the same graphics device and driver throughout this test.',
  different: 'Different kinds of apps are open now.',
  host: 'The system or processor settings don’t match this test.',
  driverUnknown: 'Gauge couldn’t verify the graphics driver for this test.',
  driverChanged: 'The graphics driver has changed since this test.',
}

function testConditions(data: Index, row: Entry, r: Run, recheck = false) {
  const different = changes(row.setup,r,data.machine)
  const status = appStatus(data,r)
  if (!row.setup.runtimeId) return 'The current engine couldn’t be verified.'
  if (importedSpeed(r)) return importedSettings(different)
  if (different.length) return `Other settings · ${different.join(', ')}.`
  if (recheck) {
    const warning = sampleWarning(r)
    if (warning) return warning
    if (status==='match' || status==='unreported') return 'Gauge has no matching speed for this setup.'
  }
  return conditions[status]
}

function observed(data: Index, row: Entry, answer: Run | null, explained: Run | null, title: string) {
  const {setup} = row
  const r = answer ?? setup.last
  const heading = `<h3>${title} on this computer</h3>`
  if (!r) return heading+'<p>No local writing sample for this file.</p>'
  if (importedSpeed(r)) return `${importedTest(r)}
    ${rows([['Writing',`${rate(r.decode)} tokens/s`],['Reply starts after',duration(r.firstMs)],...measuredDevices(r)])}
    <p>${esc(testConditions(data,row,r))}</p>`
  const memory = !changes(setup,r).length && memoryObservation(r)
  const notes = explained?.id===r.id ? '' : testConditions(data,row,r)
  return `${heading}<p>Measured here on ${time(r.at)}. ${esc(notes)}</p>
    ${rows([['Writing',`${rate(r.decode)} tokens/s`],['Reply starts after',duration(r.firstMs)],
      ...(answer?.elapsedMs ? [['Whole test',duration(answer.elapsedMs)] as [string,string]] : [])])}
    ${memory ? `<p>${esc(memory)}</p>` : ''}
    ${answer?.verdict ? `<p><b>${grades[answer.verdict.grade]}</b> · ${totals(answer)}</p>
      ${checkList(answer)}` : '<p>No answer verdict for these settings.</p>'}`
}

function chatQuestions(data: Index, row: Entry, check?: string, explained?: Run | null) {
  // Failed checks have no row in For you or Top. Keep changed results
  // visible from All files, above the retest action, too.
  const names = check ? [check] : Object.keys(row.taskRunIds ?? {})
  return names.map(name => {
    const a = answerFor(row,name)
    const result = a?.checks.find(c => c.name === name)
    if (!a?.checkLevel || !result) return check ? `<p>No matching result for “${esc(question(name))}”.</p>` : ''
    const prior = row.answer?.checks.find(c => c.name === name)
    if (!check && result.passed && prior?.passed !== false) return ''
    const chat = row.answer
    let note = ''
    if (check && result.passed && chat?.verdict?.grade === 'cooked') {
      const which = a.at > chat.at && chat.checkLevel ? `earlier ${tests[chat.checkLevel].title}` : 'full chat'
      const missed = chat.verdict.reason==='failed' && chat.checks.some(c=>!c.passed)
      note = chat.verdict.reason==='verySlow' ? ` Writing was under <span class="file-measure">3 tokens/s</span> in the ${which} test.` :
        ` The ${which} test ${missed?'missed a check':'didn’t pass'}.`
    }
    const source = a.id === row.answer?.id && !check ? '' :
      `<br>${tests[a.checkLevel].title} · ${time(a.at)} · <span class="file-measure">${rate(a.decode)} tokens/s</span><br>${esc(result.detail)} ${explained?.id===a.id ? '' : conditions[appStatus(data,a)]}`
    return `<p><b>${esc(question(name))} ${result.passed?'passed':'failed'}.</b>${note}${source}</p>`
  }).join('')
}

function alternatives(data: Index, row: Entry) {
  const bytes = (r: Entry) => r.setup.model.files.reduce((acc, f) => acc + f.bytes, 0)
  const other = data.rows.filter(r => r.setup.model.source === row.setup.model.source)
    .sort((a,b) => bytes(a)-bytes(b))
  if (other.length < 2) return ''
  const {level} = data.choices
  const check = purpose(level).check
  const comparison = answerComparison(row,other,level)
  return `<h3>Other versions of this model</h3>
    <p>${comparison ? esc(comparison) : 'Fewer bits can save memory.'} Quality loss against the original is unknown.</p>
    <div class="options">${other.map(r => {
      const m = r.setup.model
      const a = trialFor(r,level)
      const separate = separateWriting(r,a)
      const writing = separate ? ` · ${rate(separate.decode)} tokens/s · ${time(separate.at,true)}` :
        a ? ` · ${rate(a.decode)} tokens/s` : ''
      const task = check && a?.checkLevel && isChat(a.checkLevel) && a.checks.find(c => c.name === check)
      const result = task ? `${question(task.name)} ${task.passed?'passed':'failed'}` : a && totals(a)
      const summary = a?.checkLevel && a.verdict ? `${task?'One chat question · ':''}${tests[a.checkLevel].title} · ${result} · ${time(a.at,true)}`
        : check ? `No matching ${tests[level].title} result` : 'No matching answer checks'
      return `<button data-index="model" data-id="${esc(m.id)}" aria-pressed="${r===row}">
        <span>${esc(m.quant)} · ${fileSize(bytes(r))}${writing}<small>${esc(summary)}</small></span>
        ${icon(r===row?'check':'next')}</button>`
    }).join('')}</div>`
}

function outcome(label: string, r: Run, later?: Run | null) {
  const grade = grades[r.verdict?.grade ?? 'ungraded']
  const reading = `<span class="file-measure">${grade} · ${label}</span><span class="separator"> · </span><time class="file-measure">${time(r.at,true)}</time>`
  return later && later.at > r.at ? `<p class="file-outcome">Earlier · ${reading}</p>` : `<h3 class="file-outcome">${reading}</h3>`
}

function speedNote(data: Index, row: Entry, trial: Run | null) {
  const sample = separateWriting(row,trial ?? row.answer) ??
    (row.setup.timing === 'tooSlow' && trial?.verdict?.reason !== 'verySlow' ? row.setup.last : null)
  if (!sample) return ''
  const source = sample.checkLevel ? testName(sample.checkLevel) : 'Writing sample'
  const minimum = '<span class="file-measure">3 tokens/s</span> minimum.'
  const limit = row.setup.timing === 'tooSlow' ? 'Below the ' + minimum :
    trial?.verdict?.reason === 'verySlow' ? 'This clears the ' + minimum : ''
  const driver = appStatus(data,sample) === 'unreported' ? 'Graphics driver versions weren’t available.' : ''
  return `<h3>Latest matching speed · <span class="file-measure">${rate(sample.decode)} tokens/s</span></h3>
    <p>${source} · <time class="file-measure">${time(sample.at)}</time>. ${limit} ${driver}</p>`
}

const poolLabels = {GPU:'GPU memory',RAM:'RAM',shared:'Shared memory'}

type Budget = ReturnType<typeof memoryBudget>

function fitFinding({machine}: Index, {setup:s}: Entry, {pools,host}: Budget) {
  const reserve = 'Available memory excludes the reserve for other apps.'
  if (pools.some(p=>p.short)) return 'It won’t fit. '+reserve
  if (pools.some(p=>p.room===null)) return 'Gauge couldn’t confirm a fit. '+reserve
  if (s.blocked || machine.busy) return 'Can’t test this file right now. '+reserve
  if (!s.loadingRam || host.room===null) return (s.graphicsIssue?'It should fit on your processor. ':'It should fit. ')+reserve

  // Windows can release cached file pages. A high loading estimate
  // warrants a warning even when the model fits while running.
  const loading = `Loading may temporarily use ${memorySize(s.loadingRam)} of RAM`
  if (s.loadingRam<=host.room) return `It should fit. ${loading}, within the space left after the reserve for other apps.`
  if (machine.ramAvailable!=null && s.loadingRam<=machine.ramAvailable)
    return `It should fit while running. After reserving space for other apps, ${memorySize(host.room)} is available. ${loading} and dip into that reserve. Windows can release cached file pages.`
  return `It should fit while running. ${loading}, above the ${memorySize(host.room)} available after the reserve. The model may still load if Windows frees cached file pages.`
}

function fit(data: Index, row: Entry, budget: Budget) {
  const {machine} = data
  const {setup:s} = row
  const {pools,mark} = budget
  const rounded = (s.blocked==='memory' || s.blocked==='gpu') && !!mark.short && mark.room!==null &&
    memorySize(mark.need)===memorySize(mark.room)
  const answer = rounded ? `The ${poolLabels[mark.pool].replace('Shared','shared')} figures match only after rounding.` : fitFinding(data,row,budget)
  return `<h3>Will it fit?</h3>
    <p>${esc(answer)}</p>
    <table class="file-memory" aria-label="Estimated memory use">
      <thead><tr><th scope="col">Memory</th><th scope="col">Estimated need</th><th scope="col">Available</th></tr></thead>
      <tbody>${pools.map(({pool,need,room,short})=>{
        const available = room===null ? 'Unknown' : memorySize(room)
        const tight = room!==null && room-need<gib/10
        const difference = rounded && pool===mark.pool ? '' : short ? memorySize(short)+' short' :
          tight ? room===need ? 'Exact fit' : memorySize(room-need)+' left' : ''
        return `<tr><th scope="row">${poolLabels[pool]}</th><td>${esc(memorySize(need))}</td>
          <td>${esc(available)}${difference?`<span>${esc(difference)}</span>`:''}</td></tr>`
      }).join('')}</tbody>
    </table>
    <p>Auto · <span class="file-measure">${number(s.context)} tokens</span> · <span class="file-measure">llama.cpp · ${esc(s.backend.toUpperCase())}</span><br>
      Memory checked <time class="file-measure">${time(machine.at)}</time></p>`
}

export function fileSheet(data: Index, row: Entry, origin?: 'files'|'index') {
  const s = row.setup
  const m = s.model
  const family = data.families.families.find(f => f.source === m.source)!
  const {machine} = data
  const budget = memoryBudget(machine,s)
  const {pool,short,tooSmall} = budget.mark
  // A small shortfall can round the required and free amounts to the same number.
  const problem = (s.blocked==='memory' || s.blocked==='gpu') && short && short<gib/10
    ? `${poolLabels[pool]} is short by less than 0.1\u00a0GiB after the reserve. ${tooSmall?'Try a smaller model.':'Close other apps and check again.'}`
    : blocked({machine,setup:s})
  const level = reviewLevel(data,row)
  const trial = trialFor(row,level)
  const stale = recheckSpeed(row,trial) ? trial : null
  const recheck = stale ? `<p>${esc(testConditions(data,row,stale,true))} Recheck writing speed.</p>` : ''
  const cost = estimate(s,level,machine,trial)
  const familyLinks = [...family.links, {title:'GGUF files at this revision', url:`https://huggingface.co/${m.repo}/tree/${m.revision}`}]
  const chat = answerFor(row)
  const writing = speedNote(data,row,trial)
  const {check} = purpose(level)
  const failed = chat?.verdict?.grade === 'cooked' && (!check || !writing || chat.verdict.reason === 'failed') ? chat : null
  const focused = !isChat(level) && row.focused?.checkLevel === level ? row.focused : undefined
  const test = tests[level]
  const depth = chat?.checkLevel ? tests[chat.checkLevel].title : ''
  const single = check && answerFor(row,check) ? `<h3>One chat question</h3>${chatQuestions(data,row,check,stale)}` : ''
  const result = focused?.verdict ?
    `${outcome(test.title,focused,writing ? s.last : null)}
      <p>${esc(focused.verdict.reason === 'failed' ? summary(focused) : totals(focused)+'.')}
        It wrote ${focused.verdict.reason === 'verySlow' ? 'only ' : ''}<span class="file-measure">${rate(focused.decode)} tokens/s.</span></p>` :
    !check ? chatQuestions(data,row) : single ? single :
    skipped(row,level) ? `<p>${depth} chat stopped early. “${esc(question(check))}” was never asked.</p>` :
    `<p>No ${test.title} result for these settings.</p>`
  const lead = failed ? `${outcome(depth+' chat',failed)}
    <p>${esc(failed.verdict?.reason==='verySlow' ? `${summary(failed)} It wrote only ${rate(failed.decode)} tokens/s.` : summary(failed))}</p>`
    : check ? '' : writing && chat ? `<p>${esc(summary(chat))} <time>${time(chat.at)}</time></p>`
    : `<p>${esc(family.purpose)}</p>`
  const caution = tooSlow(row,trial) || (check ? focused : chat)?.verdict?.reason === 'failed'
  const action = check ? 'Review test on Home' : caution ? `Set up the ${test.title} test again` : 'Check fit on Home'
  const processor = graphicsBlocked(s.blocked)
  const memory = fit(data,row,budget)
  const warnFirst = !problem && s.loadingRam!=null && machine.ramAvailable!=null && s.loadingRam>machine.ramAvailable
  const heading = !chat && s.last?.checkLevel && !isChat(s.last.checkLevel) ? tests[s.last.checkLevel].title :
    depth ? depth+' chat' : 'Chat'
  const offer = check ? `${test.title} · ${test.count} questions<br>${esc(transfer(s))}` : `${esc(transfer(s))} · ${test.title}`
  const back = origin ? `<button class="link study-back" data-index="listing">${icon('next')} Back to ${origin}</button>
    <p class="publisher-title">GGUF from ${esc(m.repo)}</p>` : ''
  sheet(m.title, `${back}${writing}${result}${check ? recheck+lead : lead+recheck}
    ${warnFirst ? memory : ''}
    ${problem ? `<p class="obstacle">${esc(s.blocked==='modelCopy' ? 'Gauge can’t use these files. Choose another copy on Home.' : problem)}</p>
    ${!machine.busy && (processor||s.blocked==='modelCopy'||s.blocked==='runtimeCopy') ? `<div class="actions"><button class="primary" data-index="choose" data-id="${esc(m.id)}">${processor ? 'Check processor instead' : 'Review on Home'} ${icon('next')}</button></div>` : ''}` :
    `<div class="actions"><button class="${caution?'secondary':'primary'}" data-index="choose" data-id="${esc(m.id)}">${action} ${icon('next')}</button></div>
      <p>${offer} · <span class="file-measure" data-tip="${esc(cost.basis)}">${cost.short}</span>${s.modelBytes+s.runtimeBytes ? ' after download' : ''}.${check ? '' : ' You’ll see a fresh estimate before testing.'}</p>`}
    ${warnFirst ? '' : memory}
    ${s.layout?.mappedBytes ? `<p>${esc(placementNote(s))}</p>` : ''}
    ${focused ? observed(data,row,focused,stale,test.title)+single : ''}
    ${chat || !focused ? observed(data,row,chat,stale,heading) : ''}
    ${repairs(data,row)}
    ${alternatives(data,row)}
    <button class="link" data-index="sizes" data-id="${esc(m.id)}">Other sizes on Hugging Face ${icon('next')}</button>
    <h3>Using the model</h3>${failed || check || writing?`<p>${esc(family.purpose)}</p>`:''}
    <p>${esc(family.tools)}</p><p>${esc(family.caveat)}</p>
    <p>Gauge tests text with llama.cpp. Its tool check requests a lookup without executing it.</p>
    <h3>Who made this?</h3>
    ${rows([['Original',m.source],...(family.released ? [['Released',day(family.released)] as [string,string]] : []),
      ['GGUF files',m.repo],['GGUF repository updated',publisherTime(m.updated)],
      row.publisherCheckedAt ? ['Publisher checked',publisherTime(row.publisherCheckedAt)] : ['File index',day(data.catalogDate)],
      ['License',family.license]])}
    <p>${esc(family.terms)}</p>
    <details><summary>File names and SHA-256</summary>${fileIdentifiers(m.files)}</details>
    <h3>Publisher and evidence</h3>
    <p>Reviewed ${day(data.families.asOf)}. Published scores may use other settings or a different file. They never count toward your verdict.</p>
    ${sources(familyLinks)}`,m.quant)
}

const toolKind = {harness:'Coding tool',runtime:'Engine',bundle:'Bundle',benchmark:'Benchmark'}

export function toolSheet(data: Index, tool: Tool, fromIndex=false) {
  const c = data.coding
  const measured = c?.report.study.rows.filter(r=>r.client.id === tool.id)
  const kind = toolKind[tool.kind]
  const label = status(data,tool)
  const facts = c && measured?.length ? `<h3>Code repairs on this computer</h3>
    <p>${time(c.report.study.at,true)} · ${esc(measured[0]!.client.version)} · Hidden checks included</p>
    ${rows(measured.map(p => [p.title+' '+p.quant,`${p.solved} of ${p.attempts} attempts passed`]))}
    <button class="link" data-index="comparison">Compare the tools ${icon('next')}</button>` : ''
  const desc = tool.id === 'llama-cpp' && !label ? 'If a model needs this engine, Home shows the download size before you agree.' :
    !label ? 'Gauge won’t install or start it.' :
    tool.kind === 'runtime' ? 'Gauge checks this engine’s files before each launch.' :
    'A local study used this client. Running it again needs the isolated coding tools.'
  const back = fromIndex ? `<button class="link study-back" data-index="listing">${icon('next')} Back to index</button>` : ''
  sheet(tool.name, `${back}<p class="kicker">${kind}${label ? ` · ${label}` : ''}</p>
    <p>${esc(tool.summary)}</p>
    <h3>${tool.kind === 'benchmark' ? 'What it tests' : 'Local setup'}</h3>
    <p>${esc(tool.local)}</p><p>${esc(tool.caveat)}</p><p>${desc}</p>
    ${facts}
    ${tool.repo ? `<button class="link" data-index="release" data-id="${esc(tool.id)}">GitHub releases ${icon('next')}</button>` : ''}
    <h3>Sources</h3>
    <p>Reviewed ${day(data.directory.asOf)}.</p>${sources(tool.links)}`)
}

export function indexDates(data: Index) {
  const {cache} = data
  return rows([['Model files',day(data.catalogDate)],['Model notes',day(data.families.asOf)],['Tools',day(data.directory.asOf)],
    ['Activity through',data.trends.through ? day(data.trends.through) + (olderWeek(data.trends.through) ? ' · Historical' : '') : 'No readings'],
    ['Rig reports',data.rigs ? day(data.rigs.asOf) + (data.rigs.revision !== cache.revision ? ' · Earlier copy' : '') : 'Unavailable'],
    cache.checkedAt?['Last successful check',publisherTime(cache.checkedAt)]:['Index source','Bundled copy']])
}

export function indexAdditions(items: (Variant|Tool)[]) {
  if (!items.length) return ''
  const counts = new Map<string,number>()
  const choices = items.map(item=>{
    const file = 'files' in item
    const kind = file ? 'file' : item.kind
    counts.set(kind,(counts.get(kind) ?? 0)+1)
    const title = file ? item.title+' · '+item.quant : item.name+' · '+toolKind[item.kind]
    return `<button data-index="addition" data-entry="${file?'file':'tool'}" data-id="${esc(item.id)}"><span>${esc(title)}</span>${icon('next')}</button>`
  })
  const parts = [...counts].map(([kind,n])=>number(n)+' '+kind+(n===1?'':kind==='harness'?'es':'s'))
  const label = 'Last update added '+new Intl.ListFormat('en').format(parts)
  const list = `<div class="options">${choices.join('')}</div>`
  return items.length>3 ? `<details><summary id="added-label">${label}</summary>${list}</details>` :
    `<h3 id="added-label">${label}</h3>${list}`
}

export function indexSheet(data: Index) {
  const {cache} = data
  sheet('About this index',`<p>GitHub lists reviewed models, tools, activity and reports.</p>
    <p id="index-disclosure">Up to <span class="file-measure">4 MiB</span>. No model download. No tests or device details sent.</p>
    <div class="actions index-actions">
      <button data-index="update" class="primary" aria-describedby="index-disclosure">${icon('refresh')} Check GitHub</button>
      <button data-index="cancel" class="link" aria-label="Cancel update" hidden>Cancel</button>
    </div>
    <p role="status" tabindex="-1" class="refresh-note"></p>
    ${dailyControl('index')}
    <div data-index-additions></div>
    <button class="link recent-listings" data-index="recent">New listings on Hugging Face ${icon('next')}</button>
    <div data-index-dates>${indexDates(data)}</div>
    <details data-index-revision ${cache.revision?'':'hidden'}><summary>Reviewed revision</summary><p class="hash">${esc(cache.revision ?? '')}</p></details>
    <p>A file or tool can appear before its review. Check GitHub releases in a tool’s details.</p>
    <h3>What counts</h3>
    <p>Each file choice counts once, even if it takes several downloads. The line under a memory estimate shows the share of free memory it would use after leaving room for other apps.</p>
    <p>A speed test or a coding comparison counts once per file, even with several tools. “Passed” needs a result for the selected task.</p>
    <h3>Test coverage</h3>
    <p>Chat, structured extraction, tool requests, math and retrieval use short checks. Code repairs use a separate study with hidden tests.</p>
    <p>Planned tests include autocomplete, document Q&amp;A, summaries, translation, writing, image understanding and reading text in images.</p>`)
}
