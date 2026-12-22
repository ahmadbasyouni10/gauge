import { esc, fileSize, graphicsBlocked, memorySize, number, rate, time } from './format.js'
import { icon } from './icons.js'
import { logo } from './logos.js'
import { grades, totals } from './results.js'
import { noPick, noRepairPassed } from './coding.js'
import { rigView } from './rigs.js'
import { burntPile, studyLink } from './burnt-pile.js'
import type { Run } from './types.js'
import { isChat, question, testName, tests, testTitle } from './prediction.js'
import { age, answerFor, appStatus, day, days, eligible, hasFocused, importedSpeed, list, localQuery, measurement, memoryBudget, olderWeek, pairs, purpose, purposes, recheckSpeed, releaseWindow,
  observedPeriod, olderIndex, sections, separateWriting, skipped, status, toolList, trend, trialFor, views, weekFor,
  type Entry, type Filters, type Index, type Tool } from './explore-data.js'

const about = {
  harness: 'These tools let a model read and change files. Some run on your computer but send prompts to a server.',
  runtime: 'An engine loads the model and writes the reply. Gauge uses llama.cpp for its tests.',
  benchmark: 'See which questions each benchmark asks. Published scores don’t grade your file.',
}
const findModels = (className: string, arrow = true) =>
  `<button class="${className}" data-index="find" aria-haspopup="dialog">Find on Hugging Face${arrow ? icon('next') : ''}</button>`

function sources(data:Index, f:Filters) {
  return f.section==='models' ? data.rows.map(r=>r.setup.model.source) :
    toolList(data,{...f,view:'all'}).map(t=>t.repo)
}

function why(data: Index, f: Filters): string | [string,string] {
  if (f.section === 'rigs') return ''
  const models = f.section === 'models'
  if (f.view === 'hot') {
    const week = weekFor(data.trends,models?'likes':'stars')
    const what = models ? 'Hugging Face likes' : 'GitHub stars'
    if (!week || !sources(data,f).some(id=>id && Object.hasOwn(week.changes,id)))
      return `This list compares ${what} seven days apart.`
    const {through,since} = week
    const latest = data.trends.through
    if (latest && through!==latest) return [
      `Earlier week · Gains in ${what} · ${day(since)} to ${day(through)} UTC.`,
      `No matching counts for the week ending ${day(latest)}.`]
    const past = olderWeek(through)
    const period = `${past?'Historical week · ':''}Gains in ${what} · ${day(since)} to ${day(through)} UTC.`
    return past && models ? [period,'Hugging Face shows what’s trending now.'] : period
  }
  if (f.section !== 'models') return about[f.section]
  const {level} = data.choices
  switch (f.view) {
    case 'personal': {
      const matches = data.rows.filter(r=>eligible(data,r,f.job,false))
      if (!matches.length) return ''
      if (f.job === 'code') return 'Best measured pair for repairs you’ll review. Check every change.'
      if (isChat(level)) return `Files that fit and passed at least your ${tests[level].title} chat checks here.`
      if (matches.every(r=>r.focused?.checkLevel === level)) return 'These files fit and passed all three questions here.'
      if (matches.some(r=>r.focused?.checkLevel === level)) return 'Files that fit and passed all three questions come first. Chat results cover one question each.'
      return 'These files fit and passed one question in chat. Choose a file to test all three on Home.'
    }
    case 'top': {
      const matches = data.rows.filter(r=>eligible(data,r,f.job,true))
      if (!matches.length) return ''
      if (f.job === 'code') return 'Files with a passing attempt. Their best tools rank by repairs solved every round.'
      const unchecked = matches.some(r => {
        const a = trialFor(r,level)
        return a && appStatus(data,a) === 'unreported'
      })
      const scope = isChat(level) ? `at least the ${tests[level].title} chat checks` :
        hasFocused(data,level) ? `all three ${tests[level].title} checks` : `one chat question, “${question(purpose(level).check ?? '')}”`
      const separate = matches.some(r=>separateWriting(r,trialFor(r,level)))
      return `Ranked by writing speed here with matching app categories. Each file passed ${scope}.` +
        (separate ? ' Some speeds and answers come from separate tests.' : '') +
        (unchecked ? ' Graphics driver versions weren’t available.' : '')
    }
    case 'new': {
      const {from,reviewed,today} = releaseWindow(data)
      const period = `Original releases in the last 90 days (${day(from)} to ${day(today)} UTC).`
      if (reviewed >= today+days) return [period,`The review date, ${day(reviewed)}, is in the future. Check your clock.`]
      return reviewed < today ? [period,`Reviewed only through ${day(reviewed)}.`] : period
    }
    case 'all': return data.rows.some(r=>r.setup.installed) ?
      'Files on this computer come first. Compare memory estimates and test results.' :
      'Compare memory estimates and downloads at this conversation length.'
  }
}

