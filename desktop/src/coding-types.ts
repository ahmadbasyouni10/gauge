import type { Grade, Machine } from './types.js'

export interface Repair {
  id: string
  title: string
  publicTotal: number
  hiddenTotal: number
  fingerprint: string
}

export interface Attempt {
  taskId: string
  at: number
  status: string
  round: number
  wallMs: number
  edited: boolean
  solved: boolean
  publicPassed: number
  hiddenPassed: number
  output: number
  calls: number
  interruptedMs?: number | null
}

export interface Pairing {
  modelId: string
  title: string
  quant: string
  identity: string
  layers: number
  cpuExperts: number
  client: {id: string, title: string, version: string, mode: string}
  reliable: number
  solved: number
  attempts: number
  wallMs: number
  medianMs: number
  outcomes: Attempt[]
}

export interface Comparison {
  report: {
    study: {
      id: string
      at: number
      engine: string
      hardware: string
      context: number
      rounds: number
      environment: string
      cache: string
      policy: {tokens: number, seconds: number, calls: number, temperature: number, seed: number}
      tasks: Repair[]
      rows: Pairing[]
    }
    local: {
      machine: Machine
      workingSetMiB: number | null
      threads: number
      build: string
      sha256: string
      protocol: string
    }
  }
  advice: {
    sameDriver: boolean
    sameApps: boolean
    pick: number | null
    order: number[]
    grades: Grade[]
  }
  blocked: string | null
  missing: boolean
  mapped: boolean
  clients: boolean
}

export interface EditStatus {
  editId: string
  stopping: boolean
  phase: 'checking' | 'verifying' | 'loading' | 'editing'
}
export interface Snippet { source: string, instruction: string }
export interface Pair { model: string, client: string }
export interface Target { study: string, pair: Pair, allowMapped: boolean }
export interface Proposal {
  pair: Pair
  suggestion: {
    status: 'complete' | 'budget' | 'timeout' | 'out of scope' | 'unchanged'
    text: string | null
    wallMs: number
    calls: number
  }
}
