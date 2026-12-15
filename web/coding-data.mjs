export function median(values) {
  const v = values.filter(Number.isFinite).toSorted((a, b) => a - b)
  if (!v.length) return null
  return (v[Math.floor((v.length - 1) / 2)] + v[Math.floor(v.length / 2)]) / 2
}
const sum = (rows, key) => rows.reduce((n, r) => n + r[key], 0)
export function score(row, task) {
  const complete = row.status === 'complete'
  const earned = (type) =>
    complete ? task.tests[type].filter((_, i) => row[type][i] === true).length : 0
  const visible = earned('public'),
    held = earned('hidden')
  const total = task.tests.public.length + task.tests.hidden.length
  return {
    ...row,
    visible,
    held,
    total,
    earned: visible + held,
    solved: complete && visible + held === total && Object.keys(row.edits).length > 0,
    output: sum(row.calls, 'output'),
    input: sum(row.calls, 'input'),
    cached: sum(row.calls, 'cached'),
  }
}
const safeKey = (s) =>
  typeof s === 'string' &&
  /^[a-z0-9][a-z0-9_-]{0,35}$/.test(s) &&
  !['constructor', 'prototype'].includes(s)
const positive = (n) => Number.isSafeInteger(n) && n > 0
const count = (n) => Number.isSafeInteger(n) && n >= 0
const duration = (n) => Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER
const limitText = (s, max = 500) => typeof s === 'string' && s.length > 0 && s.length <= max

// A timed-out request consumed a slot but never returned final usage.
// It appears separately so every entry in calls still has real counters.
export function validInterruption({ status, calls, wallMs, interruptedMs }, policy) {
  const deadline = policy.seconds * 1000
  return (
    status === 'timeout' &&
    count(wallMs) &&
    wallMs >= deadline &&
    wallMs <= deadline + 60000 &&
    positive(interruptedMs) &&
    interruptedMs <= wallMs &&
    calls.length < policy.calls &&
    sum(calls, 'output') < policy.tokens &&
    sum(calls, 'ms') + interruptedMs <= wallMs + Math.ceil((calls.length + 1) / 2)
  )
}