function reason(row: Entry, data: Index, filters: Filters, gain: number): [reading:string, note:string, date?:string, scope?:string, readingDate?:string] {
  const {setup} = row
  const m = setup.model
  if (filters.view === 'new') {
    const released = data.families.families.find(f=>f.source===m.source)?.released
    return [released ? day(released) : 'No date','Released']
  }
  if (filters.view === 'hot') return ['+'+number(gain), 'Likes over 7 days']
  const {level} = data.choices
  const task = purpose(level).check
  const answer = trialFor(row,level)
  if (answer?.checkLevel && answer.verdict) {
    const missed = answer.checks.filter(c=>!c.passed).length
    const attempted = answer.checks.length
    const single = task && isChat(answer.checkLevel) && answer.checks.find(c=>c.name === task)
    const writing = separateWriting(row,answer)
    const scope = single ? 'One chat question' : isChat(answer.checkLevel) ? tests[answer.checkLevel].title+' chat' : undefined
    if (missed && !single && answer.verdict.reason==='failed') {
      const sample = writing ?? answer
      const speed = (writing && setup.timing === 'tooSlow' ? 'Too slow · ' : '') + rate(sample.decode) + ' tokens/s'
      return [totals(answer), speed, time(sample.at,true), scope,
        writing ? time(answer.at,true) : undefined]
    }
    if (writing || recheckSpeed(row,answer)) {
      // The grade belongs to the original speed. Show the dated answers
      // separately when another test supplies the rate or a retest is due.
      const checks = single ? (single.passed ? 'Chat check passed' : 'Chat check missed') :
        task ? totals(answer) : tests[answer.checkLevel].title + ' · ' +
          (missed ? totals(answer) : `${attempted} passed`)
      if (!writing) return ['Recheck speed', checks, time(answer.at,true)]
      return [`${rate(writing.decode)} tokens/s`, checks, time(answer.at,true),
        setup.timing === 'tooSlow' ? 'Too slow' : undefined, time(writing.at,true)]
    }
    const detail = single ? (single.passed ? 'Passed this check' : 'Missed this check') :
      answer.verdict.reason === 'verySlow' ? 'Too slow' : task ? totals(answer) :
      missed ? totals(answer) : grades[answer.verdict.grade]
    return [`${rate(answer.decode)} tokens/s`, detail, time(answer.at,true), scope]
  }
  // When a task has no answer, show the same fallback as its details sheet.
  // An imported baseline cannot replace the local chat sample.
  const sample = setup.last && importedSpeed(setup.last) ? answerFor(row) ?? setup.last : setup.last
  if (sample) {
    const source = sample.checkLevel ? testTitle(sample.checkLevel) :
      importedSpeed(sample) ? 'Speed only · Imported' : 'Speed only'
    return [`${rate(sample.decode)} tokens/s`, source, time(sample.at,true)]
  }
  const download = setup.modelBytes + setup.runtimeBytes
  if (download) return [fileSize(download),setup.modelBytes ? 'Download' : 'Engine only']
  if (setup.localCopyBytes) return [fileSize(setup.localCopyBytes),'Temporary copy']
  return ['On disk','']
}

