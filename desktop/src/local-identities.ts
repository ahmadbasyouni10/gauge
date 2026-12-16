import { time } from './format.js'
import type { Run } from './types.js'

// These are the fields shared by a history row and the private report picker.
// Keep the usual minute unless the same test on the same file needs more.
export function testTimes(runs: Run[]) {
  const groups = new Map<string, number[]>()
  const labels = runs.map((r,i) => {
    const stamp = time(r.at)
    const key = JSON.stringify([r.title, r.quant, r.checkLevel ?? r.method, stamp])
    const group = groups.get(key)
    if (group) group.push(i)
    else groups.set(key,[i])
    return {stamp, repeated:false}
  })
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const dates = group.map(i => new Date(runs[i]!.at))
    // The same local minute can occur twice when clocks go back.
    const zone = new Set(dates.map(d => d.getTimezoneOffset())).size > 1
    const seconds = dates.map(d => Math.floor(d.getTime()/1000))
    const millis = new Set(seconds).size < group.length
    const clock = new Intl.DateTimeFormat('en-GB', {
      hour:'2-digit', minute:'2-digit', second:'2-digit',
      fractionalSecondDigits:millis ? 3 : undefined, timeZoneName:zone ? 'shortOffset' : undefined,
    })
    const tied = new Set(dates.map(d => d.getTime())).size < group.length
    group.forEach((i,n) => {
      const date = dates[n]!
      const stamp = Number.isFinite(date.getTime()) ?
        `${date.toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})} · ${clock.format(date)}` : 'Date missing'
      labels[i] = {stamp:stamp + (tied ? ` · ${n+1} of ${group.length}` : ''), repeated:true}
    })
  }
  return labels
}

// Reconstruct only the native local key. Never turn a legacy record's
// arbitrary lookup string into text to paste into a terminal.
export function localTestId(run: Run) {
  if (run.method !== 'llama-server · writing v1' ||
      !Number.isSafeInteger(run.at) || run.at <= 0 || !Number.isFinite(new Date(run.at).getTime()) ||
      !/^[a-f0-9]{64}(?:\.[a-f0-9]{64})*$/.test(run.identity)) return
  const id = `local-${run.at}-${run.identity.slice(0,12)}`
  if (run.id === id) return id
}
