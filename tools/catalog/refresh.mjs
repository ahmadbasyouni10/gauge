import { readFileSync } from 'node:fs'
import { activityLimit, review, sample, wire } from './history.mjs'
import { check, github, IssueUnavailable, Problem, transport } from './network.mjs'
import { authorize, findIssue, publish, publishCounts, readBranch } from './publish.mjs'
import { collect } from './signals.mjs'
import { reconcile } from './delivery.mjs'

function catalog() {
  function read(name) {
    return JSON.parse(readFileSync(new URL('../../native/data/' + name + '.json', import.meta.url)))
  }
  return { models: read('models').models, families: read('families').families, tools: read('directory').tools }
}

export async function refresh(data, {
  mode = '--dry', env = {}, send, pause, now = () => new Date().toISOString(), log = console.log,
} = {}) {
  check(mode === '--dry' || mode === '--publish', 'Expected --dry or --publish')
  const write = mode === '--publish'
  const authenticated = write || (env.GITHUB_ACTIONS === 'true' && env.GITHUB_TOKEN)
  if (authenticated) authorize(env)
  const token = authenticated ? env.GITHUB_TOKEN : undefined
  const session = { send, pause, token, limited: new Set(), quota: {} }
  const { own } = transport({ ...session, publish: write, deadline: 10 * 60_000 })
  const previous = await readBranch(own)
  let issue, failure, saved
  try {
    issue = await findIssue(own, previous)
    saved = reconcile(previous, issue)
  } catch (error) {
    if (!(error instanceof IssueUnavailable) || !write || !previous.parent) throw error
    failure = error
  }
  const start = now()
  // Recover before scanning. This keeps the last confirmed release date and
  // leaves the daily discovery allowance for repositories nobody has seen.
  const state = saved?.state ?? previous.state
  const report = await collect(data, transport({ ...session, reserve: 25 }), { state, start })
  const asOf = now()
  const { stats, likes, stars, candidates, issues } = report
  if (env.GAUGE_PROVIDER_CHECK === 'failure') issues.push('Public dashboard provider check failed')
  const crossedDay = start.slice(0, 10) !== asOf.slice(0, 10)
  if (crossedDay) issues.push('Skipped the sample because the check crossed UTC midnight')
  let activity = previous.activity
  if (!crossedDay) activity = sample(previous.activity, report, asOf)
  const bytes = activity ? Buffer.byteLength(wire(activity)) : 0
  if (bytes > activityLimit * 0.8) issues.push('Activity history is approaching the 768 KiB limit')

  log(write ? 'Catalog check' : 'Dry run. No writes.')
  log('Coverage ' + JSON.stringify(stats))
  log('Counts ' + Object.keys(likes).length + ' like totals and ' + Object.keys(stars).length +
    ' star totals observed by ' + asOf)
  log('History ' + (activity?.days.length ?? 0) + ' UTC days, ' + bytes + ' bytes')
  for (const id of candidates) log('Candidate ' + id + ' at ' + report.candidateRevisions[id])
  for (const reason of issues) log('Check failed — ' + reason)
  check(!session.limited.has(new URL(github).host), 'Rate limited')
  try {
    if (failure) throw failure
    const notice = review(state, report, saved.open)
    for (const change of notice.changed) log('Review — ' + change)
    if (write) {
      const commit = await publish(own, previous, issue, activity, notice, env.GITHUB_SHA, session.quota)
      log(commit ? 'Updated gauge-activity at ' + commit : 'Activity history unchanged')
    }
    return { report, activity, notice }
  } catch (error) {
    if (write && previous.parent && activity !== previous.activity && error instanceof IssueUnavailable) {
      log(error.message + '. Keeping the previous review state.')
      const commit = await publishCounts(own, previous, activity, env.GITHUB_SHA)
      if (commit) log('Updated observations only at ' + commit)
    }
    throw error
  }
}

if (import.meta.main) {
  try {
    check(process.argv.length <= 3, 'Use --dry or --publish')
    const { report } = await refresh(catalog(), { mode: process.argv[2], env: process.env })
    if (report.issues.length) process.exitCode = 1
  } catch (error) {
    console.error(error instanceof Problem ? error.message : 'Could not verify the catalog or activity history.')
    process.exitCode = 1
  }
}