function budgetNote(data: Index) {
  const notes = new Set<string>()
  for (const row of data.rows) {
    if (row.setup.blocked) continue
    const {pool,room} = memoryBudget(data.machine,row.setup).mark
    if (!room) return ''
    notes.add(`${memorySize(room)} ${pool === 'RAM' ? pool : pool+' memory'} to use`)
  }
  return notes.size === 1 ? `<span title="After reserving space for other apps · ${time(data.machine.at)}">${esc([...notes][0])}</span>` : ''
}

function budget(row: Entry, data: Index) {
  const {setup:s} = row
  const {room,need,pool,short} = memoryBudget(data.machine,s).mark
  if (s.blocked) {
    const issue = s.blocked==='disk' ? 'Low disk space' :
      s.blocked==='diskUnknown' ? 'Disk space unknown' :
      s.blocked==='memoryUnknown' ? 'Free memory unknown' :
      s.blocked==='runtimeUnavailable' ? 'Engine unavailable' :
      s.blocked==='modelCopy' ? 'Check model files' :
      s.blocked==='runtimeCopy' || s.blocked==='repairBlocked' ? 'Check engine' :
      graphicsBlocked(s.blocked) ? 'Check processor' :
      ['memory','gpu'].includes(s.blocked) && short ?
        `${memorySize(short)} short · ${pool}` : 'Can’t test now'
    return `<span class="capacity obstacle">${esc(issue)}</span>`
  }
  const split = pool==='GPU' && s.layers <= s.model.layers
  const title = !room ? 'No usable memory reading' :
    `Estimated ${memorySize(need)} of ${memorySize(room)} available for the model in ${pool}` +
    (split ? `, plus ${memorySize(s.ramNeeded)} of RAM` : '')
  return `<span class="capacity" title="${esc(title)}">
    ${esc(memorySize(need))} ${pool}${split?' + RAM':''}
    ${room ? `<svg aria-hidden="true" viewBox="0 0 96 4"><rect width="96" height="4" rx="2"/>
      <rect width="${Math.min(1,need/room)*96}" height="4" rx="2"/></svg>
      <span class="sr">${esc(title)}</span>` : ''}
  </span>`
}

function fileRow(row: Entry, data: Index, filters: Filters, gain: number) {
  const s = row.setup
  const m = s.model
  const [result, note, date, scope, readingDate] = reason(row,data,filters,gain)
  const repairs = filters.job === 'code' && ['personal','top'].includes(filters.view)
  const pair = pairs(data,row)[0]
  const best = repairs && pair
  if (best && data.coding) {
    const {tasks,rounds} = data.coding.report.study
    return `<button class="catalog-row" data-index="repair" data-id="${esc(m.id)}" aria-haspopup="dialog">
      ${logo(m.title)}<span><strong>${esc(m.title)}</strong><small>${esc(m.quant)}</small></span>
      <span>${esc(best.client.title)}<small>${esc(best.client.version)}</small></span>
      <span class="reading">${best.reliable}/${tasks.length} repairs solved ${rounds===2?'twice':'every round'}
        <small>${best.solved}/${best.attempts} attempts passed</small></span>${icon('next')}</button>`
  }
  const installed = s.installed && !!(row.focused ?? row.answer ?? s.last)
  const stamp = (at?: string) => at ? `<span class="separator"> · </span><time class="file-measure">${esc(at)}</time>` : ''
  return `<button class="catalog-row" data-index="model" data-id="${esc(m.id)}" aria-haspopup="dialog">
    ${logo(m.title)}<span><strong>${esc(m.title)}</strong><small>${esc(m.quant)}${installed?' · On disk':''}${pair && filters.view==='all' ? ' · Code tested' : ''}</small></span>
    ${budget(row,data)}
    <span class="reading">${scope ? `<span class="scope">${esc(scope)}</span><span class="separator"> · </span>` : ''}${esc(result)}${stamp(readingDate)}
      <small>${esc(note)}${stamp(date)}</small>
    </span>${icon('next')}</button>`
}

