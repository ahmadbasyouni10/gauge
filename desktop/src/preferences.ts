import { tests } from './prediction.js'
import type { Level, Priority } from './types.js'

type Key = 'theme' | 'level' | 'chatDepth' | 'priority' | 'reserve' | 'hubDaily' | 'hubAttempt'
  | 'hubRecentDaily' | 'hubRecentAttempt'

// The webview can deny access to localStorage itself or allow reads but reject writes.
// Keep this window's choices ahead of any older saved values.
const current = new Map<Key, string>()

export function preference(key: Key): string | null {
  try { return current.get(key) ?? localStorage.getItem(key) }
  catch { return null }
}

export function savePreference(key: Key, value: string) {
  current.set(key, value)
  try {
    if ((key==='hubDaily' || key==='hubRecentDaily') && value==='no') localStorage.removeItem(key)
    else localStorage.setItem(key, value)
    return true
  } catch { return false }
}

export function savedLevel(): Level {
  const level = preference('level')
  return level && Object.hasOwn(tests, level) ? level as Level : 'quick'
}

export function savedPriority(): Priority {
  const priority = preference('priority')
  return priority === 'speed' || priority === 'quality' || priority === 'quiet' ? priority : 'balanced'
}
