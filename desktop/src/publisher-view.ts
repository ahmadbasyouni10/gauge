import { esc, fileSize, gib, memorySize, number, time } from './format.js'
import { days, publisherTime, type Entry, type Index } from './explore-data.js'
import { sources } from './explore-detail.js'
import { dailyControl } from './daily.js'
import { icon } from './icons.js'
import { fileIdentifiers, rows } from './panels.js'
import { testName } from './prediction.js'
import { summary } from './results.js'
import type { Variant } from './types.js'

export type Feed = 'trending'|'recent'
export type Lookup = {kind:Feed} | {kind:'search', text:string} |
  {kind:'files', repo:string} | {kind:'revision', repo:string, revision:string} |
  {kind:'release', tool:string, repo:string}

type Project = {repo:string, revision:string, updated:string, created?:string}
type FileSet = Pick<Variant,'files'|'quant'>
type Listing = Project & {
  source:string|null, license:string|null, architecture:string|null, files:FileSet[]
  licenseName?:string, excluded?:'adapter'|'component'
  unmatchedSplits?: number, unmatchedQuants?: string[], conflictingSplits?:number
  dimensions?: {parameters:number, contextLimit:number}
}
export type MemoryRequest = {revision:string, source:string, checkedAt:number}
type Memory = {
  baseRevision:string, checkedAt:number, cacheBytesPerToken:number, workspaceBytes:number
  tiedEmbeddingParameters?:number
}
type Release = {repo:string, tag:string, published:string, number:number}
type Choice = {kind:'indexed'|'additional', id:string} | {kind:'listed'}
export type Publication = {
  checkedAt:number
  memory?:Memory
  cliWindow?:number
  link?:string
  settingsLink?:string
  choices?:Choice[]
  data: {kind:'projects',value:Project[]} | {kind:'files', value:Listing} | {kind:'release',value:Release}
}

const bytes = (file: FileSet) => file.files.reduce((sum,part)=>sum+part.bytes,0)