function toolRow(tool: Tool, data: Index, f: Filters, gain: number) {
  const label = f.view === 'hot' ? `+${number(gain)} ${gain===1?'star':'stars'}` : status(data,tool)
  return `<button class="catalog-row tool-row" data-index="tool" data-id="${esc(tool.id)}" aria-haspopup="dialog">
    ${logo(tool.name)}<span><strong>${esc(tool.name)}</strong>${tool.kind==='bundle' ? '<small>Bundle</small>' : ''}</span>
    <span class="tool-purpose">${esc(tool.summary)}</span>
    <span class="reading">${label}</span>${icon('next')}</button>`
}

function empty(data: Index, f: Filters) {
  const button = (label: string, action: string, style = 'secondary') => `<button class="${style}" data-index="${action}">${label}</button>`
  const allLabel = f.section === 'models' ? 'Browse all files' : 'See the full list'
  const showAll = button(allLabel,'all')
  const none = (title: string, message: string, actions = showAll) =>
    `<div class="catalog-empty"><h2>${esc(title)}</h2>${message ? `<p>${esc(message)}</p>` : ''}${actions}</div>`
  const lookFurther = (title: string, message: string) =>
    none(title,message,`<div class="actions">${findModels('primary')}${showAll}</div>`)
  if (f.search.trim()) {
    const clear = button('Clear search','clear')
    if (f.view !== 'all') {
      const files = f.section === 'models'
      const all = {...f,view:'all'} as const
      const study = f.section==='benchmark' && studyLink(f.search)
      const count = files ? list(data,all).length : toolList(data,all).length + (study ? 1 : 0)
      if (count) {
        const kind = files ? 'files' : sections[f.section].toLowerCase()
        const heading = `${number(count)} ${count===1?'match':'matches'} in All ${kind}`
        const note = files ? 'Keep this search and compare memory and download sizes.' : `Keep this search and see ${kind} from every date.`
        return none(heading,note,button('Show matching '+kind,'all'))
      }
    }
    if (f.section !== 'models') return none('No matching '+sections[f.section].toLowerCase(),'Try part of the name or repository.',clear)
    if (localQuery(f.search)) return none('No matching files in Gauge',
      'Try the model name. This search checks the index and leaves your folders alone.',clear)
    return none('No matching files in Gauge','Try a shorter name or a file type like Q4_K_M. Your search stays here until you send it.',
      `<div class="actions">
        <button class="secondary" data-index="find-terms" aria-haspopup="dialog">Review Hugging Face search</button>
        <button class="link" data-index="clear">Clear search</button>
      </div>`)
  }
  if (f.view === 'hot') {
    const {through:latest} = data.trends
    if (latest && age(latest)<0) return none('Check your clock',`The latest reading is dated ${day(latest)} UTC, in the future.`)
    const models = f.section==='models'
    const metric = models ? 'likes' : 'stars'
    const unit = models ? 'like' : 'star'
    const week = weekFor(data.trends,metric)
    // GitHub carries Gauge's shared observations. The Hub's own ranking
    // can help after a check, but it cannot supply a missing week.
    const {checkedAt} = data.cache
    const now = Date.now()
    const checked = checkedAt!=null && checkedAt<=now && now-checkedAt<days
    const ids = sources(data,f)
    const {first,through} = observedPeriod(data.trends,metric,ids)
    const firstWeek = first && through && first<=through && age(first,now)<7*days
    const missing = (title:string, message:string) => {
      if (checked) {
        if (!models) return none(title,message,button(allLabel,'all','primary'))
        const hint = week && olderWeek(through) ? '' : ' See what’s trending on Hugging Face now.'
        return lookFurther(title,message+hint)
      }
      const label = through ? 'Check GitHub for newer counts' : 'Check counts on GitHub'
      const more = models ? findModels('link',false)+button(allLabel,'all','link') : showAll
      return none(title,message,`<div class="actions">
        <button class="primary" data-index="counts" aria-haspopup="dialog">${label}</button>${more}</div>`)
    }
    if (!through) return missing(`No weekly ${unit} counts yet`,checked ? 'Gauge has no saved counts to compare.' :
      models ? 'Gauge tracks public Hugging Face likes in its GitHub index. No test needed.' :
      'GitHub stars are public. No test needed.')
    const paired = week && ids.some(id=>id && Object.hasOwn(week.changes,id))
    if (!paired && (!data.trends.since || firstWeek || through!==latest)) {
      const single = first===through
      if (firstWeek) {
        const start = single ? 'One day of counts' : 'First counts'
        const next = day(Date.parse(first)+7*days)
        return missing(`${start} · ${day(first)} UTC`,`The first possible comparison is ${next} UTC.`)
      }
      // A successful index check can retain old counts if the activity
      // request failed. Describe only the dates Gauge actually has.
      const title = single ? 'One day of counts' : 'Missing the earlier reading'
      return missing(title,checked ?
        `After checking GitHub, Gauge has counts ${single ? 'only for' : 'through'} ${day(through)} UTC.` :
        `Gauge has counts for ${day(through)} UTC but none from a week earlier.`)
    }
    if (!paired) {
      const when = `on ${day(week?.through ?? through)} UTC and seven days earlier`
      return missing(`No paired ${unit} counts`,`No entry here has ${metric} recorded ${when}.`)
    }
    return missing(`No gain in ${metric}`,'Gauge compared counts seven days apart.')
  }
  if (f.view === 'new') {
    const {from,reviewed} = releaseWindow(data)
    return reviewed < from
      ? lookFurther('No models reviewed in this period','')
      : lookFurther('No recent releases','No indexed model has a confirmed release date in this period.')
  }
  if (f.job === 'code' && data.coding) {
    const c = data.coding
    const compare = button('Compare coding tools','comparison')
    if (f.view==='personal' && (!c.advice.sameDriver || c.advice.pick===null)) return none(...noPick(c),compare)
    if (f.view==='personal' && c.blocked) {
      const pick = c.advice.pick===null ? undefined : c.report.study.rows[c.advice.pick]
      return none(pick ? `${pick.client.title} · ${pick.title} ${pick.quant}` : 'Setup unavailable',c.blocked,compare)
    }
    if (c.report.study.rows.every(p=>!p.solved)) return none(...noRepairPassed,compare)
    return none('No match for repairs',
      'The exact file from the passing comparison isn’t in this list. Check the recorded file and precision.',compare)
  }
  const {level} = data.choices
  const {check} = purpose(level)
  const checked = data.rows.some(r=>trialFor(r,level)?.verdict)
  const focused = hasFocused(data,level)
  if (f.view !== 'top' && !data.rows.some(r=>!r.setup.blocked)) {
    return none('No file is ready to test', 'Open a file to see what it needs on this computer.')
  }
  if (check && !checked && data.rows.some(r=>skipped(r,level))) {
    return none(`“${question(check)}” was never asked`,`Chat stopped early. Choose a file to run the three-question ${tests[level].title} test on Home.`)
  }
  const title = f.view === 'top' ? 'No tests to rank' : 'No file qualifies for '+testTitle(level)
  if (data.rows.some(r=>r.setup.timing === 'tooSlow' && trialFor(r,level))) {
    return none(title,
      'Gauge leaves out files that wrote under 3 tokens/s in their latest matching test. Open a file to compare its speed and answers.')
  }
  if (f.view === 'top') {
    if (!checked) return none(title,`Run the ${testName(level)} on Home. This list compares writing speeds for files that passed with matching settings and apps.`)
    if (data.machine.unavailable || !data.machine.appsKnown) return none('Can’t check open apps',
      'This list compares tests with matching apps and settings. Reopen Models to try again.')
    const candidates = data.rows.filter(r=>(!focused || trialFor(r,level)?.checkLevel===level) && eligible(data,r,f.job,false))
    if (candidates.length && candidates.every(r=>{
      const trial = trialFor(r,level)
      return trial && appStatus(data,trial)==='driverChanged'
    })) return none('Graphics driver changed since testing','Test again on Home to compare writing speeds.')
    return none(title,focused ?
      'This list needs all three answers to pass with matching settings and apps. A single chat answer can’t qualify.' :
      'This list needs a passing test with matching settings and app readings. Open a file to see its test conditions.')
  }
  if (checked) return none(title,focused ?
    'A file needs to fit and pass all three checks. Open a file to see its results and test conditions.' : check ?
    `No fitting file passed “${question(check)}” on its latest attempt at this conversation length.` :
    `A file needs to fit, pass your ${tests[data.choices.level].title} chat test and clear any earlier failures on longer tests.`)
  return none('No local answers to compare',check ?
    `Choose a file to run the three-question ${tests[level].title} test on Home.` :
    'A file can fit and still give the wrong answer. Run a test on Home to see which choices pass here.')
}

