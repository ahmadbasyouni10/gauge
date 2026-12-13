const count = (n) => Number.isSafeInteger(n) && n >= 0
const ms = (n) => Number.isFinite(n) && n >= 0

export function trialStatus(r) {
  if (
    ![r.seedCache, r.promptTokens, r.cacheTokens, r.decodeTokens].every(count) ||
    ![r.prefillMs, r.decodeMs, r.wallMs].every(ms) ||
    !r.promptTokens
  )
    return 'unverified'
  if (r.seedCache || (!r.cache && r.cacheTokens)) return 'contaminated'
  return 'measured'
}

export function comparablePair(on, off) {
  return (
    [on, off].every((r) => r.status === 'measured') &&
    on.cacheTokens + on.promptTokens === off.promptTokens
  )
}
