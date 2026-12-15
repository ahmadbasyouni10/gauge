// A live check must never share cached responses, in-flight work or limits with the dashboard.
export function providerSession(send) {
  return { send, cache: new Map(), pending: new Map(), cooldown: new Map() }
}