export function entries(data: Index, f: Filters) {
  const models = f.section==='models'
  const gains = f.view==='hot' ? weekFor(data.trends,models?'likes':'stars')?.changes : undefined
  const items = models
    ? list(data,f).map(r => fileRow(r,data,f,trend(gains?.[r.setup.model.source])))
    : toolList(data,f).map(t => toolRow(t,data,f,trend(gains?.[t.repo || ''])))
  if (f.section==='benchmark' && f.view==='all') {
    const study = studyLink(f.search)
    if (study) items.unshift(study)
  }
  return items.join('') || empty(data,f)
}

export function indexDate(data: Index, f: Filters) {
  const date = f.section==='rigs' ? data.rigs.asOf : f.section==='models' ? data.catalogDate : data.directory.asOf
  const stamp = age(date)<0 ? 'Future index' : olderIndex(date) ? 'Older index' : 'Index'
  return `${stamp} · ${day(date)}`
}

function explanation(data: Index, f: Filters) {
  const reason = why(data,f)
  const [text,detail] = typeof reason==='string' ? [reason] : reason
  return text ? esc(text)+(detail?`<span class="note">${esc(detail)}</span>`:'') : ''
}

// A UTC day can change while someone types or the computer sleeps. Refresh
// the two date-sensitive lists without replacing the search or tab controls.
export function advanceDay(root: HTMLElement, data: Index, f: Filters) {
  const stamp = root.querySelector<HTMLElement>('[data-index-date]')
  if (stamp) stamp.textContent = indexDate(data,f)
  if (f.view!=='hot' && f.view!=='new') return
  const scope = root.querySelector<HTMLElement>('.catalog-why')
  const list = root.querySelector<HTMLElement>('.catalog-results')
  if (!scope || !list) return
  scope.innerHTML = explanation(data,f)
  const next = list.cloneNode(false) as HTMLElement
  next.innerHTML = entries(data,f)
  if (list.isEqualNode(next)) return
  const focus = list.querySelector<HTMLElement>(':focus')
  list.replaceWith(next)
  root.querySelector('[data-search-status]')?.replaceChildren()
  if (focus) {
    const match = [...next.querySelectorAll<HTMLElement>('[data-index]')].find(el=>
      el.dataset.index===focus.dataset.index && el.dataset.id===focus.dataset.id)
    const target = match ?? root.querySelector<HTMLElement>('input[type="search"]')
    target?.focus()
  }
}

