export function createCache(capacity, now = Date.now) {
  const items = new Map()
  return {
    get(key) {
      const entry = items.get(key)
      if (!entry) return undefined
      items.delete(key)
      if (entry.until <= now()) return undefined
      items.set(key, entry)
      return entry.value
    },
    set(key, value, ttlMs = Infinity) {
      items.delete(key)
      if (!capacity || !ttlMs) return
      const time = now()
      if (items.size === capacity) {
        for (const [id, entry] of items) {
          if (entry.until <= time) items.delete(id)
        }
        if (items.size === capacity) items.delete(items.keys().next().value)
      }
      items.set(key, { value, until: time + ttlMs })
    },
  }
}
