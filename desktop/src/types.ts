export interface Adapter {
  name: string
  backend: string
  index: number
  vendor: string
  total: number | null
  free: number | null
  used: number | null
  temperature: number | null
  utilization: number | null
  thermalLimit: number | null
  fan: number | null
  watts: number | null
  hwThermalSlowdown?: boolean
  swThermalSlowdown?: boolean
  driver: string | null
}

export interface Machine {
  unavailable?: boolean
  at: number
  platform: string
  arch: string
  cpu: string
  gpus: Adapter[]
  /** Position in this live sample's gpus array. Null when the planner found no eligible card. */
  preferredGpu?: number | null
  unified: boolean
  threads: number
  ramTotal: number
  ramAvailable: number | null
  diskAvailable: number | null
  apps: string[]
  appsKnown?: boolean
  busy: boolean
}

export interface Variant {
  id: string
  title: string
  family: string
  repo: string
  revision: string
  source: string
  updated: string
  quant: string
  license: string
  architecture: string
  layers: number
  kvBytes: number
  experts: number
  files: {name: string, source: string, sha256: string, bytes: number}[]
}

export type Priority = 'balanced' | 'speed' | 'quality' | 'quiet'
export type ChatLevel = 'quick' | 'standard' | 'deep'
export type Task = 'json' | 'tools' | 'math' | 'recall'
export type Level = ChatLevel | Task
export type Grade = 'cooking' | 'simmering' | 'cooked' | 'ungraded'
export interface Verdict {
  grade: Grade
  reason: 'passed' | 'slow' | 'late' | 'firstUnknown' | 'verySlow' | 'failed' | 'speedOnly' | 'incomplete' | 'placement'
  passed: number
  expected: number
}

export interface Choices {
  repairEngine?: boolean
  level: Level
  priority: Priority
  reserve: boolean
  context: number
  selected: string | null
  layers: number | null
}

export interface Sample {
  ms: number
  unavailable?: boolean
  ramAvailable: number | null
  vramFree: number | null
  vramUsed: number | null
  temperature: number | null
  utilization: number | null
  fan: number | null
  watts: number | null
  thermalSlowdown?: boolean
  busy: boolean
}

export interface BufferReading {
  hostMib?: number
  deviceMib?: number
}

export interface Trace {
  startedAt: number
  promptMs: number
  finishedMs?: number
  doneMs: number
  energy?: {fromMs: number, mj: number}
  ramTotal: number | null
  vramTotal: number | null
  unified: boolean
  thermalLimit: number | null
  fanTarget?: boolean
  placement: {ms: number, gpuLayers: number, totalLayers: number} | null
  modelBuffers?: {hostMib: number, deviceMib: number}
  kvBuffers?: BufferReading
  recurrentBuffers?: BufferReading
  load: {ms: number, fraction: number}[]
  samples: Sample[]
  deltaMs: number[]
  tokenMs?: number[]
}

export interface Run {
  repeatOf?: string
  reportedLayers?: number | null
  memoryChange?: {ramBytes?: number | null, vramBytes?: number | null} | null
  hasTrace?: boolean
  trace?: Trace
  id: string
  at: number
  identity: string
  title: string
  quant: string
  method: string
  build: string
  cpu: string
  gpu: string
  backend: string
  threads: number
  layers: number
  cpuExperts: number | null
  cache: string
  context: number | null
  depth: number
  prompt: number
  output: number
  repeats: number
  prefill: number
  decode: number
  firstMs: number | null
  loadMs: number | null
  elapsedMs?: number | null
  temperature: number | null
  apps: string[]
  environment?: {
    platform: string
    arch: string
    threads: number
    driver: string | null
    status: 'stable' | 'unknown' | 'changed' | 'conflict' | 'device' | 'missing'
  }
  checkLevel?: Level
  checkMs?: number
  verdict?: Verdict
  checks: {name: string, passed: boolean, detail: string}[]
}

export interface Setup {
  model: Variant
  backend: string
  gpu: string | null
  layers: number
  cpuExperts: number
  threads: number
  context: number
  cache: string
  installed: boolean
  modelBytes: number
  resumableBytes?: number
  runtimeBytes: number
  localCopyBytes?: number
  runtimeId: string
  alternateEngine?: boolean
  bundledCpu?: boolean
  graphicsIssue?: string
  gpuNeeded: number
  ramNeeded: number
  contextMemory?: ContextMemory
  cacheProfileDate?: string
  loadingRam?: number
  layout?: { asOf: string, hostBytes: number, mappedBytes: number }
  reserveGpu: number
  reserveRam: number
  diskNeeded: number
  blocked: string | null
  failedChecks?: boolean
  checkRunId?: string
  last: Run | null
  /** Only present when last supplied the writing speed used for ranking. */
  timing?: 'tooSlow' | 'usable' | 'responsive'
}

export interface HistoryPage {
  runs: Run[]
  next: string | null
  skipped: number
  reviewable: Record<string,string>
}

export interface ContextMemory {
  hostKv: number
  deviceKv: number
  hostState: number
  deviceState: number
}

export interface Point {
  gpuNeeded: number
  ramNeeded: number
  contextMemory?: ContextMemory
  reserveGpu: number
  reserveRam: number
  blocked: string | null
  measurement: string | null
  previous?: string[]
}

export interface Projection {
  gpu: string | null
  backend: string | null
  auto: number
  points: Point[]
  files: {id: string, title: string, quant: string, bytes: number, identity: string}[]
}

export interface Home {
  alternative?: { checks: string, writing: string }
  smaller?: { id: string, title: string, quant: string, identity: string }
  repeatOf?: string
  coding?: import('./coding-types.js').Comparison
  projection: Projection
  machine: Machine
  choices: Choices
  setup: Setup
  indexed: number
  fits: number
  noGoodChat?: boolean
  chatFailureId?: string
  otherSetupId?: string
  ruledOutChat?: number
  localReviewId?: string
  reviewable?: Record<string,string>
  measured: number
  imported?: number
  catalogDate: string
  publisherCheckedAt?: number
  history: Run[]
}