export const folderPrompt = 'Choose a folder with GGUF files…'

function diskResult(data: Index, checking: boolean) {
  const count = data.rows.filter(row=>row.setup.installed).length
  if (count) return `<p class="catalog-why" id="disk-result">${number(count)} ${count===1?'match':'matches'} on disk across all files.</p>`
  return `<div class="catalog-why disk-check">
    <span role="status" id="disk-result">${checking?folderPrompt:'No matches in the folders Gauge checked.'}</span>
    <button class="link" data-index="folder" aria-describedby="disk-result" ${checking?'aria-disabled="true"':''}>Choose model folder ${icon('next')}</button>
  </div>`
}

export function catalogList(data: Index, f: Filters, disk?: 'ready'|'checking') {
  const models = f.section === 'models'
  const task = models && (f.view==='personal' || f.view==='top')
  const study = task && f.job==='code' ? data.coding?.report.study : null
  const noRepairs = study && !list(data,{...f,search:''}).length
  const measured = data.rows.map(row=>pairs(data,row).length ? 'local' : measurement(row)).filter(Boolean)
  const imported = measured.filter(source=>source==='imported').length
  const samples = `${number(measured.length)} measured` + (imported ? ` (${number(imported)} imported)` : ' here')
  const added = data.rows.filter(r=>r.publisherCheckedAt).length
  const count = `${number(data.rows.length-added)} files` + (added ? ` + ${number(added)} added here` : '')
  const fits = data.rows.filter(r=>!r.setup.blocked).length
  const select = `<span class="select-control"><select aria-label="Task" data-filter="job">
    ${Object.entries(purposes).filter(([k])=>k!=='code' || (task && data.coding)).map(([key,v])=>
      `<option value="${key}" ${f.job===key?'selected':''}>${v.label}</option>`).join('')}</select>${icon('down')}</span>`
  const modes = models ? views : { all:'All '+sections[f.section].toLowerCase(), hot:'Popular' }
  const local = disk && models && f.view==='all'
  const scope = local ? diskResult(data,disk==='checking') : explanation(data,f)
  return `<div class="catalog-controls">
        <div class="catalog-tabs" role="group" aria-label="${sections[f.section]} view">
          ${Object.entries(modes).map(([k,v])=>`<button data-index="view" data-id="${k}" aria-pressed="${k===f.view}">${v}</button>`).join('')}
        </div>
        ${models ? select : ''}
      </div>
      ${local || !scope ? scope : `<p class="catalog-why">${scope}</p>`}
      ${study ? `<div class="catalog-summary"><span>Measured here · ${time(study.at,true)} · ${number(study.context)} tokens</span>
        ${noRepairs?'':`<button class="link" data-index="comparison">All attempts ${icon('next')}</button>`}</div>` :
        models ? `<div class="catalog-summary${f.view==='new'||f.view==='hot'?' dated':''}"><span>${count} · ${number(fits)} may fit · ${samples}</span>
        ${scope ? budgetNote(data) : ''}
        <label>Conversation length <span class="select-control"><select data-filter="context">${[2048,4096,8192,16384,32768].map(n=>
          `<option value="${n}" ${n===data.choices.context?'selected':''}>${number(n)} tokens</option>`).join('')}</select>${icon('down')}</span></label></div>`:''}
      <div class="catalog-results">${entries(data,f)}</div>`
}

