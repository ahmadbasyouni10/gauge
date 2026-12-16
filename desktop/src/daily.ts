import { days } from './explore-data.js'
import { esc } from './format.js'
import { preference, savePreference } from './preferences.js'

const sources = {
  index: {daily:'indexDaily',attempt:'indexAttempt',label:'Check GitHub daily when I open Explore',list:'the GitHub index'},
  trending: {daily:'hubDaily',attempt:'hubAttempt',label:'Refresh trending daily on open',list:'trending models on Hugging Face'},
  recent: {daily:'hubRecentDaily',attempt:'hubRecentAttempt',label:'Refresh new listings daily on open',list:'new listings on Hugging Face'},
} as const
type Source = keyof typeof sources
const notes = new Map<Source,string>()

export const enabled = (source: Source) => preference(sources[source].daily)==='yes'

export function dailyControl(source: Source) {
  const notice = notes.get(source)
  return `<label class="check"><input type="checkbox" name="daily" data-daily="${source}" ${enabled(source)?'checked':''}>${sources[source].label}</label>
    <p role="status" data-preference ${notice?'':'hidden'}>${esc(notice ?? '')}</p>`
}

function notify(source: Source, text: string, dialog?: HTMLDialogElement) {
  if (text) notes.set(source,text)
  else notes.delete(source)
  const status = dialog?.querySelector<HTMLElement>('[data-preference]')
  if (!status) return
  status.hidden = !text
  status.textContent = text
}

export function changeDaily(source: Source, input: HTMLInputElement, dialog: HTMLDialogElement) {
  const key = sources[source].daily
  let message = ''
  if (!savePreference(key,input.checked?'yes':'no')) {
    message = `Gauge couldn’t save your preference for ${sources[source].list}. Daily checks are off in this window.`
    if (input.checked) {
      input.checked = false
      savePreference(key,'no')
    } else {
      message += ' Check the setting next time you open Gauge.'
    }
  }
  notify(source,message,dialog)
  if (message) dialog.querySelector('[data-preference]')?.scrollIntoView({block:'nearest'})
}

// Persist a slot before a request, including attempts that may never finish.
// A full or read-only profile must not generate a new request on every open.
export function beginDaily(source: Source, checkedAt?: number|null, dialog?: HTMLDialogElement) {
  if (!enabled(source)) return false
  const now = Date.now()
  const valid = (at:number) => Number.isSafeInteger(at) && at<=now+600_000 ? at : 0
  const attempted = valid(Number(preference(sources[source].attempt)))
  if (now-Math.max(attempted,valid(checkedAt??0))<days) return false
  const recorded = markAttempt(source)
  notify(source,recorded ? '' : 'Daily checks paused. Gauge couldn’t save the check time. You can still check manually.',dialog)
  return recorded
}

export function markAttempt(source: Source) {
  return savePreference(sources[source].attempt,String(Date.now()))
}
