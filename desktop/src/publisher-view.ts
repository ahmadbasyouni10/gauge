import { esc, fileSize, number, time } from './format.js'
import { day, days, type Entry, type Index } from './explore-data.js'
import { sources } from './explore-detail.js'
import { icon } from './icons.js'
import { rows } from './panels.js'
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
  const known = new Set(data.rows.map(r=>r.setup.model.repo))
  return `<h3>${title}</h3>
    <p>${number(projects.length)} public ${projects.length===1?'result':'results'} · Choose one to check files. Dates show when the publisher last updated the repository.</p>
    <div class="options publisher-list">${projects.map(({repo,updated},index)=>{
      const [publisher,name] = repo.split('/')
      return `<button data-publish="project" data-row="${index}">
        <span><strong>${esc(name)}</strong><small>${esc(publisher)} · ${day(updated)}${known.has(repo)?' · In Gauge':''}</small></span>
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

function fileItem(item: FileSet, index: number, choice: Choice, known: Entry|undefined, allListed:boolean, sameLabel:boolean) {
  const label = known ? known.setup.installed ? 'On disk' : known.publisherCheckedAt ? 'Added here' : 'Reviewed'
    : choice.kind==='additional' ? 'Check fit' : 'Listed only'
  const trial = known?.focused ?? known?.answer
  const missed = trial?.checkLevel && trial.verdict?.reason==='failed' ? trial.checks.filter(c=>!c.passed).length : 0
  const note = trial?.checkLevel && trial.verdict?.reason==='failed' ?
    `${esc(testName(trial.checkLevel))} · ${time(trial.at)}. ${esc(summary(trial))}` : choice.kind === 'additional'
    ? 'Gauge knows the layout of this version. Home will estimate the memory it needs before you decide whether to test it.'
    : known ? 'The file fingerprints match the reviewed copy. Check the current memory estimate on Home.'
    : 'Gauge doesn’t have a verified layout for this file. Its size alone can’t tell you if it fits.'
  const choose = choice.kind==='additional' || known
  const parts = item.files.map(f=>`<p class="hash">${esc(f.source)}<br>${number(f.bytes)} bytes<br>${esc(f.sha256)}</p>`).join('')
  return `<details class="publisher-item" name="precision">
    <summary><span>${esc(item.quant)}<small>${sameLabel?esc(item.files[0]!.source)+' · ':''}${label}${missed?' · '+number(missed)+' missed':''}</small></span><span>${fileSize(bytes(item))}</span>${icon('next')}</summary>
    ${allListed?'':`<p>${note}</p>`}
    ${choose? `<button class="primary" data-publish="choose" data-row="${index}">Check fit on Home ${icon('next')}</button>`:''}
    ${allListed && item.files.length===1 ? parts : `<details><summary>${item.files.length===1?'File and SHA-256':number(item.files.length)+' files and SHA-256'}</summary>${parts}</details>`}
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
  return `${!ordered.length ? `<p>No complete file sets could be confirmed from this listing. Some split files need a separate check.</p>
      ${known?`<button class="link" data-index="from-publisher" data-id="${esc(known.setup.model.id)}">See the version in Gauge ${icon('next')}</button>`:''}` :
    `<h3>${number(ordered.length)} ${ordered.length===1?'version':'versions'}${count?' · '+count+' to check on Home':' · Listed only'}</h3>
      <p>${count?'Smaller files use less memory but can miss more answers.':'Gauge can’t verify the layout for these files. File size alone can’t tell you if they fit.'}</p>
      ${known && known.setup.model.revision!==listing.revision ? `<p>The publisher is on a different revision. Other sizes may be available for the version in Gauge.</p>
        <button class="link" data-publish="pinned" data-id="${esc(known.setup.model.id)}">See reviewed version ${icon('next')}</button>` : ''}`}
    <details><summary>Publisher details</summary>
      ${rows([['Updated',day(listing.updated)],['Original',listing.source??'Unconfirmed'],
        ['License',listing.license??'Unconfirmed'],['Revision',listing.revision]])}</details>
    <div class="publisher-files">${ordered.map(({file,index,choice,known})=>fileItem(file,index,choice,known,count===0,
      listing.files.some(other=>other!==file && other.quant===file.quant))).join('')}</div>`
}

export function checkedOn(report: Publication, live = false) {
  const age = Date.now()-report.checkedAt
  const when = age < -600_000 ? 'Check system clock' :
    !live && report.data.kind==='release' ? 'Last successful check' : age > days || !live ? 'Last checked' : 'Checked'
  return `${when} · ${time(report.checkedAt)}`
}

export function results(report: Publication, data: Index, query: Lookup, live = false) {
  const d = report.data
  const body = d.kind==='projects' ? list(d.value,query,data)
    : d.kind==='files' ? files(d.value,report,data)
    : `<h3>${esc(d.value.tag)}</h3><p>${live?'Latest release on GitHub':'Last known release'} · Published ${day(d.value.published)}.</p>
      <p>This check doesn’t install or change the version Gauge uses.</p>`
  return `${d.kind==='projects'?`<p class="publisher-date">${checkedOn(report, live)}</p>`:''}${body}
    ${report.link ? sources([{title:d.kind==='files'?'Files at this revision':'Releases on GitHub',url:report.link}]):''}`
}
