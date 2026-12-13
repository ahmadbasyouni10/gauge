export function mergeBusy(ranges) {
  const merged = []
  for (const range of ranges.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1)
    if (last && range[0] < last[1]) {
      last[1] = range[1]
    } else {
      merged.push(range)
    }
  }
  return merged
}
