import { esc, number, size, time } from './format.js'
import { day, days, type Index } from './explore-data.js'
import { sources } from './explore-detail.js'
import { icon } from './icons.js'
import { rows } from './panels.js'
import type { Variant } from './types.js'

export type Lookup = {kind:'trending'} | {kind:'search', text:string} |
  {kind:'files', repo:string} | {kind:'release', tool:string}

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
  const path = /^(?:https:\/\/huggingface\.co\/)?([a-z0-9_][a-z0-9._-]*\/[a-z0-9_][a-z0-9._-]*)\/?$/i.exec(q)
  if (path) return {kind:'files',repo:path[1]!}
  if (/[:/?#\\@]|\bhf_[a-z0-9]{10}/i.test(q) || q.length<2 || [...q].length>80) return null
  return {kind:'search',text:q}
}

export function findForm(text: string, daily: boolean) {
  return `<form class="publisher-search">
    <label class="catalog-search">${icon('search')}<input type="search" name="model" placeholder="Model or publisher/repository"
      value="${esc(text)}" aria-label="Public model name or repository" autocomplete="off" spellcheck="false"></label>
    <button class="primary" type="submit">${queryLabel(text)}</button>
    <p>Each check sends only the public name or search to Hugging Face and reads up to 1 MiB. No weights.</p>
    <label class="check"><input type="checkbox" name="daily" ${daily?'checked':''}>Refresh trending when I open this list, once a day</label>
  </form>`
}

export function queryLabel(text: string) {
  if (!text.trim()) return 'Check trending'
  return queryFor(text)?.kind === 'files' ? 'Check files' : 'Search Hugging Face'
}

function list(projects: Project[], query: Lookup, data: Index) {
  const title = query.kind === 'search' ? `Results for “${esc(query.text)}”` : 'Trending on Hugging Face'
  if (!projects.length) return `<h3>${title}</h3><p>No public text models found. Try a shorter name or an exact repository.</p>`
  const known = new Set(data.rows.map(r=>r.setup.model.repo))
  return `<h3>${title}</h3>
    <p>${number(projects.length)} public text ${projects.length===1?'repository':'repositories'} from the first 48 matches. Choose one to check its files. Dates show repository updates.</p>
    <div class="options publisher-list">${projects.map(({repo,updated},index)=>{
      const [publisher,name] = repo.split('/')
      return `<button data-publish="project" data-row="${index}">
        <span><strong>${esc(name)}</strong><small>${esc(publisher)} · ${day(updated)}${known.has(repo)?' · In index':''}</small></span>
        <span class="sr">Check files</span>${icon('next')}</button>`
    }).join('')}</div>`
}

function fileItem(item: FileSet, index: number, choice: Choice, data: Index) {
  const reviewed = choice.kind === 'indexed' && data.rows.find(r=>r.setup.model.id === choice.id)
  const label = reviewed ? reviewed.setup.installed ? 'On disk' : 'In index'
    : choice.kind==='additional' ? 'Can test' : 'Listed only'
  const note = choice.kind === 'additional'
    ? 'Another precision from the same publisher and revision. Gauge can check the fit using the reviewed layout. The file still needs verification.'
    : reviewed ? 'The file fingerprints match the reviewed copy. Check the current memory estimate on Home.'
    : 'Gauge can’t confirm a matching layout and file version for this setup. File size alone can’t tell you if it fits.'
  const choose = choice.kind==='additional' || reviewed
  const parts = item.files.map(f=>`<p class="hash">${esc(f.source)}<br>${number(f.bytes)} bytes<br>${esc(f.sha256)}</p>`).join('')
  return `<details class="publisher-item" name="precision">
    <summary><span>${esc(item.quant)}<small>${label}</small></span><span>${size(bytes(item))}</span></summary>
    <p>${note}</p>
    ${choose? `<button class="secondary" data-publish="choose" data-row="${index}">Check fit on Home ${icon('next')}</button>`:''}
    <details><summary>${item.files.length===1?'File and SHA-256':number(item.files.length)+' files and SHA-256'}</summary>${parts}</details>
  </details>`
}

function files(listing: Listing, report: Publication, data: Index) {
  const {choices=[]} = report
  const ordered = listing.files.map((file,index)=>({file,index,choice:choices[index]??{kind:'listed'} as const}))
    .sort((a,b)=>Number(a.choice.kind==='listed')-Number(b.choice.kind==='listed')||bytes(a.file)-bytes(b.file))
  const count = ordered.filter(f=>f.choice.kind!=='listed').length
  return `<h3>${esc(listing.repo)}</h3>
    ${!ordered.length ? '<p>No complete file sets with a clear precision and fingerprint. Check the publisher’s page for split or unusual files.</p>' :
    `<p>${number(ordered.length)} complete ${ordered.length===1?'file set':'file sets'} · ${count} available to check on Home. Sizes include every part.</p>`}
    <details><summary>Publisher details</summary>
      ${rows([['Updated',day(listing.updated)],['Original',listing.source??'Unconfirmed'],
        ['License',listing.license??'Unconfirmed'],['Revision',listing.revision]])}</details>
    <div class="publisher-files">${ordered.map(({file,index,choice})=>fileItem(file,index,choice,data)).join('')}</div>`
}

export function results(report: Publication, data: Index, query: Lookup) {
  const age = Date.now()-report.checkedAt
  const when = age < -600_000 ? 'Check system clock' : age > days ? 'Last checked' : 'Checked'
  const d = report.data
  const body = d.kind==='projects' ? list(d.value,query,data)
    : d.kind==='files' ? files(d.value,report,data)
    : `<h3>${esc(d.value.tag)}</h3><p>Latest release on GitHub · Published ${day(d.value.published)}.</p>
      <p>This check doesn’t install or change the version Gauge uses.</p>`
  return `<p class="publisher-date">${when} · ${time(report.checkedAt)}</p>${body}
    ${report.link ? sources([{title:d.kind==='files'?'Files at this revision':'Releases on GitHub',url:report.link}]):''}`
}
