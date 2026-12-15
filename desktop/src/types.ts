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
  driver: string | null
}

export interface Machine {
  at: number
  platform: string
  arch: string
  cpu: string
  gpus: Adapter[]
  unified: boolean
  threads: number
  ramTotal: number
  ramAvailable: number | null
  diskAvailable: number | null
  apps: string[]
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
export interface Choices {
  priority: Priority
  reserve: boolean
  context: number
  selected: string | null
  layers: number | null
}

export interface Run {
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
  runtimeBytes: number
  runtimeId: string
  gpuNeeded: number
  ramNeeded: number
  reserveGpu: number
  reserveRam: number
  diskNeeded: number
  blocked: string | null
  failedChecks?: boolean
  last: Run | null
}

export interface Point {
  gpuNeeded: number
  ramNeeded: number
  reserveGpu: number
  reserveRam: number
  blocked: string | null
  measurement: string | null
}

export interface Projection {
  gpu: string | null
  backend: string | null
  auto: number
  points: Point[]
  files: {id: string, title: string, quant: string, bytes: number}[]
}

export interface Home {
  projection: Projection
  machine: Machine
  choices: Choices
  setup: Setup
  indexed: number
  fits: number
  measured: number
  catalogDate: string
  history: Run[]
}
