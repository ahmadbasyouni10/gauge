import { createHash } from 'node:crypto'
import { check, github, Problem, project } from './network.mjs'
import { count, sha } from './signals.mjs'
import { activityLimit, marker, stateLimit, validateActivity, validateState, wire } from './history.mjs'
import { delivered, message, normalizedBody, pendingReview, verifyListing } from './delivery.mjs'

const branch = 'heads/gauge-activity'
const main = 'heads/main'
const title = 'Review catalog sources'
const limits = new Map([['activity.json', activityLimit], ['state.json', stateLimit]])

export function authorize(env) {
  check(env.GITHUB_ACTIONS === 'true' && env.GITHUB_SERVER_URL === 'https://github.com' &&
    env.GITHUB_API_URL === 'https://api.github.com' &&
    env.GITHUB_REPOSITORY?.toLowerCase() === project &&
    env.GITHUB_REPOSITORY_OWNER?.toLowerCase() === project.split('/')[0] &&
    env.GITHUB_REF === 'refs/heads/main' && sha(env.GITHUB_SHA) &&
    env.GITHUB_WORKFLOW_REF?.toLowerCase() === project + '/.github/workflows/providers.yml@refs/heads/main' &&
    ['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) &&
    ['success', 'failure'].includes(env.GAUGE_PROVIDER_CHECK) && env.GITHUB_TOKEN,
    'Publishing requires the main catalog workflow in the Gauge repository')
}

function commitID(ref, expected = branch) {
  check(ref?.ref === 'refs/' + expected && ref.object?.type === 'commit' && sha(ref.object.sha),
    'Unexpected Git reference')
  return ref.object.sha
}

async function head(own) {
  try {
    return commitID(await own('git/ref/' + branch))
  } catch (error) {
    if (error.status === 404) return null
    throw error
  }
}

const blobID = (bytes) => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')

async function readFile(own, entry) {
  const data = await own('git/blobs/' + entry.sha)
  check(data?.sha === entry.sha && data.size === entry.size && data.encoding === 'base64' &&
    typeof data.content === 'string', 'Invalid Git blob')
  const bytes = Buffer.from(data.content, 'base64')
  check(bytes.length === data.size && blobID(bytes) === entry.sha, 'Incorrect Git blob contents')
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Problem('Invalid activity branch JSON')
  }
}

// Read only the exact observed commit. A missing file on an existing branch is not a new history.
export async function readBranch(own) {
  const parent = await head(own)
  if (!parent) return { parent }
  const commit = await own('git/commits/' + parent)
  check(commit?.sha === parent && sha(commit.tree?.sha), 'Invalid activity commit')
  const tree = await own('git/trees/' + commit.tree.sha)
  check(tree?.sha === commit.tree.sha && tree.truncated === false &&
    Array.isArray(tree.tree) && tree.tree.length <= 2, 'Unexpected activity tree')
  const files = {}
  for (const entry of tree.tree) {
    check(limits.has(entry?.path) && !Object.hasOwn(files, entry.path) &&
      entry.type === 'blob' && entry.mode === '100644' && sha(entry.sha) &&
      count(entry.size) && entry.size > 0 && entry.size <= limits.get(entry.path),
      'Unexpected activity file')
    files[entry.path] = entry
  }
  check(files['activity.json'], 'Missing activity history')
  check(files['state.json'], 'Missing source history')
  const activity = await readFile(own, files['activity.json'])
  validateActivity(activity)
  const state = await readFile(own, files['state.json'])
  validateState(state)
  return { parent, files, activity, state }
}

function verified(issue, number) {
  check(!issue?.pull_request && issue?.user?.login === 'github-actions[bot]' && issue.user.type === 'Bot' &&
    typeof issue.body === 'string' && issue.body.startsWith(marker) && issue.title === title &&
    count(issue.number) && issue.number > 0 && (!number || issue.number === number) &&
    issue.repository_url?.toLowerCase() === github + project &&
    ['open', 'closed'].includes(issue.state), 'Ambiguous catalog review issue')
  return issue
}

