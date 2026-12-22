import type { EditStatus, Proposal, Snippet, Target } from './coding-types.js'
import type { GraphTrace } from './xray.js'
import type { Index } from './explore-data.js'
import type { Lookup, MemoryRequest, Publication } from './publisher-view.js'
import type { Preview } from './rigs.js'
import type { Comparison } from './conditions.js'
import type { Measured } from './board.js'
import type { Source, Ticket } from './ticket.js'
import type { measureDisplay } from './display.js'
import type { Choices, HistoryPage, Home, Machine, Run, Trace } from './types.js'
import { findGpu } from './format.js'
import { fileKey } from './matching.js'

type Args = Record<string, unknown> | Uint8Array

declare global {
  interface Window {
    __TAURI__?: { core: { invoke<T>(command: string, args?: Args): Promise<T> } }
  }
}

export type Job = 'test' | 'chat' | 'xray'
export interface Status {
  job?: Job | null
  sessionId?: string
  graph?: GraphTrace
  stage: 'idle' | 'preflight' | 'runtime' | 'device' | 'file' | 'verify' | 'load' | 'prompt' | 'generate' |
         'check' | 'saving' | 'complete' | 'ready' | 'reply' | 'cancelled' | 'failed' | 'stopping'
  fraction: number | null
  /** The recorder's latest reading, only while a model loads. */
  machine?: Machine
  output: string
  replyId?: number | null
  idleWarning?: boolean
  truncated?: boolean
  retryDownload?: boolean
  interruption?: 'game' | 'modelCopy' | 'runtimeCopy' | 'graphics'
  run: Run | null
  previousFailure?: Run
  error: string | null
}
function call<T>(command: string, args?: Args): Promise<T> {
  if (!window.__TAURI__) return Promise.reject('Open the installed Gauge app to read your computer.')
  return window.__TAURI__.core.invoke<T>(command, args)
}

function home(choices:Choices):Promise<Home>
function home(choices:Choices, repeatOf:string):Promise<Home|null>
function home(choices:Choices, repeatOf?:string) {
  return call<Home|null>('home', {choices,repeatOf})
}

// Only the engine that failed needs a separate copy. A switch between
// graphics backends can first become visible in the new machine reading.
async function review(choices:Choices, source?:Home):Promise<Home> {
  if (!choices.repairEngine) return home(choices)
  const ordinary = {...choices,repairEngine:false}
  const target = source?.setup
  if (!target || choices.selected !== target.model.id || choices.layers == null ||
      (choices.layers === 0) !== (target.backend === 'cpu')) return home(ordinary)
  const quote = await home(choices)
  return quote.setup.backend === target.backend ? quote : home(ordinary)
}

function quotedAdapter({machine, setup}: Home) {
  const gpu = findGpu(machine, setup)
  if (!gpu) return
  const { index, vendor, driver, total } = gpu
  return { index, vendor, driver, total }
}

// A successful Stop only signals cancellation. The native reader owns its
// one slot until the actual browse or discover reply, even across navigation.
let reading: Promise<void> | undefined
const modelScans = new Set<Promise<unknown>>()
function read<T>(id: string|null, response: Promise<T>) {
  if (id!==null) {
    function release() { if (reading===done) reading = undefined }
    const done = response.then(release,release)
    reading = done
  }
  return response
}

export const api = {
  home,
  review,
  pendingModelScans: () => modelScans.size ? Promise.allSettled(modelScans) : undefined,
  pendingRefresh: () => reading,
  browse: (choices: Choices, refreshId: string | null = null) =>
    read(refreshId,call<Index>('browse', {choices, refreshId})),
  discover: (query:Lookup, refreshId:string | null=null, memory?:MemoryRequest) =>
    read(refreshId,call<Publication|null>('discover',{query,refreshId,...(memory && {memory})})),
  reserveRefresh: () => call<string>('reserve_refresh'),
  cancelRefresh: (id: string) => call<void>('cancel_refresh', {id}),
  openSource: (url: string) => call<void>('open_source', {url}),
  previewRig: (id: string) => call<Preview>('preview_rig', {id}),
  rendered: (ready: boolean, completed = false, reason?: string, display?: Awaited<ReturnType<typeof measureDisplay>>, runId?: string) =>
    call<'trial' | 'smallTrial' | 'defaultTrial' | 'display' | 'explore' | null>(
      'rendered', { ready, completed, reason, display, ...(runId ? {runId} : {}) }),
  simulate: (profile: string, choices: Choices) => call<Home>('simulate', { profile, choices }),
  board: () => call<Measured>('board'),
  history: (after: string | null) => call<HistoryPage>('history_page', {after}),
  replay: (id: string) => call<Trace | null>('replay', { id }),
  compareApps: (id: string) => call<Comparison>('compare_apps', { id }),
  previewTicket: (source: Source) => call<Ticket>('preview_ticket', { source }),
  saveTicket: (pixels: Uint8Array) => call<boolean>('save_ticket', pixels),
  reserveEdit: () => call<string>('reserve_edit'),
  editStatus: () => call<EditStatus | null>('edit_status'),
  stopEdit: (editId: string) => call<void>('stop_edit', {editId}),
  suggest: (editId: string, target: Target, snippet: Snippet) =>
    call<Proposal>('suggest', {editId, target, snippet}),
  sample: () => call<Machine>('sample'),
  start: (h: Home, job: Job) => call<void>('start', { offer: {
    ...(job==='test' && h.repeatOf ? { repeatOf:h.repeatOf } : {}),
    choices: h.choices, apps: h.machine.apps, appsKnown: h.machine.appsKnown, model: h.setup.model.id, backend: h.setup.backend,
    identity: h.setup.model.files.map(file => file.sha256).join('.'),
    sources: h.setup.model.files.map(file =>
      `https://huggingface.co/${h.setup.model.repo}/resolve/${h.setup.model.revision}/${file.source}`),
    localCopyBytes: h.setup.localCopyBytes ?? 0,
    gpu: h.setup.gpu, layers: h.setup.layers, threads: h.setup.threads, runtime: h.setup.runtimeId,
    adapter: quotedAdapter(h),
    modelBytes: h.setup.modelBytes, runtimeBytes: h.setup.runtimeBytes, job,
    ramNeeded: h.setup.ramNeeded, gpuNeeded: h.setup.gpuNeeded, loadingRam: h.setup.loadingRam,
    reserveRam: h.setup.reserveRam, reserveGpu: h.setup.reserveGpu,
    diskNeeded: h.setup.diskNeeded,
    alternateEngine: h.setup.alternateEngine ?? false,
  }}),
  folder: (source: 'models' | 'results', home?: Home, replacing?: string) => {
    const model = home?.setup.model
    const selected = source === 'models' && model?.id.startsWith('hub-') && home?.choices.selected === model.id
      ? {id:model.id, identity:fileKey(model).identity} : undefined
    const response = call<null | {added: number, duplicates: number, skipped: number}>('choose_folder',
      {source, replacing:replacing ?? null, ...(selected && {selected})})
    if (source === 'models') {
      const done = () => modelScans.delete(response)
      modelScans.add(response)
      void response.then(done,done)
    }
    return response
  },
  status: () => call<Status>('status'),
  stop: (sessionId: string) => call<void>('stop', { sessionId }),
  typing: (sessionId: string) => call<void>('typing', { sessionId }),
  send: (sessionId: string, text: string, replyId: number) => call<void>('send', { sessionId, text, replyId }),
}
