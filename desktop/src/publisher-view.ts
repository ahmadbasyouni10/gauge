import { esc, fileSize, memorySize, number, time } from './format.js'
import { days, publisherTime, type Entry, type Index } from './explore-data.js'
import { sources } from './explore-detail.js'
import { icon } from './icons.js'
import { fileIdentifiers, rows } from './panels.js'
import { testName } from './prediction.js'
import { summary } from './results.js'
import type { Variant } from './types.js'

export type Lookup = {kind:'trending'} | {kind:'search', text:string} |
  {kind:'files', repo:string} | {kind:'revision', repo:string, revision:string} |
  {kind:'release', tool:string, repo:string}

type Project = {repo:string, revision:string, updated:string}
type FileSet = Pick<Variant,'files'|'quant'>
type Listing = Project & {source:string|null, license:string|null, architecture:string|null, files:FileSet[]}
type Release = {repo:string, tag:string, published:string, number:number}
type Choice = {kind:'indexed'|'additional', id:string} | {kind:'listed'}
export type Publication = {
  checkedAt:number
  link?:string
  choices?:Choice[]
  data: {kind:'projects',value:Project[]} | {kind:'files', value:Listing} | {kind:'release',value:Release}
}

const bytes = (file: FileSet) => file.files.reduce((sum,part)=>sum+part.bytes,0)

