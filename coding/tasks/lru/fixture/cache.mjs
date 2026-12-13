export function createCache(capacity) {
  const items = new Map()
  return {
    get(key) {
      if (!items.has(key)) return undefined
      const value = items.get(key)
      items.delete(key)
      items.set(key, value)
      return value
    },
    set(key, value) {
      items.delete(key)
      items.set(key, value)
      if (items.size > capacity) items.delete(items.keys().next().value)
    },
  }
}
