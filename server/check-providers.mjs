import { discoverFeed } from './feeds.mjs'
import { checkRevisions } from './revisions.mjs'

// Opt-in live check. The test suite uses local fixtures and works offline.
for (const kind of ['models', 'harnesses', 'runtimes']) {
  const page = await discoverFeed({ kind, sort: 'popular' })
  if (page.warning || !page.items.length) {
    console.error(kind, page.warning ?? 'No compatible rows. Check provider fields and filters.')
    process.exitCode = 1
    continue
  }
  const result = await checkRevisions({ items: [{ kind, id: page.items[0].id }] })
  const first = result.items[0]
  if (first.error) {
    console.error(kind, first.error)
    process.exitCode = 1
    continue
  }
  console.log(kind, page.items.length, 'matches, metadata check passed')
}
