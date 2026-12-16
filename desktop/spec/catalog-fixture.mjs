import { readFileSync } from 'node:fs'
import { fixture, placement } from './browser.mjs'
export { placement }

export const read = name => JSON.parse(readFileSync(new URL(`../../native/data/${name}.json`,import.meta.url)))
export const catalog = read('models')
const identity = model => model.files.map(f=>f.sha256).join('.')

// The catalog and project measurements come from the repository. Any handle
// to the host, compatibility judgment or local result here is a UI fixture.
export function indexFixture() {
  const {machine,choices,setup} = fixture()
  const {backend,gpu,threads,context,cache,cpuExperts,reserveGpu,reserveRam,runtimeId,runtimeBytes} = setup
  const shared = {backend,gpu,threads,context,cache,cpuExperts,reserveGpu,reserveRam,runtimeId,runtimeBytes}
  const rows = structuredClone(catalog.models).map(model => {
    const sameFile = identity(model) === identity(setup.model)
    const installed = setup.installed && sameFile
    const last = sameFile && setup.last?.identity === identity(model) ? setup.last : null
    const modelBytes = installed ? 0 : model.files.reduce((sum,f)=>sum+f.bytes,0)
    const diskNeeded = setup.diskNeeded + modelBytes
    return {setup:{...shared,...placement(model.id),model,installed,modelBytes,diskNeeded,last},answer:null,ruledOut:false}
  })
  const rigs = read('rigs')
  rigs.revision = null
  rigs.checkNames = JSON.parse(readFileSync(new URL('../../docs/research/windows-checks.json',import.meta.url))).checks
  for (const r of rigs.reports) Object.assign(r,{similarity:'model',flag:null})
  return {rows,machine,choices,rigs,catalogDate:catalog.asOf,directory:read('directory'),families:read('families'),
    trends:{captures:0,since:null,through:null,likes:{},stars:{}},
    cache:{revision:null,checkedAt:null,activityCurrent:false},coding:null}
}
