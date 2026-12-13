import { mergeRows } from './merge.mjs'

export async function syncFeed(fetchPage) {
  const page = await fetchPage(null)
  return mergeRows(page.rows)
}