export function queryFor(text: string): Lookup | null {
  const q = text.trim()
  if (!q) return {kind:'trending'}
  if (/\b(?:(?:hf_|gh[pousr]_|github_pat_|sk-(?:proj|ant)-)[a-z0-9_-]{10}|sk-[a-z0-9]{16})/i.test(q)) return null
  const path = /^(?:https:\/\/huggingface\.co\/)?([a-z0-9_][a-z0-9._-]*\/[a-z0-9_][a-z0-9._-]*)\/?$/i.exec(q)
  if (path) return {kind:'files',repo:path[1]!}
  if (/[:/?#\\@=%]/.test(q) || /\bbearer\s/i.test(q) || [...q].length<2 || [...q].length>80) return null
  return {kind:'search',text:q}
}

export function findForm(text: string, daily: boolean) {
  return `<form class="publisher-search">
    <label class="catalog-search">${icon('search')}<input type="search" name="model" placeholder="Model or publisher/repository"
      value="${esc(text)}" aria-label="Public model name or repository" autocomplete="off" spellcheck="false"></label>
    <button class="primary" type="submit">${queryLabel(text)}</button>
    <p>Search sends these words to Hugging Face. Up to 1 MiB per check. No model download.</p>
    <label class="check"><input type="checkbox" name="daily" ${daily?'checked':''}>Refresh trending on open, once a day</label>
  </form>`
}

export function queryLabel(text: string) {
  if (!text.trim()) return 'Show trending models'
  return queryFor(text)?.kind === 'files' ? 'Check files' : 'Search Hugging Face'
}

function list(projects: Project[], query: Lookup, data: Index) {
  const title = query.kind === 'search' ? `Results for “${esc(query.text)}”` : 'Trending on Hugging Face'
  if (!projects.length) return `<h3>${title}</h3><p>No public text models found. Try a shorter name or an exact repository.</p>`
  const known = new Set(data.rows.map(r=>r.setup.model.repo+'@'+r.setup.model.revision))
  return `<h3>${title}</h3>
    <p>${number(projects.length)} public ${projects.length===1?'result':'results'} · Choose one to check files. Dates show when the publisher last updated the repository.</p>
    <div class="options publisher-list">${projects.map(({repo,revision,updated},index)=>{
      const [publisher,name] = repo.split('/')
      return `<button data-publish="project" data-row="${index}">
        <span><strong>${esc(name)}</strong><small>${esc(publisher)} · ${publisherTime(updated,true)}${known.has(repo+'@'+revision)?' · In Gauge':''}</small></span>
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

// A listing tells us how much space a new copy takes. It cannot tell us
// which parts the engine will put in memory or on a graphics card.
function listedFile(data: Index, listing: Listing, item: FileSet, index: number, otherPublisher: boolean) {
  const {diskAvailable,at} = data.machine
  const short = diskAvailable != null && bytes(item)>diskAvailable
    ? `<p>A new copy would need ${memorySize(bytes(item)-diskAvailable)} more disk space.
       Gauge had ${memorySize(diskAvailable)} free · ${time(at)}.</p>` : ''
  if (!otherPublisher) return short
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

type FileRow = {file:FileSet, index:number, choice:Choice, known?:Entry}

function fileItem({file:item,index,choice,known}: FileRow, allListed:boolean, sameLabel:boolean, help:string) {
  const label = known ? known.setup.installed ? 'On disk' : known.publisherCheckedAt ? 'Added here' : 'Reviewed'
    : choice.kind==='additional' ? 'Check fit' : 'Listed only'
  const failures = [known?.focused, known?.answer].flatMap(trial=>
    trial?.checkLevel && trial.verdict?.reason==='failed' ? [trial] : [])
  const missed = failures[0]?.checks.filter(c=>!c.passed).length
  const caution = failures.length>1 ? ' · Missed checks' : missed ? ' · '+number(missed)+' missed' : ''
  const note = choice.kind === 'additional'
    ? 'Gauge knows the layout of this version. Home will estimate the memory it needs before you decide whether to test it.'
    : known ? 'The file fingerprints match the reviewed copy. Check the current memory estimate on Home.'
    : 'Gauge doesn’t have a verified layout for this file. Its size alone can’t tell you if it fits.'
  const choose = choice.kind==='additional' || known
  const parts = fileIdentifiers(known?.setup.model.files ?? item.files, !!known)
  return `<details class="publisher-item" name="precision">
    <summary><span>${esc(item.quant)}<small>${sameLabel?esc(item.files[0]!.source)+' · ':''}${label}${caution}</small></span><span>${fileSize(bytes(item))}</span>${icon('next')}</summary>
    ${failures.length ? failures.map(t=>`<p>${esc(testName(t.checkLevel!))} · ${time(t.at)}. ${esc(summary(t))}</p>`).join('') :
      allListed?'':`<p>${note}</p>`}
    ${help}
    ${choose? `<button class="primary" data-publish="choose" data-row="${index}">Check fit on Home ${icon('next')}</button>`:''}
    ${allListed && item.files.length===1 && !help ? parts : `<details><summary>${item.files.length===1?'File and SHA-256':number(item.files.length)+' files and SHA-256'}</summary>${parts}</details>`}
  </details>`
}

function files(listing: Listing, report: Publication, data: Index) {
  const {choices=[]} = report
  const ordered = listing.files.map((file,index)=>{
    const choice = choices[index]??{kind:'listed'} as const
    const known = knownCopy(data,listing.repo,file,choice)
    const order = known ? known.setup.installed ? 0 : 1 : choice.kind==='additional' ? 2 : 3
    return {file,index,choice,known,order}
  }).sort((a,b)=>a.order-b.order || bytes(a.file)-bytes(b.file))
  const count = ordered.filter(f=>f.known || f.choice.kind==='additional').length
  const known = data.rows.find(r=>r.setup.model.repo===listing.repo)
  const otherPublisher = !known
  return `${!ordered.length ? `<p>No complete file sets could be confirmed from this listing. Some split files need a separate check.</p>
      ${known?`<button class="link" data-index="from-publisher" data-id="${esc(known.setup.model.id)}">See the version in Gauge ${icon('next')}</button>`:''}` :
    `<h3>${number(ordered.length)} ${ordered.length===1?'version':'versions'}${count?' · '+count+' to check on Home':' · Listed only'}</h3>
      <p>${count?'Sizes are for the files on disk. Check memory on Home before testing.':'Gauge can’t verify the layout for these files. File size alone can’t tell you if they fit.'}</p>
      ${known && known.setup.model.revision!==listing.revision ? `<p>The publisher is on a different revision. Other sizes may be available for the version in Gauge.</p>
        <button class="link" data-publish="pinned" data-id="${esc(known.setup.model.id)}">See reviewed version ${icon('next')}</button>` : ''}`}
    <details><summary>Publisher details</summary>
      ${rows([['Updated',publisherTime(listing.updated)],['Original',listing.source??'Unconfirmed'],
        ['License',listing.license??'Unconfirmed'],['Revision',listing.revision]])}</details>
    <div class="publisher-files">${ordered.map(row=>fileItem(row,count===0,
      listing.files.some(other=>other!==row.file && other.quant===row.file.quant),
      row.choice.kind==='listed'?listedFile(data,listing,row.file,row.index,otherPublisher):'')).join('')}</div>`
}

export function checkedOn(report: Publication, live = false) {
  const age = Date.now()-report.checkedAt
  const when = age < -600_000 ? 'Check system clock' :
    !live && report.data.kind==='release' ? 'Last successful check' : age > days || !live ? 'Last checked' : 'Checked'
  return `${when} · ${publisherTime(report.checkedAt)}`
}

export function results(report: Publication, data: Index, query: Lookup, live = false) {
  const d = report.data
  const body = d.kind==='projects' ? list(d.value,query,data)
    : d.kind==='files' ? files(d.value,report,data)
    : `<h3>${esc(d.value.tag)}</h3><p>${live?'Latest release on GitHub':'Last known release'} · Published <time class="file-measure">${publisherTime(d.value.published)}</time>.</p>
      <p>This check doesn’t install or change the version Gauge uses.</p>`
  return `${d.kind==='projects'?`<p class="publisher-date">${checkedOn(report, live)}</p>`:''}${body}
    ${report.link ? sources([{title:d.kind==='files'?'Files at this revision':'Releases on GitHub',url:report.link}]):''}`
}
