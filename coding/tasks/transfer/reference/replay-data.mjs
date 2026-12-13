const count = (n) => Number.isSafeInteger(n) && n >= 0
const ms = (n) => Number.isFinite(n) && n >= 0

// Alpha and Beta diverge at the first word. Allow a short shared chat-template header.
const headerLimit = 32
export function trialStatus(r) {
  if (
    ![r.seedTokens, r.seedCache, r.promptTokens, r.cacheTokens, r.decodeTokens].every(count) ||
    ![r.prefillMs, r.decodeMs, r.wallMs].every(ms) ||
    !r.seedTokens ||
    !r.promptTokens
  )
    return 'unverified'
  if (
    r.seedCache ||
    (!r.cache && r.cacheTokens) ||
    r.cacheTokens > r.seedTokens ||
    (r.system === 'changed' && r.cacheTokens > headerLimit)
  )
    return 'contaminated'
  return 'measured'
}

export function comparablePair(on, off) {
  return (
    [on, off].every((r) => r.status === 'measured' && trialStatus(r) === 'measured') &&
    on.seedTokens === off.seedTokens &&
    on.cacheTokens + on.promptTokens === off.promptTokens
  )
}