export function validateTrials(report) {
  const check = (ok, msg) => {
    if (!ok) throw Error(msg || 'Incomplete Gauge coding report.')
  }
  check(report?.schema === 'gauge.coding.v1', 'Choose a Gauge coding report JSON.')
  const { tasks, models, clients, attempts, policy } = report
  check(
    [tasks, models, clients, attempts].every((x) => Array.isArray(x) && x.length) &&
      tasks.length <= 80 &&
      models.length <= 12 &&
      clients.length <= 10 &&
      attempts.length <= 2000,
  )
  check(
    positive(policy?.tokens) &&
      positive(policy?.seconds) &&
      positive(policy?.calls) &&
      positive(report.rounds) &&
      report.rounds <= 100,
  )
  for (const set of [tasks, models, clients]) {
    check(new Set(set.map((t) => t.id)).size === set.length, 'Duplicate item in the manifest.')
    for (const item of set) check(safeKey(item.id) && limitText(item.title, 100))
  }
  for (const task of tasks) {
    check(
      task.id !== 'all' &&
        limitText(task.prompt, 8000) &&
        limitText(task.kind, 80) &&
        limitText(task.fingerprint, 80),
    )
    for (const type of ['public', 'hidden'])
      check(
        Array.isArray(task.tests?.[type]) &&
          task.tests[type].length > 0 &&
          task.tests[type].every((s) => limitText(s)),
      )
    check(
      Object.entries(task.before).length > 0 &&
        Object.entries(task.before).every(
          ([name, src]) =>
            /^[\w.-]{1,100}$/.test(name) && typeof src === 'string' && src.length <= 65536,
        ),
    )
  }
  const seen = new Set()
  for (const row of attempts) {
    const task = tasks.find((t) => t.id === row.taskId)
    check(
      task && task.fingerprint === row.fingerprint,
      'Task versions differ. Start a separate report.',
    )
    check(models.some((m) => m.id === row.model) && clients.some((c) => c.id === row.client))
    check(
      positive(row.round) &&
        row.round <= report.rounds &&
        count(row.wallMs) &&
        limitText(row.status, 100),
    )
    const id = JSON.stringify([row.model, row.client, row.taskId, row.round])
    check(!seen.has(id), 'Duplicate attempt in report.')
    seen.add(id)
    for (const type of ['public', 'hidden'])
      check(
        Array.isArray(row[type]) &&
          row[type].length === task.tests[type].length &&
          row[type].every((v) => v === true || v === false || v === null),
      )
    check(
      Object.entries(row.edits).every(
        ([file, text]) =>
          Object.hasOwn(task.before, file) &&
          typeof text === 'string' &&
          text.length <= 65536 &&
          text !== task.before[file],
      ),
    )
    check(
      Array.isArray(row.calls) &&
        row.calls.length <= policy.calls &&
        sum(row.calls, 'output') <= policy.tokens,
    )
    for (const call of row.calls)
      check(
        count(call.ms) &&
          (call.readMs == null || duration(call.readMs)) &&
          (call.writeMs == null || duration(call.writeMs)) &&
          count(call.input) &&
          count(call.output) &&
          count(call.cached) &&
          call.cached <= call.input &&
          Array.isArray(call.tools) &&
          call.tools.every((t) => limitText(t, 80)),
      )
    if (row.calls.length) check(row.calls[0].cached === 0, 'First prompt was not cold.')
    if (row.interruptedMs !== undefined || !row.calls.length)
      check(
        validInterruption(row, policy) &&
          !Object.keys(row.edits).length &&
          [...row.public, ...row.hidden].every((v) => v === null),
        'Invalid interrupted request.',
      )
    if (row.reviewAt != null || report.reviewPrompt != null) {
      check(limitText(report.reviewPrompt, 2000), 'Missing review instructions.')
      if (row.client === 'review') {
        const draft = attempts.find(
          (a) =>
            a.client === 'aider' &&
            a.taskId === row.taskId &&
            a.model === row.model &&
            a.round === row.round,
        )
        check(
          positive(row.reviewAt) &&
            draft?.status === 'complete' &&
            draft.calls.length === row.reviewAt &&
            row.calls[row.reviewAt]?.cached === 0 &&
            row.wallMs >= draft.wallMs &&
            draft.calls.every((call, i) =>
              ['input', 'output', 'ms', 'cached'].every((k) => call[k] === row.calls[i][k]),
            ),
          'Review must start cold and include the matching draft cost.',
        )
      } else check(row.client === 'aider' && row.reviewAt == null, 'Unexpected review pairing.')
    }
    if (row.status === 'complete') {
      check(row.calls.length > 0, 'A complete attempt needs at least one request.')
      check(row.wallMs <= policy.seconds * 1000, 'A complete attempt exceeded its time budget.')
    }
  }
  return report
}
export function summarize(report, taskId = 'all', round = 0) {
  const tasks = report.tasks.filter((t) => taskId === 'all' || t.id === taskId)
  const expected = tasks.length * (round ? 1 : report.rounds)
  const rows = report.models.flatMap((model) =>
    report.clients.map((client) => {
      const attempts = report.attempts
        .filter(
          (r) =>
            r.model === model.id &&
            r.client === client.id &&
            (!round || r.round === round) &&
            (taskId === 'all' || r.taskId === taskId),
        )
        .map((r) =>
          score(
            r,
            tasks.find((t) => t.id === r.taskId),
          ),
        )
      const solved = attempts.filter((r) => r.solved)
      return {
        model,
        client,
        attempts,
        expected,
        complete: attempts.length === expected,
        solved: solved.length,
        reliable: tasks.filter((t) => {
          const a = attempts.filter((r) => r.taskId === t.id)
          return a.length === (round ? 1 : report.rounds) && a.every((r) => r.solved)
        }).length,
        checks: sum(attempts, 'earned'),
        total: sum(attempts, 'total'),
        held: sum(attempts, 'held'),
        medianMs: median(attempts.map((r) => r.wallMs)),
        medianSuccess: median(solved.map((r) => r.wallMs)),
        output: sum(attempts, 'output'),
        wall: sum(attempts, 'wallMs'),
      }
    }),
  )
  if (rows.every((r) => r.complete))
    rows.sort(
      (a, b) =>
        b.solved - a.solved || b.reliable - a.reliable || b.held - a.held || a.medianMs - b.medianMs,
    )
  return rows
}

export function withinBudget(rows, seconds) {
  return rows.map((row) => ({
    ...row,
    onTime: row.attempts.filter((r) => r.solved && r.wallMs <= seconds * 1000).length,
  }))
}

export function reviewEffects(rows) {
  const drafts = rows.find((row) => row.client.id === 'aider')?.attempts ?? []
  const reviews = rows.find((row) => row.client.id === 'review')?.attempts ?? []
  const pairs = []
  for (const review of reviews) {
    const draft = drafts.find(
      (a) => a.model === review.model && a.taskId === review.taskId && a.round === review.round,
    )
    if (draft) pairs.push({ draft, review })
  }
  return {
    pairs,
    repaired: pairs.filter(({ draft, review }) => !draft.solved && review.solved).length,
    lost: pairs.filter(({ draft, review }) => draft.solved && !review.solved).length,
    extraMs: median(pairs.map(({ draft, review }) => review.wallMs - draft.wallMs)),
  }
}

export function workload(row) {
  const calls = row.attempts.flatMap((a) => a.calls)
  const input = sum(calls, 'input')
  const cached = sum(calls, 'cached')
  const timed =
    row.attempts.length > 0 &&
    row.attempts.every(
      (a) =>
        a.interruptedMs === undefined &&
        a.calls.length &&
        a.calls.every((c) => duration(c.readMs) && duration(c.writeMs)) &&
        sum(a.calls, 'readMs') + sum(a.calls, 'writeMs') <= a.wallMs,
    )
  const read = sum(calls, 'readMs')
  const write = sum(calls, 'writeMs')
  return {
    requests: calls.length,
    input,
    cached,
    fresh: input - cached,
    timed: timed ? { read, write, other: Math.max(0, row.wall - read - write) } : null,
    perSolve: row.solved ? row.wall / row.solved : null,
    limits: row.attempts.filter((r) => ['budget', 'truncated', 'timeout'].includes(r.status)).length,
  }
}
