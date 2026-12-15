import { setTimeout as delay } from 'node:timers/promises'
import { discoverFeed } from './feeds.mjs'
import { providerSession } from './provider-session.mjs'
import { checkRevisions } from './revisions.mjs'

export async function checkProviders(args, env, pause = delay) {
  if (args.length && (args.length !== 1 || args[0] !== '--use-github-token')) {
    console.error('Expected no arguments or --use-github-token.')
    return 1
  }
  const token = args.length ? env.GITHUB_TOKEN : undefined
  if (args.length && !token) {
    console.error('The requested GitHub token is missing.')
    return 1
  }
  function send(url, options) {
    if (!token || url.origin !== 'https://api.github.com') return fetch(url, options)
    return fetch(url, {
      ...options,
      redirect: 'error',
      headers: { ...options.headers, Authorization: 'Bearer ' + token },
    })
  }
  const feeds = providerSession(send)
  const revisions = providerSession(send)
  let retried = false
  let status = 0
  for (const kind of ['models', 'harnesses', 'runtimes']) {
    const search = () => discoverFeed({ kind, sort: 'popular' }, { session: feeds })
    let page = await search()
    // Respect the provider's reset time. Wait at most once across both GitHub searches.
    if (token && !retried && page.source === 'GitHub' && page.retryAt) {
      const wait = Date.parse(page.retryAt) - Date.now()
      if (wait <= 60_000) {
        retried = true
        await pause(Math.max(0, wait) + 1000)
        page = await search()
      }
    }
    if (page.warning || !page.items.length) {
      console.error(kind, page.warning ?? 'No compatible rows. Check provider fields and filters.')
      status = 1
      continue
    }
    const items = [{ kind, id: page.items[0].id }]
    const result = await checkRevisions({ items }, { session: revisions })
    const first = result.items[0]
    if (first.error) {
      console.error(kind, first.error)
      status = 1
      continue
    }
    console.log(kind, page.items.length, 'matches, metadata check passed')
  }
  return status
}

if (import.meta.main) process.exitCode = await checkProviders(process.argv.slice(2), process.env)
