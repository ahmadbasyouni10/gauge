import { blocked, duration, esc, fileSize, graphicsBlocked, memorySize, number, placementNote, rate, time, transfer } from './format.js'
import { checkList, grades, summary, totals } from './results.js'
import { changes, estimate, isChat, memoryObservation, question, testName, tests } from './prediction.js'
import { rows, sheet } from './panels.js'
import { answerComparison, answerFor, appStatus, day, olderWeek, pairs, purpose, reviewLevel, separateWriting, skipped, status, tooSlow, trialFor, type Entry, type Index, type Link, type Tool } from './explore-data.js'
import type { Run } from './types.js'
import { icon } from './icons.js'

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

function observed(data: Index, row: Entry, answer: Run | null) {
  const {setup} = row
  const r = answer ?? setup.last
  if (!r) return '<p>No local writing sample for this file.</p>'
  const different = changes(setup,r)
  const memory = !different.length && memoryObservation(r)
  const notes = !setup.runtimeId ? 'The current engine couldn’t be verified.'
    : different.length ? `Other settings · ${different.join(', ')}.` : conditions[appStatus(data,r)]
  return `<p>Measured here on ${time(r.at)}. ${esc(notes)}</p>
    ${rows([['Writing',`${rate(r.decode)} tokens/s`],['First token',duration(r.firstMs)],
      ...(answer?.elapsedMs ? [['Whole test',duration(answer.elapsedMs)] as [string,string]] : [])])}
    ${memory ? `<p>${esc(memory)}</p>` : ''}
    ${answer?.verdict ? `<p><b>${grades[answer.verdict.grade]}</b> · ${totals(answer)}</p>
      ${checkList(answer)}` : '<p>No answer verdict for these settings.</p>'}`
}

