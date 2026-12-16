import { findGpu } from './format.js'
import type { Machine, Run, Variant } from './types.js'

// The publisher can reopen a search. It never identifies the file.
export type FileKey = Pick<Run,'identity'|'quant'> & {publisher?:string}

export function fileKey(model: Variant): FileKey {
  return {identity:model.files.map(f=>f.sha256).join('.'),quant:model.quant,
    publisher:model.id.startsWith('hub-') ? model.repo : undefined}
}

export function matchesFile(key: FileKey, model: Variant) {
  return key.quant === model.quant && key.identity === fileKey(model).identity
}

function sameSet(a: string[], b: string[]) {
  return a.length === b.length && new Set(a).size === a.length && a.every(app => b.includes(app))
}

type Conditions = Pick<Machine,'platform'|'arch'|'threads'|'cpu'|'apps'> & {driver: string | null | undefined}

function known(value?: string | null) {
  return !!value?.trim() && !/^(unknown|n\/a|none|unavailable|not available)$/i.test(value.trim())
}

function compareConditions(trial: Run, other: Conditions) {
  const e = trial.environment
  if (!e) return 'legacy'
  if (e.status !== 'stable') return e.status
  if (!known(e.platform) || e.platform !== other.platform || !known(e.arch) || e.arch !== other.arch ||
      !known(trial.cpu) || trial.cpu !== other.cpu || !e.threads || e.threads !== other.threads) return 'host'
  if (!sameSet(trial.apps,other.apps)) return 'different'
  if (trial.backend === 'cpu') return 'match'
  // Metal and Vulkan can omit the version on both sides. An ambiguous
  // adapter (undefined) or one missing version is never a match.
  if (e.driver === null && other.driver === null &&
      (trial.backend === 'metal' || trial.backend === 'vulkan')) return 'unreported'
  if (!known(e.driver) || !known(other.driver)) return 'driverUnknown'
  return e.driver === other.driver ? 'match' : 'driverChanged'
}

export function appStatus({machine}: {machine: Machine}, trial: Run) {
  if (machine.unavailable || !machine.appsKnown) return 'noScan'
  const driver = trial.backend === 'cpu' ? null : findGpu(machine,trial)?.driver
  return compareConditions(trial,{...machine,driver})
}

function matched(status: ReturnType<typeof appStatus>) {
  return status === 'match' || status === 'unreported'
}

export function sameApps(index: {machine: Machine}, trial: Run) {
  return matched(appStatus(index,trial))
}

export function comparableApps(a: Run, b: Run) {
  // Older writing tests saved launch categories only. Keep their answer
  // checks separate from monitored tests and their speeds out of Top.
  if (!b.environment) return !a.environment && sameSet(a.apps,b.apps)
  return b.environment.status === 'stable' &&
    matched(compareConditions(a,{...b.environment,cpu:b.cpu,apps:b.apps}))
}
