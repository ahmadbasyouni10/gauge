import { mergeRows } from './merge.mjs'

async function readPage(fetchPage, cursor) {
  try {
    return await fetchPage(cursor)
  } catch (error) {
    if (error?.retryable !== true) throw error
    return fetchPage(cursor)
  }
}

export async function syncFeed(fetchPage) {
  const visited = new Set()
  const rows = []
  let cursor = null
  do {
    if (visited.has(cursor)) throw new Error('Cursor cycle')
    visited.add(cursor)
    const page = await readPage(fetchPage, cursor)
    for (const row of page.rows) rows.push(row)
    cursor = page.next
  } while (cursor !== null)
  return mergeRows(rows)
}
