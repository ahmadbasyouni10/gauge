export function mergeRows(rows) {
  const latest = new Map()
  for (const row of rows) {
    const old = latest.get(row.id)
    if (!old || old.revision <= row.revision) latest.set(row.id, row)
  }
  return [...latest.values()]
}
