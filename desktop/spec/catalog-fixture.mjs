import { readFileSync } from 'node:fs'
import { fixture } from './browser.mjs'

export const read = name => JSON.parse(readFileSync(new URL(`../../native/data/${name}.json`,import.meta.url)))
export const catalog = read('models')

// The catalog and project measurements come from the repository. Any handle
// to the host, compatibility judgment or local result here is a UI fixture.
export function indexFixture() {
  const {machine,choices,setup} = fixture()
  const rows = catalog.models.map(model => {
    const installed = model.id === setup.model.id
    const modelBytes = installed ? 0 : model.files.reduce((sum,f)=>sum+f.bytes,0)
    return {setup:{...setup,model,installed,modelBytes,last:installed ? setup.last : null},answer:null,ruledOut:false}
  })
  const rigs = read('rigs')
  rigs.revision = null
  rigs.checkNames = JSON.parse(readFileSync(new URL('../../docs/research/windows-checks.json',import.meta.url))).checks
  for (const r of rigs.reports) Object.assign(r,{similarity:'model',flag:null})
  return {rows,machine,choices,rigs,catalogDate:catalog.asOf,directory:read('directory'),families:read('families'),
    trends:{captures:0,since:null,through:null,likes:{},stars:{}},
    cache:{revision:null,checkedAt:null,activityCurrent:false},coding:null}
}