export async function findIssue(own, previous = {}, order = '') {
  const { state } = previous
  const number = state?.delivery?.issue
  let found
  for (let page = 1; page <= 5; page++) {
    const list = await own('issues?state=all&creator=github-actions%5Bbot%5D&per_page=20' + order + '&page=' + page)
    check(Array.isArray(list) && list.length <= 20, 'Invalid issue list')
    for (const issue of list) {
      if (issue?.pull_request || issue?.user?.login !== 'github-actions[bot]' ||
        issue.user.type !== 'Bot') continue
      const marked = typeof issue.body === 'string' && issue.body.startsWith(marker)
      if (!marked && issue.title !== title) continue
      check(!found, 'Ambiguous catalog review issue')
      found = verified(issue, number)
    }
    if (list.length < 20) {
      // A stale closed listing must never acknowledge a newer open review.
      if (!state) return found
      if (!found && (!number || pendingReview(state))) return
      const id = found?.number ?? number
      const issue = verified(await own('issues/' + id), id)
      if (found) verifyListing(previous, found, issue)
      return issue
    }
  }
  throw new Problem('Unable to rule out a duplicate review issue')
}

async function notify(own, issue, { active, body }) {
  const state = active ? 'open' : 'closed'
  if (!active && issue?.state !== 'open') return issue
  if (issue?.state === state && normalizedBody(issue) === body) return issue
  const result = issue
    ? await own('issues/' + issue.number, 'PATCH', { body, state })
    : await own('issues', 'POST', { title, body })
  verified(result, issue?.number)
  check(result.state === state && normalizedBody(result) === body, 'Issue update not confirmed')
  return result
}

async function checkHeads(own, parent, source) {
  check(await head(own) === parent, 'Activity history changed during this check')
  // Reruns keep their original checkout. A stale catalog could erase newer watches and close the issue.
  check(commitID(await own('git/ref/' + main), main) === source, 'Catalog check no longer matches main')
}

export async function publish(own, previous, issue, activity, notice, source, quota = {}) {
  if (activity) validateActivity(activity)
  validateState(notice.state)
  const changesBase = previous.state && wire(previous.state) !== wire(notice.state)
  if (!issue && (changesBase || (notice.active && (quota.github ?? Infinity) >= 9))) {
    // The first POST may have succeeded without a reply. Before creating
    // another issue or changing its recovery base, check a second list order.
    check(!await findIssue(own, previous, '&direction=asc'), 'A catalog review appeared during this check')
  }
  await checkHeads(own, previous.parent, source)
  const current = await notify(own, issue, { active: notice.active, body: message(previous, issue, notice) })
  if (!activity) return
  // Two blobs, a tree, a commit and a ref update take five Git requests.
  const saveReceipt = activity !== previous.activity && (quota.github ?? Infinity) >= 5
  return commitHistory(own, previous, activity, delivered(previous, current, notice, saveReceipt))
}

export async function publishCounts(own, previous, activity, source) {
  check(previous.parent && previous.files?.['state.json'], 'Missing source history')
  validateActivity(activity)
  await checkHeads(own, previous.parent, source)
  return commitHistory(own, previous, activity)
}

async function commitHistory(own, { parent, files }, activity, state) {
  const tree = []
  let changed = false
  for (const [path, data] of [['activity.json', activity], ['state.json', state]]) {
    // Reuse the exact validated blob. Never acknowledge a change that could not be reported.
    if (data === undefined) {
      tree.push({ path, mode: '100644', type: 'blob', sha: files[path].sha })
      continue
    }
    const content = wire(data)
    const id = blobID(Buffer.from(content))
    if (files?.[path]?.sha !== id) {
      const uploaded = await own('git/blobs', 'POST', { content, encoding: 'utf-8' })
      check(uploaded?.sha === id, 'Git blob was not stored correctly')
      changed = true
    }
    tree.push({ path, mode: '100644', type: 'blob', sha: id })
  }
  if (!changed) return
  const created = await own('git/trees', 'POST', { tree })
  check(sha(created?.sha), 'Invalid new tree')
  const commit = await own('git/commits', 'POST', {
    message: 'Update catalog observations', tree: created.sha, parents: parent ? [parent] : [],
  })
  check(sha(commit?.sha), 'Invalid new commit')
  const updated = parent
    ? await own('git/refs/' + branch, 'PATCH', { sha: commit.sha, force: false })
    : await own('git/refs', 'POST', { ref: 'refs/' + branch, sha: commit.sha })
  check(commitID(updated) === commit.sha, 'Activity update not confirmed')
  return commit.sha
}
