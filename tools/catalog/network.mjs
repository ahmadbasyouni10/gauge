import { setTimeout as delay } from 'node:timers/promises'

export const project = 'ahmadbasyouni10/gauge'
export const github = 'https://api.github.com/repos/'
export const hub = 'https://huggingface.co/api/models'
export const scanBudget = 450
export const vllmHost = 'docs.vllm.ai'
const own = github + project + '/'
const docs = new Set([
  'mistral.ai',
  'github.com',
  'huggingface.co',
  'arxiv.org',
  'aider.chat',
  'qwenlm.github.io',
  'www.apache.org',
  'blog.google',
  'learn.chatgpt.com',
  'docs.ollama.com',
  'docs.pi.dev',
  'goose-docs.ai',
  'docs.cline.bot',
  'docs.openhands.dev',
  'hermesagent.com',
  'docs.openclaw.ai',
  'lmstudio.ai',
  vllmHost,
  'docs.nvidia.com',
  'www.swebench.com',
  'www.tbench.ai',
  'livebench.ai',
  'gorilla.cs.berkeley.edu',
  'opencode.ai',
])

// Only these errors can cross the boundary into a public issue or workflow log.
export class Problem extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

// Only a specific HTTP refusal from the review endpoint can leave Git writes usable.
// An uncertain response, exhausted quota or a requested delay must stop all writes.
export class IssueUnavailable extends Problem {}

export function check(condition, reason = 'Unexpected response') {
  if (!condition) throw new Problem(reason)
}

export function pageURL(text) {
  check(typeof text === 'string' && text.length <= 512 &&
    /^https:\/\/[a-z0-9.-]+(?:\/[a-zA-Z0-9._~+@/-]*)?(?:#[a-zA-Z0-9._~+/-]*)?$/.test(text) &&
    !/\/\.{1,2}(?:\/|$)/.test(text), 'Invalid official link')
  const url = new URL(text)
  check(docs.has(url.host) && !/\/(?:resolve|raw|releases\/download)\/|\.gguf$/i.test(url.pathname),
    'Link is outside the approved documentation sites')
  url.hash = ''
  return url.href
}

const maxBytes = 2 * 1024 * 1024
const maxRetryWait = 60_000

function retryDelay(headers) {
  const after = headers.get('retry-after')
  if (after === null) return maxRetryWait
  if (/^\d+$/.test(after)) return Math.max(1, Number(after)) * 1000
  // Allow only canonical HTTP dates. Use the server's clock when available.
  const target = new Date(after)
  const date = headers.get('date')
  if (target.toUTCString() !== after || (date !== null && new Date(date).toUTCString() !== date))
    return Infinity
  return Math.max(1000, target.getTime() - (date === null ? Date.now() : Date.parse(date)))
}

async function json(response, limit = maxBytes) {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new Problem('Missing or oversized response')
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    check(size <= limit, 'Oversized response')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    throw new Problem('Invalid JSON response')
  }
}

const writePaths = {
  POST: /^(?:git\/(?:blobs|trees|commits|refs)|issues)$/,
  PATCH: /^(?:git\/refs\/heads\/gauge-activity|issues\/[1-9]\d*)$/,
}

