import { importedSpeed } from './explore-data.js'
import { esc, rate, testDevice, time } from './format.js'
import type { Run } from './types.js'

const steps = [1,2,5,10,20,50,100,200,500,1000,2000]
const needed = 15

/** This speed among the latest one from every other setup tested on the same device. */
export function speedStrip(run: Run, history: Run[]): string {
  const latest = new Map<string,Run>()
  for (const r of [...history].sort((a,b) => a.at-b.at)) {
    if (r.id === run.id || r.decode <= 0 || r.identity === run.identity || importedSpeed(r) || testDevice(r) !== testDevice(run)) continue
    latest.set(r.identity,r)
  }
  const others = [...latest.values()]
  if (others.length < 2 || run.decode <= 0) return ''
  const speeds = [...others.map(r => r.decode),run.decode,needed]
  const low = Math.log(Math.min(...speeds)*.8), high = Math.log(Math.max(...speeds)*1.2)
  const at = (speed: number) => (100*(Math.log(speed)-low)/(high-low)).toFixed(2)+'%'
  const slower = others.filter(r => r.decode < run.decode).length
  return `<div class="strip">
    <p>${slower === others.length ? `The fastest of ${others.length+1} files` : slower ? `Faster than ${slower} of ${others.length} other files` : `The slowest of ${others.length+1} files`} tested on this ${esc(testDevice(run))}</p>
    <div class="strip-line" aria-hidden="true">
      <span class="strip-need" style="left:${at(needed)}" data-tip="Cooking needs at least 15 tokens/s"></span>
      ${others.map(r => `<i style="left:${at(r.decode)}" data-tip="${esc(r.title)} ${esc(r.quant)} · ${rate(r.decode)} tokens/s · ${time(r.at,true)}"></i>`).join('')}
      <b style="left:${at(run.decode)}"></b>
    </div>
    <div class="strip-scale" aria-hidden="true">${steps.filter(s => Math.log(s) > low && Math.log(s) < high).map(s => `<span style="left:${at(s)}">${s}</span>`).join('')}</div>
  </div>`
}