export function queryFor(text: string, feed:Feed='trending'): Lookup | null {
  const q = text.trim()
  if (!q) return {kind:feed}
  if (/\b(?:(?:hf_|gh[pousr]_|github_pat_|sk-(?:proj|ant)-)[a-z0-9_-]{10}|sk-[a-z0-9]{16})/i.test(q)) return null
  const path = /^(?:https:\/\/huggingface\.co\/)?([a-z0-9_][a-z0-9._-]*\/[a-z0-9_][a-z0-9._-]*)\/?$/i.exec(q)
  if (path) return {kind:'files',repo:path[1]!}
  if (/[:/?#\\@=%]/.test(q) || /\bbearer\s/i.test(q) || [...q].length<2 || [...q].length>80) return null
  return {kind:'search',text:q}
}

export function findForm(text: string, feed: Feed) {
  const recent = feed==='recent'
  return `<div class="publisher-search">
    <form>
      <label class="catalog-search">${icon('search')}<input type="search" name="model" placeholder="Model or owner/repo"
        value="${esc(text)}" aria-label="Public model name or repository" aria-describedby="hub-disclosure" autocomplete="off" spellcheck="false"></label>
      <p id="hub-disclosure">Hugging Face gets your search. <span id="hub-cost">Up to <span class="file-measure">1 MiB</span> per check. No model download.</span></p>
      <div class="publisher-actions">
        <button class="primary" type="submit" aria-describedby="hub-disclosure">${queryLabel(text,feed)}</button>
        <button type="button" class="link" data-publish="switch" aria-describedby="hub-disclosure" ${text.trim()?'hidden':''}>${recent?'Trending models':'New listings'} ${icon('next')}</button>
      </div>
    </form>
    ${dailyControl(feed)}
  </div>`
}

export function queryLabel(text: string, feed:Feed, refresh=false) {
  if (!text.trim() && refresh) return feed==='recent' ? 'Refresh new listings' : 'Refresh trending'
  if (!text.trim()) return feed==='recent' ? 'Show new listings' : 'Show trending models'
  return queryFor(text)?.kind === 'files' ? 'Check files' : 'Search Hugging Face'
}

export function reviewLabel({repo,revision}: Project, data: Index) {
  const known = data.rows.filter(r=>!r.publisherCheckedAt && r.setup.model.repo===repo)
  return known.some(r=>r.setup.model.revision===revision) ? ' ·&nbsp;In&nbsp;Gauge' : known.length ? ' · Reviewed version available' : ''
}

function list(projects: Project[], query: Lookup, data: Index) {
  const recent = query.kind==='recent'
  const title = query.kind === 'search' ? `Results for “${esc(query.text)}”` :
    recent ? 'New on Hugging Face' : 'Trending on Hugging Face'
  if (!projects.length) {
    const hint = query.kind==='search' ? 'No public text models found. Try a shorter name or an exact repository.' :
      `No public text models in ${recent?'these new listings':'this trending list'}. Try a model name or publisher/repository.`
    return `<h3>${title}</h3><p>${hint}</p>`
  }
  const dates = recent ? 'Dates show when each listing was created. The original model can be older.'
    : 'Choose one to check files. Dates show when the publisher last updated the repository.'
  return `<h3>${title}</h3>
    <p>${number(projects.length)} public ${projects.length===1?'result':'results'} · ${dates}</p>
    <div class="options publisher-list">${projects.map((project,index)=>{
      const {repo,updated,created} = project
      const [publisher,name] = repo.split('/')
      const label = reviewLabel(project,data)
      const stamp = recent ? created : updated
      return `<button data-publish="project" data-row="${index}">
        <span><strong>${esc(name)}</strong><small>${esc(publisher)} · ${stamp ? `<time class="file-measure">${publisherTime(stamp,!recent)}</time>` : 'Date missing'}${label}</small></span>
        <span class="sr">Check files</span>${icon('next')}</button>`
    }).join('')}</div>`
}

function knownCopy(data: Index, repo: string, item: FileSet, choice: Choice) {
  if (choice.kind === 'listed') return
  return data.rows.find(({setup:{model}})=> model.id===choice.id && model.repo===repo &&
    model.quant===item.quant && model.files.length===item.files.length && item.files.every((part,i)=>{
      const pin=model.files[i]!
      return pin.sha256===part.sha256 && pin.bytes===part.bytes && pin.source===part.source
    }))
}

type FileRow = {file:FileSet, index:number, choice:Choice, known?:Entry, shortfall:number}
const checkable = (row:FileRow) => !!row.known || row.choice.kind==='additional'

function listedFile(data: Index, listing: Listing, row: FileRow, reviewed:Variant[], allListed:boolean) {
  const {file:item,index,shortfall} = row
  const {diskAvailable,at} = data.machine
  const short = allListed && shortfall && diskAvailable!=null
    ? `<p>A new copy would need ${difference(shortfall)} more disk space.
       Gauge had ${fileSize(diskAvailable)} free · ${publisherTime(at)}.</p>` : ''
  if (reviewed.length || listing.license?.toLowerCase()==='other') return short
  const alternatives = data.rows.filter(({publisherCheckedAt,setup:{model}})=>
    !publisherCheckedAt && model.repo!==listing.repo && model.source===listing.source &&
    model.architecture===listing.architecture && model.license===listing.license && model.quant===item.quant)
  if (alternatives.length!==1) return short
  const {model} = alternatives[0]!.setup
  const same = item.files.length===model.files.length && item.files.every((p,i)=>
    p.sha256===model.files[i]!.sha256 && p.bytes===model.files[i]!.bytes)
  const publisher = esc(model.repo.split('/')[0])
  return `${short}<p>${publisher} lists the same original model and precision. ${same
    ? 'The file fingerprints match.' : 'The files differ. Test results apply only to the copy tested.'}</p>
    <button class="secondary" data-index="from-publisher" data-row="${index}" data-id="${esc(model.id)}">Review ${publisher}’s copy ${icon('next')}</button>`
}

function fileItem(row: FileRow, allListed:boolean, sameLabel:boolean, help:string, estimate?:string) {
  const {file:item,index,choice,known,shortfall} = row
  const label = known ? known.setup.installed ? 'On disk' : known.publisherCheckedAt ? 'Added here' : 'Reviewed · Check fit'
    : choice.kind==='additional' ? 'Check fit' : 'Listed only'
  const failures = [known?.focused, known?.answer].flatMap(trial=>
    trial?.checkLevel && trial.verdict?.reason==='failed' ? [trial] : [])
  const missed = failures[0]?.checks.filter(c=>!c.passed).length
  const caution = failures.length>1 ? ' · Missed checks' : missed ? ' · '+number(missed)+' missed' : ''
  const note = known?.setup.resumableBytes ? 'Home checks how much of the file Gauge can reuse.'
    : known?.setup.localCopyBytes ? 'Home checks the space needed for a temporary copy of these files.'
    : choice.kind === 'additional' ? 'Gauge knows the layout of this version. Home will estimate the memory it needs before you decide whether to test it.'
    : known ? 'The file fingerprints match the reviewed copy.'
    : 'Gauge doesn’t have a verified layout for this file. Its size alone can’t tell you if it fits.'
  const choose = checkable(row)
  const cost = !allListed && shortfall ? `<small>${diskAmount(shortfall)} short</small>`
    : known?.setup.resumableBytes ? '<small>May reuse data</small>' : choose ? '' : '<small>File size</small>'
  const parts = fileIdentifiers(known?.setup.model.files ?? item.files, !!known)
  return `<details class="publisher-item" name="precision">
    <summary><span>${esc(item.quant)}<small>${sameLabel?esc(item.files[0]!.source)+' · ':''}${estimate??label}${caution}</small></span><span>${fileSize(bytes(item))}${cost}</span>${icon('next')}</summary>
    ${failures.length ? failures.map(t=>`<p>${esc(testName(t.checkLevel!))} · ${time(t.at)}. ${esc(summary(t))}</p>`).join('') :
      allListed?'':`<p>${note}</p>`}
    ${help}
    ${choose? `<button class="primary" data-publish="choose" data-row="${index}">Check fit on Home ${icon('next')}</button>`:''}
    ${allListed && item.files.length===1 && !help ? parts : `<details><summary>${item.files.length===1?'File and SHA-256':number(item.files.length)+' files and SHA-256'}</summary>${parts}</details>`}
  </details>`
}

function splits(listing:Listing, items:FileRow[]) {
  const count = listing.unmatchedSplits
  const conflicts = listing.conflictingSplits
  const warning = conflicts ? `<details class="publisher-splits">
    <summary>${conflicts===1?'1 split set':number(conflicts)+' split sets'} with conflicting parts</summary>
    <p>Names or file fingerprints overlap across different sequences. Gauge left these sets out unless it could verify an exact reviewed copy.</p>
  </details>` : ''
  if (!count || !listing.unmatchedQuants?.length) return warning
  const paired = new Set(items.filter(row=>row.known && row.file.files.length>1).map(row=>row.file.quant))
  const found = listing.unmatchedQuants.filter(q=>paired.has(q))
  const unknown = listing.unmatchedQuants.filter(q=>!paired.has(q))
  return `<details class="publisher-splits">
    <summary>Split files · ${count===1?'1 set':number(count)+' sets'}</summary>
    <p>These sets have gaps in their numbered files. A part can have another name or serve several sizes.</p>
    ${found.length ? `<p>Gauge confirmed a complete set for ${esc(found.join(', '))}.</p>` : ''}
    ${unknown.length ? `<p>No verified pairing for ${esc(unknown.join(', '))}.</p>` : ''}
  </details>${warning}`
}

function revisionNote(listing:Listing, reviewed:Variant[], items:FileRow[], fromReview:boolean) {
  if (!reviewed.length) return ''
  const earlier = reviewed[0]!
  if (!items.length) return fromReview ? '' :
    `<button class="link" data-index="from-publisher" data-id="${esc(earlier.id)}">See the version in Gauge ${icon('next')}</button>`
  if (reviewed.some(m=>m.revision===listing.revision)) return ''
  const copies = items.filter(row=>row.known && !row.known.publisherCheckedAt)
  const first = copies[0]?.file
  function confirmed(copy: FileSet) {
    const n = copy.files.length
    if (n===1) return `The file for ${esc(copy.quant)} still matches.`
    return `${n===2?'Both':'All '+number(n)} files for ${esc(copy.quant)} still match.`
  }
  const match = copies.length===1 && first ? confirmed(first) :
    copies.length ? `${number(copies.length)} reviewed versions still match.` : 'No exact match for a reviewed file.'
  return `<p>This revision differs from the review. ${match}</p>
    ${fromReview ? '' : `<button class="link" data-publish="pinned" data-id="${esc(earlier.id)}">See reviewed version ${icon('next')}</button>`}`
}

export function memoryRequest(query: Lookup, report?: Publication): MemoryRequest | undefined {
  if (query.kind!=='files' || report?.data.kind!=='files') return
  const {repo,source,revision,dimensions,files} = report.data.value
  if (repo.toLowerCase() !== query.repo.toLowerCase() || !source || !dimensions || !files.length ||
      report.choices?.length !== files.length || !report.choices.every(c=>c.kind==='listed')) return
  return {revision,source,checkedAt:report.checkedAt}
}

// No offer or measured score is derived from this calculation. Use the same
// 256-position F16 allocation and the same reserve as the processor planner.
function processorMemory(listing: Listing, report: Publication, query: Lookup, data: Index) {
  const request = memoryRequest(query,report)
  if (!request || !listing.dimensions) return
  const source = esc(request.source)
  const m = report.memory
  const single = listing.files.length===1
  const scope = single ? 'Gauge can’t test this file yet.' : 'Gauge can’t test these files yet.'
  if (!m) return {body:`<p>${scope} Check the original settings to estimate memory.</p>
    <p class="publisher-date">${source} · Up to 128 KiB on Hugging Face</p>
    <button class="primary" data-publish="estimate">Estimate memory</button>`}
  const {parameters,contextLimit} = listing.dimensions
  const context = Math.min(data.choices.context,contextLimit)
  const positions = Math.ceil(context/256)*256
  const cache = positions*m.cacheBytesPerToken
  const reserve = data.rows[0]?.setup.reserveRam
  const {ramTotal,ramAvailable,unavailable,at,unified} = data.machine
  const budget = !unavailable && ramAvailable != null && ramAvailable>=0 && ramTotal>0 && ramAvailable<=ramTotal &&
    reserve!=null && reserve>0 && data.rows.every(r=>r.setup.reserveRam===reserve) ? Math.max(0,ramAvailable-reserve) : null
  const required = (file: FileSet) => bytes(file)+cache+m.workspaceBytes
  const fit = budget==null ? null : listing.files.filter(f=>required(f)<=budget).length
  const heading = fit==null ? 'Estimated memory use' :
    single ? (fit ? 'This file may fit in memory' : 'This file needs more memory than you have free') :
    fit===0 ? 'No files fit in the memory you have free' :
    fit===listing.files.length ? `${fit} files may fit in memory, one at a time` : `${fit} of ${listing.files.length} may fit in memory`
  const pool = unified ? 'shared memory' : 'RAM'
  const room = budget==null ? 'Available memory is unknown, so Gauge can’t check fit.' :
    `${memorySize(budget)} of ${pool} left after allowing for other apps.`
  const capped = context<data.choices.context ? ' (model limit)' : ''
  const reading: [string,string][] = budget==null || reserve==null ? [] :
    [['Set aside for apps',memorySize(reserve)],['Memory read',publisherTime(at)]]
  const exact = (n:number) => n%2**20===0 ? number(n/2**20)+' MiB' : number(n)+' bytes'
  const shared = m.tiedEmbeddingParameters
  const counts: [string,string][] = shared
    ? [['Original parameters',number(parameters+shared)],['GGUF parameters',number(parameters)],['Shared table',number(shared)]]
    : [['Parameters',number(parameters)]]
  const evidence = shared
    ? 'The difference matches one table shared by the input and output layers.'
    : 'The original settings match the published model size and context limit.'
  const body = `<p>${scope} Processor estimate for ${number(context)} tokens${capped}. ${room}</p>
    <details class="memory-method"><summary>How this was estimated<small class="publisher-date">Settings checked · ${publisherTime(m.checkedAt)}</small></summary>
      <p>File size plus a 16-bit conversation cache and space for the engine. ${evidence} Gauge hasn’t inspected the weights.</p>
      ${rows([...counts,['Cache per token',number(m.cacheBytesPerToken)+' bytes'],
        ['Cache positions',number(positions)],['Conversation cache',exact(cache)],['Engine allowance',exact(m.workspaceBytes)],...reading,
        ['Original',request.source],['Original revision',m.baseRevision]])}
      ${report.settingsLink?sources([{title:'Original settings on Hugging Face',url:report.settingsLink}]):''}
      <button class="link" data-publish="estimate">Recheck settings · up to 128 KiB</button>
    </details>`
  const label = (file: FileSet) => {
    const memory = required(file)
    const compare = budget==null ? '' : memory<=budget ? ' · Within budget' : ' · Over budget'
    return `Est. ${fileSize(memory)} RAM${compare}`
  }
  return {heading,body,label}
}

function noFiles(listing:Listing) {
  switch (listing.excluded) {
    case 'adapter': return '<h3>An adapter needs a base model</h3><p>This repository is tagged for adapters. Gauge can’t confirm which files here can run on their own.</p>'
    case 'component': return '<h3>These may be add-ons</h3><p>Check the original model for a file that runs on its own.</p>'
    default: return '<p>No complete file sets could be confirmed from this listing.</p>'
  }
}

function difference(n:number) {
  return n<1024**2 ? number(n)+(n===1?' byte':' bytes') : fileSize(n)
}

function diskAmount(n:number) {
  return n===0 || (n>=1024**2 && n<gib) ? number(n/1024**2)+'\u00a0MiB' : difference(n)
}

// Explore holds a single reading while the publisher's list can change.
// Compare each whole new copy with that reading, never with the setup quote.
function copyLimit(ordered:FileRow[], {diskAvailable:free,at}:Index['machine']) {
  const over = ordered.filter(row=>row.shortfall)
  if (!over.length || free==null) return
  const smallest = over.reduce((a,b)=>a.shortfall<=b.shortfall?a:b)
  const size = fileSize(bytes(smallest.file))
  const rounded = size===fileSize(free)
  const all = over.length===ordered.length
  const quant = esc(smallest.file.quant)
  const subject = ordered.length===1 ? 'A new copy' : all ? `The smallest new copy (${quant})` : `A new copy of ${quant}`
  const named = all || over.length===1
  const reason = named
    ? `${subject} needs ${size}. The disk was ${diskAmount(smallest.shortfall)} short.`
    : `${number(over.length)} versions would need more disk space for a new copy.`
  const rounding = named ? 'The sizes match only after rounding.' : `The size of ${quant} matches the free space only after rounding.`
  return `<p>${reason}${rounded?' '+rounding:''}</p>
    <p class="publisher-date">${rounded?fileSize(free):diskAmount(free)} free · ${publisherTime(at)}</p>`
}

// The full file can be larger than RAM. The OS can still page parts in.
// Only a storage shortfall rules out keeping a new copy on this drive.
function listingLimit(ordered:FileRow[], {machine}:Index, hasMemoryCheck:boolean) {
  const {at,diskAvailable,ramTotal,unified,unavailable} = machine
  if (unavailable || !ordered.length) return
  const required = bytes(ordered[0]!.file)
  const size = ordered.length===1 ? 'A new copy' : 'The smallest listed copy'
  const amount = (n:number)=>`<span class="file-measure">${fileSize(n)}</span>`
  const date = `<p class="publisher-date">Computer checked · ${publisherTime(at)}</p>`
  if (diskAvailable!=null && ordered[0]!.shortfall) {
    const rounded = fileSize(required)===fileSize(diskAvailable) ? ' The sizes match only after rounding.' : ''
    return `<h3>Short by ${difference(required-diskAvailable)} on disk</h3>
      <p>${size} needs ${amount(required)}. Only ${amount(diskAvailable)} is available.${rounded} Free up space to save it.</p>${date}`
  }
  if (!hasMemoryCheck && ramTotal>0 && ramTotal<required && fileSize(ramTotal)!==fileSize(required)) {
    const pool = unified ? 'shared memory' : 'RAM'
    return `<h3>${ordered.length===1?'This copy':'Smallest copy'} is larger than your ${pool}</h3>
      <p>${amount(required)} on disk. This computer reports ${amount(ramTotal)} of ${pool} in total.
      Gauge can’t confirm how much of the file would need to stay in memory.</p>${date}`
  }
}

function files(listing: Listing, report: Publication, data: Index, fromReview:boolean, query: Lookup) {
  const {choices=[]} = report
  const {diskAvailable,unavailable,at} = data.machine
  const free = !unavailable && diskAvailable!=null && Number.isSafeInteger(diskAvailable) && diskAvailable>=0 &&
    at>0 && Number.isFinite(new Date(at).getTime()) ? diskAvailable : null
  const ordered = listing.files.map((file,index)=>{
    const choice = choices[index]??{kind:'listed'} as const
    const known = knownCopy(data,listing.repo,file,choice)
    const order = known ? known.setup.installed ? 0 : 1 : choice.kind==='additional' ? 2 : 3
    const reuse = known?.setup.installed || known?.setup.resumableBytes || known?.setup.localCopyBytes
    const shortfall = free==null || reuse ? 0 : Math.max(0,bytes(file)-free)
    return {file,index,choice,known,order,shortfall}
  }).sort((a,b)=>a.order-b.order || bytes(a.file)-bytes(b.file))
  const count = ordered.filter(checkable).length
  const reviewed = data.rows.filter(r=>!r.publisherCheckedAt && r.setup.model.repo===listing.repo).map(r=>r.setup.model)
  const note = revisionNote(listing,reviewed,ordered,fromReview)
  const memory = processorMemory(listing,report,query,data)
  const limit = !count ? listingLimit(ordered,data,!!memory) : undefined
  const detail = !count ? '<p>Gauge can’t verify the layout for these files. File size alone can’t tell you if they fit.</p>'
    : copyLimit(ordered,data.machine) ?? (note ? '' : '<p>Home checks memory and any extra disk space needed.</p>')
  const license = listing.license?.toLowerCase()==='other' ? listing.licenseName ?? 'Custom terms' : listing.license
  const publisher = `<details><summary>Publisher details</summary>
    ${rows([['Updated',publisherTime(listing.updated)],['Original',listing.source??'Unconfirmed'],
      ['License',license??'Unconfirmed'],['Revision',listing.revision]])}</details>`
  const versions = number(ordered.length)+(ordered.length===1?' version':' versions')
  const status = count ? (count===ordered.length?'':' · '+count)+' to check on Home' : ' · Listed only'
  const heading = memory?.heading
    ? `<h3 class="memory-heading" tabindex="-1">${memory.heading}</h3>`
    : `<h3>${versions}${status}</h3>`
  const summary = !ordered.length ? noFiles(listing)
    : memory ? (limit ?? '') + heading + memory.body
    : limit ?? heading + detail
  return `${summary}
    ${note}${splits(listing,ordered)}
    ${memory ? '' : publisher}
    ${limit && !memory ? heading : ''}
    <div class="publisher-files">${ordered.map(row=>fileItem(row,count===0,
      listing.files.some(other=>other!==row.file && other.quant===row.file.quant),
      checkable(row)?'':listedFile(data,listing,row,reviewed,!count),memory?.label?.(row.file))).join('')}</div>
    ${memory ? publisher : ''}`
}

export function checkedOn(report: Publication, live = false, earlier = false) {
  const age = Date.now()-report.checkedAt
  const when = age < -600_000 ? 'Check system clock' : earlier ? 'Earlier check' :
    !live && report.data.kind==='release' ? 'Last successful check' : age > days || !live ? 'Last checked' : 'Checked'
  return `${when} · ${publisherTime(report.checkedAt)}`
}

export function results(report: Publication, data: Index, query: Lookup, live = false, fromReview = false) {
  const d = report.data
  const release = report.cliWindow ? live ? 'Stable command-line release' : 'Last known command-line release'
    : live ? 'Latest release on GitHub' : 'Last known release'
  const body = d.kind==='projects' ? list(d.value,query,data)
    : d.kind==='files' ? files(d.value,report,data,fromReview,query)
    : `<h3>${esc(d.value.tag)}</h3><p>${release}<br>Published <time class="file-measure">${publisherTime(d.value.published)}</time></p>
      ${report.cliWindow ? `<p>Gauge checks up to ${number(report.cliWindow)} recent releases. Desktop and SDK versions are separate.</p>` : ''}
      <p>Checking releases leaves installed tools unchanged.</p>`
  return `${d.kind==='projects'?`<p class="publisher-date" data-list-date>${checkedOn(report, live)}</p>`:''}${body}
    ${report.link ? sources([{title:d.kind==='files'?'Files at this revision':'Releases on GitHub',url:report.link}]):''}`
}