export function catalogView(data: Index, f: Filters, history: Run[], readingStudy: boolean, disk?: 'ready'|'checking') {
  const models = f.section === 'models'
  const label = models ? 'Search files' : 'Search '+sections[f.section].toLowerCase()
  const heading = `<section class="catalog">
    <div class="catalog-menu">
      <h1 class="sr">Models and tools</h1>
      <div role="group" aria-label="Section" class="catalog-sections">
        ${Object.entries(sections).map(([k,v])=>`<button data-index="section" data-id="${k}" aria-pressed="${k===f.section}">${v}</button>`).join('')}
      </div>
      <button data-index="about" class="index-date link" aria-haspopup="dialog">
        <span><span data-index-status role="status"></span><span>Sources &amp; updates</span> <span data-index-date>${indexDate(data,f)}</span></span>${icon('next')}
      </button>
    </div>
    <div class="catalog-body">
      <div class="catalog-head">`
  if (readingStudy) return `${heading}
      <button class="link study-back" data-index="benchmarks">${icon('next')} Back to benchmarks</button>
    </div>${burntPile()}</div></section>`
  const filters = `${heading}<h2 class="sr">${sections[f.section]}</h2>
        <span class="select-control"><select aria-label="Section" data-filter="section">
          ${Object.entries(sections).map(([k,v])=>`<option value="${k}" ${k===f.section?'selected':''}>${v}</option>`).join('')}
        </select>${icon('down')}</span>`
  if (f.section === 'rigs') return `${filters}${rigView(data,history)}</div></section>`
  return `${filters}
        ${models ? findModels('link find-model') : ''}
        <label class="catalog-search">${icon('search')}<input type="search" aria-label="${label}" placeholder="${models?label:'Search'}" value="${esc(f.search)}" autocomplete="off" spellcheck="false"></label>
        <span class="sr" role="status" data-search-status></span>
      </div>
      <div class="catalog-list">${catalogList(data,f,disk)}</div>
    </div></section>`
}