function chatQuestions(data: Index, row: Entry, check?: string) {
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
    const note = check && result.passed && chat?.verdict?.grade === 'cooked' ?
      a.at > chat.at && chat.checkLevel ? ` The earlier ${tests[chat.checkLevel].title} test fell short.` :
        ' The full chat test fell short.' : ''
    const source = a.id === row.answer?.id && !check ? '' :
      `<br>${tests[a.checkLevel].title} · ${time(a.at)} · <span class="file-measure">${rate(a.decode)} tokens/s</span><br>${esc(result.detail)} ${conditions[appStatus(data,a)]}`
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

export function fileSheet(data: Index, row: Entry, fromPublisher=false) {
  const s = row.setup
  const m = s.model
  const family = data.families.families.find(f => f.source === m.source)!
  const {machine} = data
  const problem = blocked({machine,setup:s})
  const needed: [string,string][] = []
  if (s.gpuNeeded) needed.push(['Graphics memory',memorySize(s.gpuNeeded)])
  needed.push([machine.unified ? 'Shared memory' : 'System memory',memorySize(s.ramNeeded)])
  needed.push(['Engine','llama.cpp · '+s.backend.toUpperCase()])
  const level = reviewLevel(data,row)
  const trial = trialFor(row,level)
  const cost = estimate(s,level,machine,trial)
  const familyLinks = [...family.links, {title:'GGUF files at this revision', url:`https://huggingface.co/${m.repo}/tree/${m.revision}`}]
  const chat = answerFor(row)
  const writing = speedNote(data,row,trial)
  const {check} = purpose(level)
  const failed = chat?.verdict?.grade === 'cooked' && (!check || !writing || chat.verdict.reason === 'failed') ? chat : null
  const focused = !isChat(level) && row.focused?.checkLevel === level ? row.focused : undefined
  const test = tests[level]
  const depth = chat?.checkLevel ? tests[chat.checkLevel].title : ''
  const single = check && answerFor(row,check) ? `<h3>One chat question</h3>${chatQuestions(data,row,check)}` : ''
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
  const action = check ? 'Review test on Home' : caution ? `Review a ${test.title} retest` : 'Choose on Home'
  const processor = graphicsBlocked(s.blocked)
  const heading = !chat && s.last?.checkLevel && !isChat(s.last.checkLevel) ? tests[s.last.checkLevel].title :
    depth ? depth+' chat' : 'Chat'
  const offer = check ? `${test.title} · ${test.count} questions<br>${esc(transfer(s))}` : `${esc(transfer(s))} · ${test.title}`
  const back = fromPublisher ? `<button class="link study-back" data-index="listing">${icon('next')} Back to files</button>` : ''
  sheet(m.title, `${back}${writing}${result}${lead}
    ${problem ? `<p class="obstacle">${esc(s.blocked==='modelCopy' ? 'Gauge can’t use these files. Choose another copy on Home.' : problem)}</p>
    ${!machine.busy && (processor||s.blocked==='modelCopy'||s.blocked==='runtimeCopy') ? `<div class="actions"><button class="primary" data-index="choose" data-id="${esc(m.id)}">${processor ? 'Check processor instead' : 'Review on Home'} ${icon('next')}</button></div>` : ''}` :
    `<div class="actions"><button class="${caution?'secondary':'primary'}" data-index="choose" data-id="${esc(m.id)}">${action} ${icon('next')}</button></div>
      <p>${offer} · <span class="file-measure">${cost.short}</span>${s.modelBytes+s.runtimeBytes ? ' after download' : ''}.${check ? '' : ' You’ll see a fresh estimate before testing.'}</p>`}
    <h3>Will it fit?</h3>
    <p>Estimates before the reserve for other apps. Auto · <span class="file-measure">${number(s.context)} tokens</span> · <span class="file-measure">${time(machine.at)}</span>.</p>
    ${rows(needed)}
    ${s.layout?.mappedBytes ? `<p>${esc(placementNote(s))}</p>` : ''}
    ${s.loadingRam ? `<p>Windows may use about ${memorySize(s.loadingRam)} of system memory while loading, including the file.</p>` : ''}
    ${focused ? `<h3>${test.title} on this computer</h3>${observed(data,row,focused)}${single}` : ''}
    ${chat || !focused ? `<h3>${heading} on this computer</h3>${observed(data,row,chat)}` : ''}
    ${repairs(data,row)}
    ${alternatives(data,row)}
    <button class="link" data-index="sizes" data-id="${esc(m.id)}">Other sizes on Hugging Face ${icon('next')}</button>
    <h3>Using the model</h3>${failed || check || writing?`<p>${esc(family.purpose)}</p>`:''}
    <p>${esc(family.tools)}</p><p>${esc(family.caveat)}</p>
    <p>Gauge tests text with llama.cpp. Its tool check requests a lookup without executing it.</p>
    <h3>Who made this?</h3>
    ${rows([['Original',m.source],['GGUF files',m.repo],
      row.publisherCheckedAt ? ['Publisher checked',time(row.publisherCheckedAt)] : ['File index',day(data.catalogDate)],
      ['License',family.license], ...(family.released ? [['Released',day(family.released)] as [string,string]] : [])])}
    <p>${esc(family.terms)}</p>
    <details><summary>File names and SHA-256</summary>
      ${m.files.map(f=>`<p class="hash">${esc(f.name)}<br>${number(f.bytes)} bytes<br>${esc(f.sha256)}</p>`).join('')}</details>
    <h3>Publisher and evidence</h3>
    <p>Reviewed ${day(data.families.asOf)}. Published scores may use other settings or a different file. They never count toward your verdict.</p>
    ${sources(familyLinks)}`,m.quant)
}

export function toolSheet(data: Index, tool: Tool) {
  const c = data.coding
  const measured = c?.report.study.rows.filter(r=>r.client.id === tool.id)
  const kind = {harness:'Harness',runtime:'Runtime',bundle:'Bundle',benchmark:'Benchmark'}[tool.kind]
  const label = status(data,tool)
  const facts = c && measured?.length ? `<h3>Code repairs on this computer</h3>
    <p>${time(c.report.study.at,true)} · ${esc(measured[0]!.client.version)} · Hidden checks included</p>
    ${rows(measured.map(p => [p.title+' '+p.quant,`${p.solved} of ${p.attempts} attempts passed`]))}
    <button class="link" data-index="comparison">Compare the tools ${icon('next')}</button>` : ''
  const desc = tool.id === 'llama-cpp' && label === 'Listed' ? 'If a model needs this engine, Home shows the download size before you agree.' :
    label === 'Listed' ? 'Gauge won’t install or start it.' :
    tool.kind === 'runtime' ? 'Gauge checks this engine’s files before each launch.' :
    'A local study used this client. Running it again needs the isolated coding tools.'
  sheet(tool.name, `<p class="kicker">${kind} · ${label}</p>
    <p>${esc(tool.summary)}</p>
    <h3>${tool.kind === 'benchmark' ? 'What it tests' : 'Local setup'}</h3>
    <p>${esc(tool.local)}</p><p>${esc(tool.caveat)}</p><p>${desc}</p>
    ${facts}
    ${tool.repo ? `<button class="link" data-index="release" data-id="${esc(tool.id)}">Latest release on GitHub ${icon('next')}</button>` : ''}
    <h3>Sources</h3>
    <p>Reviewed ${day(data.directory.asOf)}.</p>${sources(tool.links)}`)
}

export function indexSheet(data: Index, note = '') {
  const {cache} = data
  sheet('About this index',`<p>The reviewed list works offline. For new releases, use Find on Hugging Face under Models or check GitHub in a tool’s details.</p>
    <div class="actions"><button data-index="update" class="primary">${icon('refresh')} Check for updates</button></div>
    <p>Fetch up to 4 MiB of catalog data from GitHub. No model downloads. Gauge sends no test results or machine details.</p>
    <p role="status" class="refresh-note">${esc(note)}</p>
    ${rows([['Model files',day(data.catalogDate)],['Model notes',day(data.families.asOf)],['Tools',day(data.directory.asOf)],
      ['Activity through',data.trends.through ? day(data.trends.through) + (olderWeek(data.trends.through) ? ' · Historical' : '') : 'No readings'],
      ['Rig reports',data.rigs ? day(data.rigs.asOf) + (data.rigs.revision !== cache.revision ? ' · Earlier copy' : '') : 'Unavailable'],
      ['Last update check',cache.checkedAt?time(cache.checkedAt):'Bundled copy']])}
    ${cache.revision?`<details><summary>Reviewed revision</summary><p class="hash">${esc(cache.revision)}</p></details>`:''}
    <h3>What counts</h3>
    <p>Each file choice counts once, even if it takes several downloads. The line under a memory estimate shows the share of free memory it would use after leaving room for other apps.</p>
    <p>A speed test counts as measured. For you also requires evidence on the selected task. A coding study compares a separate set of settings.</p>
    <h3>Test coverage</h3>
    <p>Chat, structured extraction, tool requests, math and retrieval use short checks. Code repairs use a separate study with hidden tests.</p>
    <p>Planned tests include autocomplete, document Q&amp;A, summaries, translation, writing, image understanding and reading text in images.</p>`)
}
