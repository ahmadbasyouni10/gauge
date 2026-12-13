export default {
  "hardware": "RTX 3060 · 12 GiB VRAM · 32 GB RAM",
  "environment": "Windows + WSL2",
  "engine": "llama.cpp 1.1.1-dev (build 13171, commit 88405c1af)",
  "arguments": [
    "-fa",
    "on",
    "-ctk",
    "q8_0",
    "-ctv",
    "q8_0",
    "-c",
    "16384",
    "-np",
    "1",
    "--cache-ram",
    "0",
    "--offline",
    "--reasoning",
    "off",
    "--no-agent"
  ],
  "rounds": 2,
  "tasks": [
    {
      "id": "intervals",
      "title": "Fix timeline merging",
      "kind": "Bug fix",
      "description": "Repair a calendar’s timeline union without changing the source meetings.",
      "tags": [
        "JavaScript",
        "Intervals",
        "Immutability"
      ],
      "prompt": "Fix mergeBusy in ranges.mjs. It receives unsorted [start, end) pairs of integer timestamps with start < end. Return the union as sorted pairs. Merge overlaps and touching ranges, including chains and nested ranges. Do not mutate the input or reuse input pairs in the result. Keep the existing API. The public tests are in public.mjs.",
      "editable": [
        "ranges.mjs"
      ],
      "before": {
        "ranges.mjs": "export function mergeBusy(ranges) {\n  const merged = []\n  for (const range of ranges.sort((a, b) => a[0] - b[0])) {\n    const last = merged.at(-1)\n    if (last && range[0] < last[1]) {\n      last[1] = range[1]\n    } else {\n      merged.push(range)\n    }\n  }\n  return merged\n}\n"
      },
      "tests": {
        "public": [
          "combines an overlap but preserves a gap",
          "back-to-back meetings occupy one continuous block",
          "a shorter meeting cannot shrink a longer one"
        ],
        "hidden": [
          "an empty day stays empty",
          "nested and adjacent meetings bridge a chain across zero",
          "identical starts and repeated meetings preserve the furthest end",
          "frozen input works even when unsorted",
          "disjoint output pairs can be changed independently of the source"
        ]
      },
      "fingerprint": "26751afaa64178b264018c32c79bb50a84a4cb25672b394d6c495790a8bdc486"
    },
    {
      "id": "lru",
      "title": "Add expiration to an LRU cache",
      "kind": "Feature",
      "description": "Add per-entry expiry to a bounded cache while preserving recency and falsy hits.",
      "tags": [
        "JavaScript",
        "Caching",
        "Clock injection"
      ],
      "prompt": "Extend createCache in cache.mjs to accept an optional clock function now (default Date.now) and set(key, value, ttlMs) with an optional nonnegative lifetime in milliseconds. A write replaces any old lifetime. Omitted ttlMs means no expiry. Zero removes the entry. At or after its deadline an entry counts as absent, including for capacity checks. Evict expired entries before evicting the least recently used live entry. Reads refresh recency but never extend a deadline. Preserve the current API and support capacity zero. Assume nonnegative integer capacity and a nondecreasing clock. Use no timers. Public tests are in public.mjs.",
      "editable": [
        "cache.mjs"
      ],
      "before": {
        "cache.mjs": "export function createCache(capacity) {\n  const items = new Map()\n  return {\n    get(key) {\n      if (!items.has(key)) return undefined\n      const value = items.get(key)\n      items.delete(key)\n      items.set(key, value)\n      return value\n    },\n    set(key, value) {\n      items.delete(key)\n      items.set(key, value)\n      if (items.size > capacity) items.delete(items.keys().next().value)\n    },\n  }\n}\n"
      },
      "tests": {
        "public": [
          "reading a value moves it to the back of the eviction queue",
          "an entry expires exactly at its deadline",
          "zero capacity stores nothing"
        ],
        "hidden": [
          "remove a newer expired key before evicting an older live key",
          "a zero lifetime removes an existing key without displacing a neighbor",
          "replacing a temporary value without a lifetime makes it permanent",
          "rewriting a key starts a fresh lifetime",
          "a falsy hit counts as recent and preserves key identity",
          "overwriting a key also updates recency"
        ]
      },
      "fingerprint": "97aa9ea6d3005557ec7380740436965b0487b5bf089d52f8781348acabad88bd"
    },
    {
      "id": "pages",
      "title": "Sync a paginated change feed",
      "kind": "Integration",
      "description": "Follow opaque cursors, bound retries and merge conflicting revisions in order.",
      "tags": [
        "JavaScript",
        "Async I/O",
        "Deduplication"
      ],
      "prompt": "Finish syncFeed(fetchPage) in sync.mjs and mergeRows(rows) in merge.mjs. Fetch pages sequentially starting with cursor null. A page is { rows, next }, where only next === null ends the feed. Empty strings are valid cursors. Before following a repeated cursor, throw an Error with message 'Cursor cycle'. Retry a failed fetch once on the same cursor only if error.retryable === true. Each page gets its own retry. Propagate all other failures unchanged. Return mergeRows over all rows, including duplicates within one page. Each row has a string id and integer revision. Keep one whole row per id, with the highest revision, breaking ties in favor of the last occurrence. Keep ids in first-seen order. Do not mutate the input. Preserve both exports. Public tests are in public.mjs.",
      "editable": [
        "merge.mjs",
        "sync.mjs"
      ],
      "before": {
        "merge.mjs": "export function mergeRows(rows) {\n  const seen = new Set()\n  return rows.filter((row) => {\n    if (seen.has(row.id)) return false\n    seen.add(row.id)\n    return true\n  })\n}\n",
        "sync.mjs": "import { mergeRows } from './merge.mjs'\n\nexport async function syncFeed(fetchPage) {\n  const page = await fetchPage(null)\n  return mergeRows(page.rows)\n}\n"
      },
      "tests": {
        "public": [
          "an empty final page produces an empty list",
          "a newer revision replaces the row in its original position",
          "an empty page can have a continuation"
        ],
        "hidden": [
          "a tie replaces the whole row without mutating frozen input",
          "a stale final update cannot displace a higher revision",
          "empty cursors and cross-page conflicts preserve first-seen order",
          "retry budgets reset at page boundaries",
          "the second failure is returned unchanged without a third attempt",
          "a truthy flag other than true is not permission to retry",
          "a multi-page cycle fails before fetching a previous cursor again"
        ]
      },
      "fingerprint": "7a9bdd3640385d9c89376c6bcba6c91bda0c936911a553b354e676b111e1688a"
    },
    {
      "id": "pool",
      "title": "Cancel queued work without stealing a slot",
      "kind": "Concurrency",
      "description": "Extend a bounded async scheduler with priorities and cancellation for work that has not started.",
      "tags": [
        "JavaScript",
        "Promises",
        "Cancellation"
      ],
      "prompt": "Extend createPool(limit) in pool.mjs. It returns submit(run, { priority = 0, signal } = {}) which always returns a Promise. The limit is a positive integer. Start run() synchronously when a slot is available. Otherwise queue it. Take highest numeric priority first, FIFO on ties. Never preempt running work. If the optional AbortSignal is already aborted or aborts while queued, reject immediately with signal.reason, never run that job and never free an occupied slot. Ignore aborts after starting. Forward values, synchronous throws and async failures unchanged. Refill freed slots before the next event loop turn. Public tests are in public.mjs.",
      "editable": [
        "pool.mjs"
      ],
      "before": {
        "pool.mjs": "export function createPool(limit) {\n  let active = 0\n  const pending = []\n\n  async function start(job) {\n    active++\n    try {\n      job.resolve(await job.run())\n    } catch (error) {\n      job.reject(error)\n    } finally {\n      active--\n      if (pending.length) start(pending.shift())\n    }\n  }\n\n  return function submit(run) {\n    return new Promise((resolve, reject) => {\n      const job = { run, resolve, reject }\n      if (active < limit) start(job)\n      else pending.push(job)\n    })\n  }\n}\n"
      },
      "tests": {
        "public": [
          "a free slot starts work immediately",
          "urgent queued work goes first",
          "a pre-aborted job never starts"
        ],
        "hidden": [
          "queued cancellation is observable before the busy worker returns",
          "a running job survives cancellation of queued siblings sharing its signal",
          "negative, default and equal priorities are ordered stably",
          "releasing one of two slots admits exactly one blocked job",
          "thrown and rejected errors retain identity and work keeps draining",
          "an abort inside run happens after admission"
        ]
      },
      "fingerprint": "25722e4088519258a970f3ee4aac880972de77cdb3ddcc474d7a3d80973eef48"
    },
    {
      "id": "csv",
      "title": "Parse streamed CSV across chunk boundaries",
      "kind": "Parsing",
      "description": "Preserve quoted data, escaped quotes and incomplete line endings as chunks arrive.",
      "tags": [
        "JavaScript",
        "Streaming",
        "State machines"
      ],
      "prompt": "Extend createReader() in csv.mjs. Every write(chunk) must return newly completed rows immediately, as arrays of untrimmed strings. Outside quotes, comma separates fields and LF or CRLF ends a row. A blank line is one empty field. A field can start with a double quote. Inside it, preserve commas and line breaks exactly, and decode doubled quotes as one quote. Chunks can split anywhere, even between doubled quotes or CR and LF. A closing quote must be followed by a delimiter, row ending or EOF. Throw SyntaxError for a quote inside an unquoted field, junk after a closing quote, bare CR outside quotes or unterminated quotes, by finish() at latest. finish() is called once and returns any remaining unterminated row, including trailing empty fields. Empty input or a final row ending adds no extra row. Public tests are in public.mjs.",
      "editable": [
        "csv.mjs"
      ],
      "before": {
        "csv.mjs": "export function createReader() {\n  let carry = ''\n\n  function decode(line) {\n    return line.split(',')\n  }\n\n  return {\n    write(chunk) {\n      const lines = (carry + chunk).split(/\\r?\\n/)\n      carry = lines.pop()\n      return lines.map(decode)\n    },\n    finish() {\n      return carry ? [decode(carry)] : []\n    },\n  }\n}\n"
      },
      "tests": {
        "public": [
          "write emits completed rows and finish returns the partial row",
          "a newline in a quoted value is data",
          "two quotes inside a quoted value mean one literal quote"
        ],
        "hidden": [
          "the same stream produces the same values at every single split",
          "a split CRLF ends a row only after LF arrives",
          "empty chunks and empty input do not invent records",
          "empty quoted fields and quoted EOF survive character-sized chunks",
          "a bare CR is valid inside quotes only",
          "unclosed quotes, stray quotes and text after quotes are syntax errors"
        ]
      },
      "fingerprint": "2a7a673a4a72f54c90ec5233688f4706a10550c3ca3be23c85aa450014cd44da"
    }
  ],
  "models": [
    {
      "id": "gauge-q4",
      "title": "Qwen4-35B-A3B",
      "variant": "IQ3_XXS · 29 CPU expert layers",
      "sha256": [
        "6c9edd5ee7913f23bb57160408b0f9c7acf9d92354b84dcaba7bdbc0a0e5b033",
        "537fac733dd303202d4d13e517fd27eb0726b4e6452a45ae6540fa5db067ba0e"
      ],
      "extra": [
        "--n-cpu-moe",
        "29"
      ]
    }
  ],
  "clients": [
    {
      "id": "aider",
      "title": "Aider",
      "version": "0.86.2",
      "mode": "Whole-file edits"
    },
    {
      "id": "review",
      "title": "Aider → OpenCode",
      "version": "0.86.2 / 1.19.6",
      "mode": "Saved draft and blind review"
    }
  ],
  "schema": "gauge.coding.v1",
  "policy": {
    "tokens": 2048,
    "calls": 8,
    "seconds": 180,
    "temperature": 0,
    "seed": 42
  },
  "attempts": [
    {
      "model": "gauge-q4",
      "client": "aider",
      "taskId": "intervals",
      "round": 1,
      "fingerprint": "26751afaa64178b264018c32c79bb50a84a4cb25672b394d6c495790a8bdc486",
      "started": "2026-12-13T19:37:19.739Z",
      "wallMs": 9664,
      "calls": [
        {
          "input": 1126,
          "output": 130,
          "cached": 0,
          "readMs": 2962.617,
          "writeMs": 3548.27,
          "tools": [],
          "finish": "stop",
          "ms": 6514
        }
      ],
      "status": "complete",
      "edits": {
        "ranges.mjs": "export function mergeBusy(ranges) {\n  const sorted = [...ranges].sort((a, b) => a[0] - b[0])\n  const merged = []\n  for (const range of sorted) {\n    const last = merged.at(-1)\n    if (last && range[0] <= last[1]) {\n      last[1] = Math.max(last[1], range[1])\n    } else {\n      merged.push([range[0], range[1]])\n    }\n  }\n  return merged\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        true,
        true
      ]
    },
    {
      "model": "gauge-q4",
      "client": "aider",
      "taskId": "lru",
      "round": 1,
      "fingerprint": "97aa9ea6d3005557ec7380740436965b0487b5bf089d52f8781348acabad88bd",
      "started": "2026-12-13T19:36:59.032Z",
      "wallMs": 20274,
      "calls": [
        {
          "input": 1290,
          "output": 504,
          "cached": 0,
          "readMs": 3000.084,
          "writeMs": 14095.699,
          "tools": [],
          "finish": "stop",
          "ms": 17100
        }
      ],
      "status": "complete",
      "edits": {
        "cache.mjs": "export function createCache(capacity, now = Date.now) {\n  const items = new Map()\n\n  function isExpired(key) {\n    const entry = items.get(key)\n    return entry !== undefined && entry.deadline !== null && now() >= entry.deadline\n  }\n\n  function sweepExpired() {\n    for (const key of items.keys()) {\n      if (isExpired(key)) items.delete(key)\n    }\n  }\n\n  return {\n    get(key) {\n      if (!items.has(key)) return undefined\n      if (isExpired(key)) {\n        items.delete(key)\n        return undefined\n      }\n      const entry = items.get(key)\n      items.delete(key)\n      items.set(key, entry)\n      return entry.value\n    },\n    set(key, value, ttlMs) {\n      if (capacity === 0) return\n      if (ttlMs !== undefined) {\n        if (ttlMs === 0) {\n          items.delete(key)\n          return\n        }\n        const deadline = now() + ttlMs\n        items.delete(key)\n        items.set(key, { value, deadline })\n      } else {\n        items.delete(key)\n        items.set(key, { value, deadline: null })\n      }\n      sweepExpired()\n      if (items.size > capacity) {\n        items.delete(items.keys().next().value)\n      }\n    },\n  }\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        true,
        true,
        true
      ]
    },
    {
      "model": "gauge-q4",
      "client": "aider",
      "taskId": "pages",
      "round": 1,
      "fingerprint": "7a9bdd3640385d9c89376c6bcba6c91bda0c936911a553b354e676b111e1688a",
      "started": "2026-12-13T19:35:52.898Z",
      "wallMs": 14617,
      "calls": [
        {
          "input": 1303,
          "output": 283,
          "cached": 0,
          "readMs": 3149.779,
          "writeMs": 7959.659,
          "tools": [],
          "finish": "stop",
          "ms": 11114
        }
      ],
      "status": "complete",
      "edits": {
        "merge.mjs": "export function mergeRows(rows) {\n  const map = new Map()\n  for (const row of rows) {\n    const existing = map.get(row.id)\n    if (existing === undefined || row.revision >= existing.revision) {\n      map.set(row.id, row)\n    }\n  }\n  return Array.from(map.values())\n}\n",
        "sync.mjs": "import { mergeRows } from './merge.mjs'\n\nexport async function syncFeed(fetchPage) {\n  const allRows = []\n  const seenCursors = new Set()\n  let cursor = null\n\n  while (true) {\n    if (seenCursors.has(cursor)) {\n      throw new Error('Cursor cycle')\n    }\n    seenCursors.add(cursor)\n\n    let page\n    try {\n      page = await fetchPage(cursor)\n    } catch (err) {\n      if (err && err.retryable === true) {\n        page = await fetchPage(cursor)\n      } else {\n        throw err\n      }\n    }\n\n    allRows.push(...page.rows)\n\n    if (page.next === null) {\n      break\n    }\n    cursor = page.next\n  }\n\n  return mergeRows(allRows)\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        true,
        true,
        true,
        true
      ]
    },
    {
      "model": "gauge-q4",
      "client": "aider",
      "taskId": "pool",
      "round": 1,
      "fingerprint": "25722e4088519258a970f3ee4aac880972de77cdb3ddcc474d7a3d80973eef48",
      "started": "2026-12-13T19:35:37.089Z",
      "wallMs": 15360,
      "calls": [
        {
          "input": 1354,
          "output": 328,
          "cached": 0,
          "readMs": 3033.245,
          "writeMs": 9171.24,
          "tools": [],
          "finish": "stop",
          "ms": 12208
        }
      ],
      "status": "complete",
      "edits": {
        "pool.mjs": "export function createPool(limit) {\n  let active = 0\n  const pending = []\n\n  function insert(job) {\n    let i = pending.length\n    while (i > 0 && pending[i - 1].priority < job.priority) i--\n    pending.splice(i, 0, job)\n  }\n\n  function start(job) {\n    active++\n    Promise.resolve().then(job.run).then(job.resolve, job.reject).then(() => {\n      active--\n      if (pending.length) start(pending.shift())\n    })\n  }\n\n  return function submit(run, { priority = 0, signal } = {}) {\n    return new Promise((resolve, reject) => {\n      if (signal?.aborted) {\n        reject(signal.reason)\n        return\n      }\n\n      const job = { run, resolve, reject, priority }\n\n      if (signal) {\n        const onAbort = () => {\n          const idx = pending.indexOf(job)\n          if (idx !== -1) {\n            pending.splice(idx, 1)\n            reject(signal.reason)\n          }\n        }\n        signal.addEventListener('abort', onAbort, { once: true })\n        job.cleanup = () => signal.removeEventListener('abort', onAbort)\n      }\n\n      if (active < limit) {\n        job.cleanup?.()\n        start(job)\n      } else {\n        insert(job)\n      }\n    })\n  }\n}\n"
      },
      "public": [
        false,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        false,
        true,
        true
      ]
    },
    {
      "model": "gauge-q4",
      "client": "aider",
      "taskId": "csv",
      "round": 1,
      "fingerprint": "2a7a673a4a72f54c90ec5233688f4706a10550c3ca3be23c85aa450014cd44da",
      "started": "2026-12-13T19:33:28.027Z",
      "wallMs": 28245,
      "calls": [
        {
          "input": 1264,
          "output": 540,
          "cached": 0,
          "readMs": 8313.478,
          "writeMs": 16472.021,
          "tools": [],
          "finish": "stop",
          "ms": 24802
        }
      ],
      "status": "complete",
      "edits": {
        "csv.mjs": "export function createReader() {\n  let carry = ''\n  let inQuotes = false\n  let field = ''\n  let row = []\n  let fieldStart = false\n\n  function endRow() {\n    row.push(field)\n    field = ''\n    const completed = row\n    row = []\n    return completed\n  }\n\n  function parseChunk(chunk) {\n    const completedRows = []\n    let i = 0\n\n    while (i < chunk.length) {\n      const ch = chunk[i]\n\n      if (inQuotes) {\n        if (ch === '\"') {\n          if (i + 1 < chunk.length && chunk[i + 1] === '\"') {\n            field += '\"'\n            i += 2\n          } else {\n            inQuotes = false\n            i++\n          }\n        } else {\n          field += ch\n          i++\n        }\n      } else {\n        if (ch === '\"') {\n          if (fieldStart) {\n            inQuotes = true\n            fieldStart = false\n            i++\n          } else {\n            throw new SyntaxError('Quote inside an unquoted field')\n          }\n        } else if (ch === ',') {\n          row.push(field)\n          field = ''\n          fieldStart = true\n          i++\n        } else if (ch === '\\r') {\n          if (i + 1 < chunk.length && chunk[i + 1] === '\\n') {\n            completedRows.push(endRow())\n            fieldStart = true\n            i += 2\n          } else {\n            throw new SyntaxError('Bare CR outside quotes')\n          }\n        } else if (ch === '\\n') {\n          completedRows.push(endRow())\n          fieldStart = true\n          i++\n        } else {\n          field += ch\n          fieldStart = true\n          i++\n        }\n      }\n    }\n\n    return completedRows\n  }\n\n  return {\n    write(chunk) {\n      const input = carry + chunk\n      carry = ''\n      return parseChunk(input)\n    },\n    finish() {\n      if (inQuotes) {\n        throw new SyntaxError('Unterminated quote')\n      }\n      if (field !== '' || row.length > 0) {\n        return [endRow()]\n      }\n      return []\n    },\n  }\n}\n"
      },
      "public": [
        true,
        false,
        true
      ],
      "hidden": [
        false,
        false,
        true,
        false,
        false,
        true
      ]
    },
    {
      "model": "gauge-q4",
      "client": "aider",
      "taskId": "intervals",
      "round": 2,
      "fingerprint": "26751afaa64178b264018c32c79bb50a84a4cb25672b394d6c495790a8bdc486",
      "started": "2026-12-13T19:38:30.575Z",
      "wallMs": 9553,
      "calls": [
        {
          "input": 1126,
          "output": 130,
          "cached": 0,
          "readMs": 2939.941,
          "writeMs": 3547.188,
          "tools": [],
          "finish": "stop",
          "ms": 6491
        }
      ],
      "status": "complete",
      "edits": {
        "ranges.mjs": "export function mergeBusy(ranges) {\n  const sorted = [...ranges].sort((a, b) => a[0] - b[0])\n  const merged = []\n  for (const range of sorted) {\n    const last = merged.at(-1)\n    if (last && range[0] <= last[1]) {\n      last[1] = Math.max(last[1], range[1])\n    } else {\n      merged.push([range[0], range[1]])\n    }\n  }\n  return merged\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        true,
        true
      ]
    },
    {
      "model": "gauge-q4",
      "client": "aider",
      "taskId": "lru",
      "round": 2,
      "fingerprint": "97aa9ea6d3005557ec7380740436965b0487b5bf089d52f8781348acabad88bd",
      "started": "2026-12-13T19:38:40.585Z",
      "wallMs": 20115,
      "calls": [
        {
          "input": 1290,
          "output": 504,
          "cached": 0,
          "readMs": 3009.55,
          "writeMs": 13930.988,
          "tools": [],
          "finish": "stop",
          "ms": 16945
        }
      ],
      "status": "complete",
      "edits": {
        "cache.mjs": "export function createCache(capacity, now = Date.now) {\n  const items = new Map()\n\n  function isExpired(key) {\n    const entry = items.get(key)\n    return entry !== undefined && entry.deadline !== null && now() >= entry.deadline\n  }\n\n  function sweepExpired() {\n    for (const key of items.keys()) {\n      if (isExpired(key)) items.delete(key)\n    }\n  }\n\n  return {\n    get(key) {\n      if (!items.has(key)) return undefined\n      if (isExpired(key)) {\n        items.delete(key)\n        return undefined\n      }\n      const entry = items.get(key)\n      items.delete(key)\n      items.set(key, entry)\n      return entry.value\n    },\n    set(key, value, ttlMs) {\n      if (capacity === 0) return\n      if (ttlMs !== undefined) {\n        if (ttlMs === 0) {\n          items.delete(key)\n          return\n        }\n        const deadline = now() + ttlMs\n        items.delete(key)\n        items.set(key, { value, deadline })\n      } else {\n        items.delete(key)\n        items.set(key, { value, deadline: null })\n      }\n      sweepExpired()\n      if (items.size > capacity) {\n        items.delete(items.keys().next().value)\n      }\n    },\n  }\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        true,
        true,
        true
      ]
    },
    {
      "model": "gauge-q4",
      "client": "aider",
      "taskId": "pages",
      "round": 2,
      "fingerprint": "7a9bdd3640385d9c89376c6bcba6c91bda0c936911a553b354e676b111e1688a",
      "started": "2026-12-13T19:39:50.477Z",
      "wallMs": 16870,
      "calls": [
        {
          "input": 1303,
          "output": 389,
          "cached": 0,
          "readMs": 2875.022,
          "writeMs": 10826.549,
          "tools": [],
          "finish": "stop",
          "ms": 13705
        }
      ],
      "status": "complete",
      "edits": {
        "merge.mjs": "export function mergeRows(rows) {\n  const map = new Map()\n  for (const row of rows) {\n    const existing = map.get(row.id)\n    if (!existing || row.revision > existing.revision) {\n      map.set(row.id, row)\n    }\n  }\n  return Array.from(map.values())\n}\n",
        "sync.mjs": "import { mergeRows } from './merge.mjs'\n\nexport async function syncFeed(fetchPage) {\n  const allRows = []\n  const seenCursors = new Set()\n  let cursor = null\n\n  while (true) {\n    if (seenCursors.has(cursor)) {\n      throw new Error('Cursor cycle')\n    }\n    seenCursors.add(cursor)\n\n    let page\n    try {\n      page = await fetchPage(cursor)\n    } catch (err) {\n      if (err.retryable === true) {\n        page = await fetchPage(cursor)\n      } else {\n        throw err\n      }\n    }\n\n    allRows.push(...page.rows)\n\n    if (page.next === null) break\n    cursor = page.next\n  }\n\n  return mergeRows(allRows)\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        false,
        true,
        true,
        true,
        true,
        true,
        true
      ]
    },
    {
      "model": "gauge-q4",
      "client": "aider",
      "taskId": "pool",
      "round": 2,
      "fingerprint": "25722e4088519258a970f3ee4aac880972de77cdb3ddcc474d7a3d80973eef48",
      "started": "2026-12-13T19:40:07.817Z",
      "wallMs": 16011,
      "calls": [
        {
          "input": 1354,
          "output": 328,
          "cached": 0,
          "readMs": 3118.846,
          "writeMs": 9636.349,
          "tools": [],
          "finish": "stop",
          "ms": 12760
        }
      ],
      "status": "complete",
      "edits": {
        "pool.mjs": "export function createPool(limit) {\n  let active = 0\n  const pending = []\n\n  function insert(job) {\n    let i = pending.length\n    while (i > 0 && pending[i - 1].priority < job.priority) i--\n    pending.splice(i, 0, job)\n  }\n\n  function start(job) {\n    active++\n    Promise.resolve().then(job.run).then(job.resolve, job.reject).then(() => {\n      active--\n      if (pending.length) start(pending.shift())\n    })\n  }\n\n  return function submit(run, { priority = 0, signal } = {}) {\n    return new Promise((resolve, reject) => {\n      if (signal?.aborted) {\n        reject(signal.reason)\n        return\n      }\n\n      const job = { run, resolve, reject, priority }\n\n      if (signal) {\n        const onAbort = () => {\n          const idx = pending.indexOf(job)\n          if (idx !== -1) {\n            pending.splice(idx, 1)\n            reject(signal.reason)\n          }\n        }\n        signal.addEventListener('abort', onAbort, { once: true })\n        job.cleanup = () => signal.removeEventListener('abort', onAbort)\n      }\n\n      if (active < limit) {\n        job.cleanup?.()\n        start(job)\n      } else {\n        insert(job)\n      }\n    })\n  }\n}\n"
      },
      "public": [
        false,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        false,
        true,
        true
      ]
    },
    {
      "model": "gauge-q4",
      "client": "aider",
      "taskId": "csv",
      "round": 2,
      "fingerprint": "2a7a673a4a72f54c90ec5233688f4706a10550c3ca3be23c85aa450014cd44da",
      "started": "2026-12-13T19:41:57.037Z",
      "wallMs": 20024,
      "calls": [
        {
          "input": 1264,
          "output": 540,
          "cached": 0,
          "readMs": 2870.854,
          "writeMs": 14142.158,
          "tools": [],
          "finish": "stop",
          "ms": 17017
        }
      ],
      "status": "complete",
      "edits": {
        "csv.mjs": "export function createReader() {\n  let carry = ''\n  let inQuotes = false\n  let field = ''\n  let row = []\n  let fieldStart = false\n\n  function endRow() {\n    row.push(field)\n    field = ''\n    const completed = row\n    row = []\n    return completed\n  }\n\n  function parseChunk(chunk) {\n    const completedRows = []\n    let i = 0\n\n    while (i < chunk.length) {\n      const ch = chunk[i]\n\n      if (inQuotes) {\n        if (ch === '\"') {\n          if (i + 1 < chunk.length && chunk[i + 1] === '\"') {\n            field += '\"'\n            i += 2\n          } else {\n            inQuotes = false\n            i++\n          }\n        } else {\n          field += ch\n          i++\n        }\n      } else {\n        if (ch === '\"') {\n          if (fieldStart) {\n            inQuotes = true\n            fieldStart = false\n            i++\n          } else {\n            throw new SyntaxError('Quote inside an unquoted field')\n          }\n        } else if (ch === ',') {\n          row.push(field)\n          field = ''\n          fieldStart = true\n          i++\n        } else if (ch === '\\r') {\n          if (i + 1 < chunk.length && chunk[i + 1] === '\\n') {\n            completedRows.push(endRow())\n            fieldStart = true\n            i += 2\n          } else {\n            throw new SyntaxError('Bare CR outside quotes')\n          }\n        } else if (ch === '\\n') {\n          completedRows.push(endRow())\n          fieldStart = true\n          i++\n        } else {\n          field += ch\n          fieldStart = true\n          i++\n        }\n      }\n    }\n\n    return completedRows\n  }\n\n  return {\n    write(chunk) {\n      const input = carry + chunk\n      carry = ''\n      return parseChunk(input)\n    },\n    finish() {\n      if (inQuotes) {\n        throw new SyntaxError('Unterminated quote')\n      }\n      if (field !== '' || row.length > 0) {\n        return [endRow()]\n      }\n      return []\n    },\n  }\n}\n"
      },
      "public": [
        true,
        false,
        true
      ],
      "hidden": [
        false,
        false,
        true,
        false,
        false,
        true
      ]
    },
    {
      "model": "gauge-q4",
      "client": "review",
      "taskId": "intervals",
      "round": 1,
      "fingerprint": "26751afaa64178b264018c32c79bb50a84a4cb25672b394d6c495790a8bdc486",
      "started": "2026-12-13T20:04:25.504Z",
      "wallMs": 28203,
      "calls": [
        {
          "input": 1126,
          "output": 130,
          "cached": 0,
          "readMs": 2962.617,
          "writeMs": 3548.27,
          "tools": [],
          "finish": "stop",
          "ms": 6514
        },
        {
          "input": 3930,
          "output": 69,
          "cached": 0,
          "readMs": 8832.035,
          "writeMs": 1879.514,
          "tools": [
            "read",
            "read"
          ],
          "finish": "tool_calls",
          "ms": 10730
        },
        {
          "input": 4459,
          "output": 186,
          "cached": 3998,
          "readMs": 931.722,
          "writeMs": 4972.292,
          "tools": [],
          "finish": "stop",
          "ms": 5911
        }
      ],
      "status": "complete",
      "edits": {
        "ranges.mjs": "export function mergeBusy(ranges) {\n  const sorted = [...ranges].sort((a, b) => a[0] - b[0])\n  const merged = []\n  for (const range of sorted) {\n    const last = merged.at(-1)\n    if (last && range[0] <= last[1]) {\n      last[1] = Math.max(last[1], range[1])\n    } else {\n      merged.push([range[0], range[1]])\n    }\n  }\n  return merged\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        true,
        true
      ],
      "reviewAt": 1
    },
    {
      "model": "gauge-q4",
      "client": "review",
      "taskId": "lru",
      "round": 1,
      "fingerprint": "97aa9ea6d3005557ec7380740436965b0487b5bf089d52f8781348acabad88bd",
      "started": "2026-12-13T20:04:46.427Z",
      "wallMs": 41694,
      "calls": [
        {
          "input": 1290,
          "output": 504,
          "cached": 0,
          "readMs": 3000.084,
          "writeMs": 14095.699,
          "tools": [],
          "finish": "stop",
          "ms": 17100
        },
        {
          "input": 3989,
          "output": 62,
          "cached": 0,
          "readMs": 6220.775,
          "writeMs": 1616.157,
          "tools": [
            "read",
            "read"
          ],
          "finish": "tool_calls",
          "ms": 7843
        },
        {
          "input": 4940,
          "output": 388,
          "cached": 4050,
          "readMs": 1531.072,
          "writeMs": 10402.021,
          "tools": [],
          "finish": "stop",
          "ms": 11940
        }
      ],
      "status": "complete",
      "edits": {
        "cache.mjs": "export function createCache(capacity, now = Date.now) {\n  const items = new Map()\n\n  function isExpired(key) {\n    const entry = items.get(key)\n    return entry !== undefined && entry.deadline !== null && now() >= entry.deadline\n  }\n\n  function sweepExpired() {\n    for (const key of items.keys()) {\n      if (isExpired(key)) items.delete(key)\n    }\n  }\n\n  return {\n    get(key) {\n      if (!items.has(key)) return undefined\n      if (isExpired(key)) {\n        items.delete(key)\n        return undefined\n      }\n      const entry = items.get(key)\n      items.delete(key)\n      items.set(key, entry)\n      return entry.value\n    },\n    set(key, value, ttlMs) {\n      if (capacity === 0) return\n      if (ttlMs !== undefined) {\n        if (ttlMs === 0) {\n          items.delete(key)\n          return\n        }\n        const deadline = now() + ttlMs\n        items.delete(key)\n        items.set(key, { value, deadline })\n      } else {\n        items.delete(key)\n        items.set(key, { value, deadline: null })\n      }\n      sweepExpired()\n      if (items.size > capacity) {\n        items.delete(items.keys().next().value)\n      }\n    },\n  }\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        true,
        true,
        true
      ],
      "reviewAt": 1
    },
    {
      "model": "gauge-q4",
      "client": "review",
      "taskId": "pages",
      "round": 1,
      "fingerprint": "7a9bdd3640385d9c89376c6bcba6c91bda0c936911a553b354e676b111e1688a",
      "started": "2026-12-13T20:05:08.292Z",
      "wallMs": 47680,
      "calls": [
        {
          "input": 1303,
          "output": 283,
          "cached": 0,
          "readMs": 3149.779,
          "writeMs": 7959.659,
          "tools": [],
          "finish": "stop",
          "ms": 11114
        },
        {
          "input": 4030,
          "output": 67,
          "cached": 0,
          "readMs": 6151.901,
          "writeMs": 1805.503,
          "tools": [
            "read",
            "glob"
          ],
          "finish": "tool_calls",
          "ms": 7963
        },
        {
          "input": 4159,
          "output": 84,
          "cached": 4096,
          "readMs": 427.331,
          "writeMs": 2230.58,
          "tools": [
            "read",
            "read",
            "read"
          ],
          "finish": "tool_calls",
          "ms": 2664
        },
        {
          "input": 5083,
          "output": 471,
          "cached": 4242,
          "readMs": 1468.924,
          "writeMs": 12496.953,
          "tools": [
            "grep"
          ],
          "finish": "tool_calls",
          "ms": 13974
        },
        {
          "input": 5571,
          "output": 240,
          "cached": 5553,
          "readMs": 256.563,
          "writeMs": 6538.925,
          "tools": [],
          "finish": "stop",
          "ms": 6805
        }
      ],
      "status": "complete",
      "edits": {
        "merge.mjs": "export function mergeRows(rows) {\n  const map = new Map()\n  for (const row of rows) {\n    const existing = map.get(row.id)\n    if (existing === undefined || row.revision >= existing.revision) {\n      map.set(row.id, row)\n    }\n  }\n  return Array.from(map.values())\n}\n",
        "sync.mjs": "import { mergeRows } from './merge.mjs'\n\nexport async function syncFeed(fetchPage) {\n  const allRows = []\n  const seenCursors = new Set()\n  let cursor = null\n\n  while (true) {\n    if (seenCursors.has(cursor)) {\n      throw new Error('Cursor cycle')\n    }\n    seenCursors.add(cursor)\n\n    let page\n    try {\n      page = await fetchPage(cursor)\n    } catch (err) {\n      if (err && err.retryable === true) {\n        page = await fetchPage(cursor)\n      } else {\n        throw err\n      }\n    }\n\n    allRows.push(...page.rows)\n\n    if (page.next === null) {\n      break\n    }\n    cursor = page.next\n  }\n\n  return mergeRows(allRows)\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        true,
        true,
        true,
        true
      ],
      "reviewAt": 1
    },
    {
      "model": "gauge-q4",
      "client": "review",
      "taskId": "pool",
      "round": 1,
      "fingerprint": "25722e4088519258a970f3ee4aac880972de77cdb3ddcc474d7a3d80973eef48",
      "started": "2026-12-13T20:05:41.814Z",
      "wallMs": 47477,
      "calls": [
        {
          "input": 1354,
          "output": 328,
          "cached": 0,
          "readMs": 3033.245,
          "writeMs": 9171.24,
          "tools": [],
          "finish": "stop",
          "ms": 12208
        },
        {
          "input": 3992,
          "output": 43,
          "cached": 0,
          "readMs": 6177.296,
          "writeMs": 1116.019,
          "tools": [
            "glob"
          ],
          "finish": "tool_calls",
          "ms": 7299
        },
        {
          "input": 4052,
          "output": 33,
          "cached": 4034,
          "readMs": 238.947,
          "writeMs": 979.779,
          "tools": [
            "read"
          ],
          "finish": "tool_calls",
          "ms": 1225
        },
        {
          "input": 4132,
          "output": 67,
          "cached": 4084,
          "readMs": 391.798,
          "writeMs": 1734.312,
          "tools": [
            "read",
            "read"
          ],
          "finish": "tool_calls",
          "ms": 2133
        },
        {
          "input": 5153,
          "output": 426,
          "cached": 4198,
          "readMs": 1569.663,
          "writeMs": 11508.215,
          "tools": [
            "edit"
          ],
          "finish": "tool_calls",
          "ms": 13086
        },
        {
          "input": 5595,
          "output": 42,
          "cached": 5578,
          "readMs": 265.873,
          "writeMs": 1154.625,
          "tools": [
            "read"
          ],
          "finish": "tool_calls",
          "ms": 1429
        },
        {
          "input": 6223,
          "output": 144,
          "cached": 5636,
          "readMs": 1230.667,
          "writeMs": 3969.52,
          "tools": [],
          "finish": "stop",
          "ms": 5209
        }
      ],
      "status": "complete",
      "edits": {
        "pool.mjs": "export function createPool(limit) {\n  let active = 0\n  const pending = []\n\n  function insert(job) {\n    let i = pending.length\n    while (i > 0 && pending[i - 1].priority < job.priority) i--\n    pending.splice(i, 0, job)\n  }\n\n  function start(job) {\n    active++\n    let result\n    try {\n      result = job.run()\n    } catch (err) {\n      active--\n      job.reject(err)\n      if (pending.length) start(pending.shift())\n      return\n    }\n    Promise.resolve(result).then(job.resolve, job.reject).then(() => {\n      active--\n      if (pending.length) start(pending.shift())\n    })\n  }\n\n  return function submit(run, { priority = 0, signal } = {}) {\n    return new Promise((resolve, reject) => {\n      if (signal?.aborted) {\n        reject(signal.reason)\n        return\n      }\n\n      const job = { run, resolve, reject, priority }\n\n      if (signal) {\n        const onAbort = () => {\n          const idx = pending.indexOf(job)\n          if (idx !== -1) {\n            pending.splice(idx, 1)\n            reject(signal.reason)\n          }\n        }\n        signal.addEventListener('abort', onAbort, { once: true })\n        job.cleanup = () => signal.removeEventListener('abort', onAbort)\n      }\n\n      if (active < limit) {\n        job.cleanup?.()\n        start(job)\n      } else {\n        insert(job)\n      }\n    })\n  }\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        true,
        true,
        true
      ],
      "reviewAt": 1
    },
    {
      "model": "gauge-q4",
      "client": "review",
      "taskId": "csv",
      "round": 1,
      "fingerprint": "2a7a673a4a72f54c90ec5233688f4706a10550c3ca3be23c85aa450014cd44da",
      "started": "2026-12-13T20:06:14.394Z",
      "wallMs": 79110,
      "calls": [
        {
          "input": 1264,
          "output": 540,
          "cached": 0,
          "readMs": 8313.478,
          "writeMs": 16472.021,
          "tools": [],
          "finish": "stop",
          "ms": 24802
        },
        {
          "input": 4036,
          "output": 70,
          "cached": 0,
          "readMs": 6155.556,
          "writeMs": 1851.992,
          "tools": [
            "glob",
            "glob"
          ],
          "finish": "tool_calls",
          "ms": 8013
        },
        {
          "input": 4134,
          "output": 25,
          "cached": 4105,
          "readMs": 302.617,
          "writeMs": 655.634,
          "tools": [
            "read"
          ],
          "finish": "tool_calls",
          "ms": 965
        },
        {
          "input": 4206,
          "output": 55,
          "cached": 4158,
          "readMs": 434.568,
          "writeMs": 1457.255,
          "tools": [
            "read",
            "read"
          ],
          "finish": "tool_calls",
          "ms": 1900
        },
        {
          "input": 5416,
          "output": 1358,
          "cached": 4260,
          "readMs": 2034.743,
          "writeMs": 36150.226,
          "tools": [
            "edit"
          ],
          "finish": "length",
          "ms": 38194
        }
      ],
      "status": "budget",
      "edits": {},
      "public": [
        null,
        null,
        null
      ],
      "hidden": [
        null,
        null,
        null,
        null,
        null,
        null
      ],
      "reviewAt": 1
    },
    {
      "model": "gauge-q4",
      "client": "review",
      "taskId": "intervals",
      "round": 2,
      "fingerprint": "26751afaa64178b264018c32c79bb50a84a4cb25672b394d6c495790a8bdc486",
      "started": "2026-12-13T20:09:29.059Z",
      "wallMs": 24794,
      "calls": [
        {
          "input": 1126,
          "output": 130,
          "cached": 0,
          "readMs": 2939.941,
          "writeMs": 3547.188,
          "tools": [],
          "finish": "stop",
          "ms": 6491
        },
        {
          "input": 3930,
          "output": 69,
          "cached": 0,
          "readMs": 6115.618,
          "writeMs": 1781.042,
          "tools": [
            "read",
            "read"
          ],
          "finish": "tool_calls",
          "ms": 7902
        },
        {
          "input": 4459,
          "output": 186,
          "cached": 3998,
          "readMs": 826.685,
          "writeMs": 4914.537,
          "tools": [],
          "finish": "stop",
          "ms": 5749
        }
      ],
      "status": "complete",
      "edits": {
        "ranges.mjs": "export function mergeBusy(ranges) {\n  const sorted = [...ranges].sort((a, b) => a[0] - b[0])\n  const merged = []\n  for (const range of sorted) {\n    const last = merged.at(-1)\n    if (last && range[0] <= last[1]) {\n      last[1] = Math.max(last[1], range[1])\n    } else {\n      merged.push([range[0], range[1]])\n    }\n  }\n  return merged\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        true,
        true
      ],
      "reviewAt": 1
    },
    {
      "model": "gauge-q4",
      "client": "review",
      "taskId": "lru",
      "round": 2,
      "fingerprint": "97aa9ea6d3005557ec7380740436965b0487b5bf089d52f8781348acabad88bd",
      "started": "2026-12-13T20:09:07.284Z",
      "wallMs": 41422,
      "calls": [
        {
          "input": 1290,
          "output": 504,
          "cached": 0,
          "readMs": 3009.55,
          "writeMs": 13930.988,
          "tools": [],
          "finish": "stop",
          "ms": 16945
        },
        {
          "input": 3989,
          "output": 62,
          "cached": 0,
          "readMs": 6248.404,
          "writeMs": 1661.424,
          "tools": [
            "read",
            "read"
          ],
          "finish": "tool_calls",
          "ms": 7916
        },
        {
          "input": 4940,
          "output": 388,
          "cached": 4050,
          "readMs": 1488.858,
          "writeMs": 10256.348,
          "tools": [],
          "finish": "stop",
          "ms": 11752
        }
      ],
      "status": "complete",
      "edits": {
        "cache.mjs": "export function createCache(capacity, now = Date.now) {\n  const items = new Map()\n\n  function isExpired(key) {\n    const entry = items.get(key)\n    return entry !== undefined && entry.deadline !== null && now() >= entry.deadline\n  }\n\n  function sweepExpired() {\n    for (const key of items.keys()) {\n      if (isExpired(key)) items.delete(key)\n    }\n  }\n\n  return {\n    get(key) {\n      if (!items.has(key)) return undefined\n      if (isExpired(key)) {\n        items.delete(key)\n        return undefined\n      }\n      const entry = items.get(key)\n      items.delete(key)\n      items.set(key, entry)\n      return entry.value\n    },\n    set(key, value, ttlMs) {\n      if (capacity === 0) return\n      if (ttlMs !== undefined) {\n        if (ttlMs === 0) {\n          items.delete(key)\n          return\n        }\n        const deadline = now() + ttlMs\n        items.delete(key)\n        items.set(key, { value, deadline })\n      } else {\n        items.delete(key)\n        items.set(key, { value, deadline: null })\n      }\n      sweepExpired()\n      if (items.size > capacity) {\n        items.delete(items.keys().next().value)\n      }\n    },\n  }\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        true,
        true,
        true
      ],
      "reviewAt": 1
    },
    {
      "model": "gauge-q4",
      "client": "review",
      "taskId": "pages",
      "round": 2,
      "fingerprint": "7a9bdd3640385d9c89376c6bcba6c91bda0c936911a553b354e676b111e1688a",
      "started": "2026-12-13T20:08:35.830Z",
      "wallMs": 47837,
      "calls": [
        {
          "input": 1303,
          "output": 389,
          "cached": 0,
          "readMs": 2875.022,
          "writeMs": 10826.549,
          "tools": [],
          "finish": "stop",
          "ms": 13705
        },
        {
          "input": 4030,
          "output": 67,
          "cached": 0,
          "readMs": 6190.807,
          "writeMs": 1780.743,
          "tools": [
            "read",
            "glob"
          ],
          "finish": "tool_calls",
          "ms": 7978
        },
        {
          "input": 4159,
          "output": 84,
          "cached": 4096,
          "readMs": 415.325,
          "writeMs": 2212.787,
          "tools": [
            "read",
            "read",
            "read"
          ],
          "finish": "tool_calls",
          "ms": 2634
        },
        {
          "input": 5067,
          "output": 594,
          "cached": 4242,
          "readMs": 1436.4,
          "writeMs": 16015.993,
          "tools": [
            "edit"
          ],
          "finish": "tool_calls",
          "ms": 17461
        },
        {
          "input": 5677,
          "output": 38,
          "cached": 5660,
          "readMs": 241.246,
          "writeMs": 995.165,
          "tools": [],
          "finish": "stop",
          "ms": 1244
        }
      ],
      "status": "complete",
      "edits": {
        "merge.mjs": "export function mergeRows(rows) {\n  const map = new Map()\n  for (const row of rows) {\n    const existing = map.get(row.id)\n    if (!existing || row.revision >= existing.revision) {\n      map.set(row.id, row)\n    }\n  }\n  return Array.from(map.values())\n}\n",
        "sync.mjs": "import { mergeRows } from './merge.mjs'\n\nexport async function syncFeed(fetchPage) {\n  const allRows = []\n  const seenCursors = new Set()\n  let cursor = null\n\n  while (true) {\n    if (seenCursors.has(cursor)) {\n      throw new Error('Cursor cycle')\n    }\n    seenCursors.add(cursor)\n\n    let page\n    try {\n      page = await fetchPage(cursor)\n    } catch (err) {\n      if (err.retryable === true) {\n        page = await fetchPage(cursor)\n      } else {\n        throw err\n      }\n    }\n\n    allRows.push(...page.rows)\n\n    if (page.next === null) break\n    cursor = page.next\n  }\n\n  return mergeRows(allRows)\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        true,
        true,
        true,
        true
      ],
      "reviewAt": 1
    },
    {
      "model": "gauge-q4",
      "client": "review",
      "taskId": "pool",
      "round": 2,
      "fingerprint": "25722e4088519258a970f3ee4aac880972de77cdb3ddcc474d7a3d80973eef48",
      "started": "2026-12-13T20:08:03.897Z",
      "wallMs": 47471,
      "calls": [
        {
          "input": 1354,
          "output": 328,
          "cached": 0,
          "readMs": 3118.846,
          "writeMs": 9636.349,
          "tools": [],
          "finish": "stop",
          "ms": 12760
        },
        {
          "input": 3992,
          "output": 43,
          "cached": 0,
          "readMs": 6173.54,
          "writeMs": 1117.306,
          "tools": [
            "glob"
          ],
          "finish": "tool_calls",
          "ms": 7296
        },
        {
          "input": 4052,
          "output": 33,
          "cached": 4034,
          "readMs": 284.23,
          "writeMs": 889.603,
          "tools": [
            "read"
          ],
          "finish": "tool_calls",
          "ms": 1179
        },
        {
          "input": 4132,
          "output": 67,
          "cached": 4084,
          "readMs": 393.837,
          "writeMs": 1729.286,
          "tools": [
            "read",
            "read"
          ],
          "finish": "tool_calls",
          "ms": 2130
        },
        {
          "input": 5153,
          "output": 426,
          "cached": 4198,
          "readMs": 1512.046,
          "writeMs": 11273.346,
          "tools": [
            "edit"
          ],
          "finish": "tool_calls",
          "ms": 12793
        },
        {
          "input": 5595,
          "output": 42,
          "cached": 5578,
          "readMs": 236.893,
          "writeMs": 1102.577,
          "tools": [
            "read"
          ],
          "finish": "tool_calls",
          "ms": 1347
        },
        {
          "input": 6223,
          "output": 144,
          "cached": 5636,
          "readMs": 1214.867,
          "writeMs": 3791.688,
          "tools": [],
          "finish": "stop",
          "ms": 5015
        }
      ],
      "status": "complete",
      "edits": {
        "pool.mjs": "export function createPool(limit) {\n  let active = 0\n  const pending = []\n\n  function insert(job) {\n    let i = pending.length\n    while (i > 0 && pending[i - 1].priority < job.priority) i--\n    pending.splice(i, 0, job)\n  }\n\n  function start(job) {\n    active++\n    let result\n    try {\n      result = job.run()\n    } catch (err) {\n      active--\n      job.reject(err)\n      if (pending.length) start(pending.shift())\n      return\n    }\n    Promise.resolve(result).then(job.resolve, job.reject).then(() => {\n      active--\n      if (pending.length) start(pending.shift())\n    })\n  }\n\n  return function submit(run, { priority = 0, signal } = {}) {\n    return new Promise((resolve, reject) => {\n      if (signal?.aborted) {\n        reject(signal.reason)\n        return\n      }\n\n      const job = { run, resolve, reject, priority }\n\n      if (signal) {\n        const onAbort = () => {\n          const idx = pending.indexOf(job)\n          if (idx !== -1) {\n            pending.splice(idx, 1)\n            reject(signal.reason)\n          }\n        }\n        signal.addEventListener('abort', onAbort, { once: true })\n        job.cleanup = () => signal.removeEventListener('abort', onAbort)\n      }\n\n      if (active < limit) {\n        job.cleanup?.()\n        start(job)\n      } else {\n        insert(job)\n      }\n    })\n  }\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        true,
        true,
        true
      ],
      "reviewAt": 1
    },
    {
      "model": "gauge-q4",
      "client": "review",
      "taskId": "csv",
      "round": 2,
      "fingerprint": "2a7a673a4a72f54c90ec5233688f4706a10550c3ca3be23c85aa450014cd44da",
      "started": "2026-12-13T20:07:10.860Z",
      "wallMs": 73055,
      "calls": [
        {
          "input": 1264,
          "output": 540,
          "cached": 0,
          "readMs": 2870.854,
          "writeMs": 14142.158,
          "tools": [],
          "finish": "stop",
          "ms": 17017
        },
        {
          "input": 4036,
          "output": 70,
          "cached": 0,
          "readMs": 8216.475,
          "writeMs": 1934.853,
          "tools": [
            "glob",
            "glob"
          ],
          "finish": "tool_calls",
          "ms": 10157
        },
        {
          "input": 4134,
          "output": 25,
          "cached": 4105,
          "readMs": 359.49,
          "writeMs": 735.504,
          "tools": [
            "read"
          ],
          "finish": "tool_calls",
          "ms": 1102
        },
        {
          "input": 4206,
          "output": 55,
          "cached": 4158,
          "readMs": 450.468,
          "writeMs": 1444.264,
          "tools": [
            "read",
            "read"
          ],
          "finish": "tool_calls",
          "ms": 1903
        },
        {
          "input": 5416,
          "output": 1358,
          "cached": 4260,
          "readMs": 2027.108,
          "writeMs": 36038.131,
          "tools": [
            "edit"
          ],
          "finish": "length",
          "ms": 38075
        }
      ],
      "status": "budget",
      "edits": {},
      "public": [
        null,
        null,
        null
      ],
      "hidden": [
        null,
        null,
        null,
        null,
        null,
        null
      ],
      "reviewAt": 1
    }
  ],
  "reviewPrompt": "Review the existing draft from another client against the following original issue. Correct any defects you find. If it is already correct, leave the files unchanged. "
}