export function transport({ token, publish = false, send = fetch, pause = delay,
  timeout = 10_000, deadline = 5 * 60_000, budget = scanBudget, reserve = 0 } = {}) {
  const limited = new Set()
  const stop = AbortSignal.timeout(deadline)
  const end = Date.now() + deadline
  let retriedVllm = false
  let retriedTimeout = false

  async function request(url, method = 'GET', body) {
    const page = method === 'HEAD'
    const api = url.startsWith(github)
    const write = method !== 'GET' && !page
    if (page) check(pageURL(url) === url)
    else check((api || url.startsWith(hub + '/') || url.startsWith(hub + '?')) &&
      new URL(url).href === url && !url.includes('#'), 'Unexpected API URL')
    if (write) {
      check(publish && token && url.startsWith(own) &&
        writePaths[method]?.test(url.slice(own.length)) &&
        (url !== own + 'git/refs' || body?.ref === 'refs/heads/gauge-activity') &&
        (url !== own + 'git/refs/heads/gauge-activity' || body?.force === false), 'Write refused')
      await pause(1000)
    }
    const host = new URL(url).host
    check(!limited.has(host), host === vllmHost ? 'Rate limited (skipped)' : 'Rate limited')
    check(--budget >= 0 && !stop.aborted, 'Check budget exhausted')
    const signal = AbortSignal.any([stop, AbortSignal.timeout(timeout)])
    const headers = {
      Accept: page ? 'text/html,application/xhtml+xml' : 'application/json',
      'User-Agent': 'Gauge-catalog',
    }
    if (api) {
      headers.Accept = 'application/vnd.github+json'
      headers['X-GitHub-Api-Version'] = '2026-03-10'
      if (token) headers.Authorization = 'Bearer ' + token
    }
    if (write) headers['Content-Type'] = 'application/json'
    let waitingForHeaders = true
    try {
      const response = await send(url, {
        method, headers, signal, credentials: 'omit', redirect: 'manual',
        referrerPolicy: 'no-referrer', body: write ? JSON.stringify(body) : undefined,
      })
      waitingForHeaders = false
      const { status } = response
      const blocked = status === 429 || (status === 403 &&
        (response.headers.has('retry-after') || response.headers.get('x-ratelimit-remaining') === '0'))
      const remaining = response.headers.get('x-ratelimit-remaining')
      // Keep authenticated capacity for the review issue and activity ref.
      if (blocked || remaining === '0' ||
        (api && token && remaining !== null && Number(remaining) < reserve)) limited.add(host)
      if (publish && url.startsWith(own + 'issues') && !limited.has(host) &&
        !response.headers.has('retry-after') && [403, 410, 500, 502, 503, 504].includes(status)) {
        // A secondary limit can arrive as a 403 without any quota headers.
        // If GitHub supplied a reason, only the Actions permission error qualifies.
        if (status === 403 && response.body) {
          const reason = await json(response)
          check(reason?.message === 'Resource not accessible by integration', 'HTTP 403')
        } else await response.body?.cancel()
        throw new IssueUnavailable('Catalog review issue unavailable (HTTP ' + status + ')', status)
      }
      if (page || !response.ok) await response.body?.cancel()
      // One extra anonymous HEAD for this documentation host in the entire scan.
      // Never shorten a long Retry-After or carry the old attempt's timeout into the wait.
      if (page && host === vllmHost && status === 429 && remaining !== '0' && !retriedVllm && budget > 0) {
        const wait = retryDelay(response.headers)
        if (wait <= maxRetryWait && Date.now() + wait < end) {
          retriedVllm = true
          await pause(wait, undefined, { signal: stop })
          limited.delete(host)
          try {
            return await request(url, 'HEAD')
          } catch (error) {
            limited.add(host)
            throw error
          }
        }
      }
      if (blocked && host === vllmHost) {
        const retry = retriedVllm ? ', retry used' : ''
        throw new Problem('Rate limited (HTTP ' + status + retry + ')', status)
      }
      if (page && status >= 300 && status < 400) return response
      if (!response.ok) throw new Problem(blocked ? 'Rate limited' : 'HTTP ' + status, status)
      // A page of mixed GitHub releases has the same 1 MiB cap as the app.
      const limit = api && url.includes('/releases?') ? 1024 * 1024 : maxBytes
      return page ? response : await json(response, limit)
    } catch (error) {
      if (error instanceof Problem) throw error
      // Share one timeout retry across both link workers. vLLM has its own 429 policy.
      if (page && waitingForHeaders && signal.aborted && !stop.aborted && !retriedTimeout &&
        host !== vllmHost && !limited.has(host) && budget > 0 && Date.now() + timeout < end) {
        retriedTimeout = true
        return request(url, 'HEAD')
      }
      throw new Problem(signal.aborted ? 'Timed out' : 'Connection failed')
    }
  }

  async function page(url) {
    const origin = new URL(url).origin
    for (let hop = 0; hop <= 2; hop++) {
      const response = await request(url, 'HEAD')
      if (response.ok) return response.headers
      const location = response.headers.get('location')
      check(location && /^[a-zA-Z0-9._~+:@/#-]+$/.test(location), 'Unverified redirect')
      let next
      try { next = new URL(location, url) } catch { throw new Problem('Invalid redirect') }
      check(next.origin === origin, 'Cross-site redirect')
      url = pageURL(next.href)
    }
    throw new Problem('Too many redirects')
  }

  return { request, page, own: (path, ...args) => request(own + path, ...args) }
}
