import { appendFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { THREAD_IDLE_SUSPEND_DEFAULT_MINUTES } from '../../shared/threadLimits'
import type { AgentProcessRole, ResourceSnapshot } from '../../shared/types/resources'
import type { ThreadProvider } from '../../shared/types/thread'

export type ResourceLoad = ThreadProvider | 'codex-claude'

export function conversationProviders(load: ResourceLoad, count: number): ThreadProvider[] {
  if (![1, 2, 4, 8].includes(count)) throw Error('Choose a supported batch size')
  if (load === 'codex-claude' && count < 2) throw Error('Mixed batch needs both providers')
  return Array.from({ length: count }, (_, index) =>
    load === 'codex-claude' ? (index % 2 === 0 ? 'codex' : 'claude') : load)
}

type RoleCounters = {
  role: AgentProcessRole; processes: number; memoryBytes: number; privateResidentBytes?: number; pssBytes?: number
}

export type AgentCostGroup = {
  kind: string; conversation?: number; instance?: number; processes: number; memoryBytes: number
  privateResidentBytes?: number; agentRoles?: RoleCounters[]
}

// Conversation indexes are scoped to this provider run. Instance ordinals
// are local to the active or idle window and identify roots, not child PIDs.
// They cannot distinguish OS reuse of a root PID. Use each role's actual
// counters at peak RSS. The monitor gives role totals per process tree, never
// divide them by PID count or combine private/PSS counters from different times.
export function roleCosts(samples: readonly { at: number; partial: boolean; warming: boolean; groups: AgentCostGroup[] }[]) {
  const peaks = new Map<string, { conversation: number; instance?: number; at: number } & RoleCounters>()
  let complete = 0
  let missingRoles = 0
  for (const sample of samples) {
    if (sample.partial || sample.warming) continue
    complete++
    for (const { conversation, instance, agentRoles } of sample.groups) {
      if (conversation === undefined) continue
      if (!agentRoles?.length) missingRoles++
      for (const row of agentRoles ?? []) {
        const key = conversation + '/' + instance + '/' + row.role
        const previous = peaks.get(key)
        if (!previous || row.memoryBytes > previous.memoryBytes) {
          const { role, processes, memoryBytes, privateResidentBytes, pssBytes } = row
          peaks.set(key, { conversation, instance, at: sample.at, role, processes, memoryBytes, privateResidentBytes, pssBytes })
        }
      }
    }
  }
  return { complete, missingRoles, peaks: [...peaks.values()] }
}

const interval = 5000
const maxGap = 30_000

export function idleWindow(mode: string | undefined) {
  if (!mode) return
  if (mode === 'owner-control') return { ttl: 0, duration: 2 * 60_000 }
  if (!['default', 'short', 'control', 'short-control'].includes(mode)) throw Error('Unknown OXE_RESOURCE_IDLE_WINDOW')
  const minutes = mode.startsWith('short') ? 5 : THREAD_IDLE_SUSPEND_DEFAULT_MINUTES
  // Each control spans the same wall time as its enabled arm, including two one-minute sweeps.
  return { ttl: mode.endsWith('control') ? 0 : minutes, duration: (minutes + 2) * 60_000 }
}

// Keep raw identifiers in memory only. Missing private/PSS counters remain absent.
export function idlePoint(snapshot: ResourceSnapshot, ids: readonly string[], instances = new Map<number, number>()) {
  const { at, partial, warming, availableMemory, memoryBytes, privateResidentBytes, pssBytes, processes, cpuPercent } = snapshot
  const seen = new Set<number>()
  const groups = snapshot.groups.map(group => {
    if (group.pids.length !== group.processes) throw Error('Incomplete group membership')
    for (const pid of group.pids) {
      if (seen.has(pid)) throw Error('Repeated process attribution')
      seen.add(pid)
    }
    const index = group.kind === 'agent' && group.threadId ? ids.indexOf(group.threadId) : -1
    if (index >= 0 && !instances.has(group.rootPid)) instances.set(group.rootPid, instances.size)
    return { kind: group.kind, conversation: index < 0 ? undefined : index, reason: group.idleReason,
      instance: index < 0 ? undefined : instances.get(group.rootPid),
      processes: group.processes, memoryBytes: group.memoryBytes, privateResidentBytes: group.privateResidentBytes,
      pssBytes: group.pssBytes, cpuPercent: group.cpuPercent,
      agentRoles: group.agentRoles?.map(({ role, processes, memoryBytes, privateResidentBytes, pssBytes }) =>
        ({ role, processes, memoryBytes, privateResidentBytes, pssBytes })) }
  })
  if (seen.size !== processes) throw Error('Inconsistent process totals')
  return { at, partial, warming, availableMemory, memoryBytes, privateResidentBytes, pssBytes,
    pssProcesses: snapshot.pssProcesses, pssSampledAt: snapshot.pssSampledAt, processes, cpuPercent, groups }
}

export function idleCoverage(start: number, count: number) {
  let simultaneous = false
  let previous = -1
  let lastComplete = start
  let valid = 0
  let remaining = count
  return {
    accept(point: ReturnType<typeof idlePoint>, now: number) {
      if (now - lastComplete > maxGap || now < lastComplete) throw Error('Idle coverage interrupted')
      if (point.availableMemory > 0 && point.availableMemory < 3 * 1024 ** 3) throw Error('Low memory during idle observation')
      if (point.at <= previous || point.at < start || point.at > now || now - point.at > maxGap) return false
      previous = point.at
      if (!point.partial && !point.warming) {
        const current = new Set<number>()
        for (const group of point.groups) if (group.conversation !== undefined) {
          current.add(group.conversation)
        }
        remaining = current.size
        if (remaining === count) simultaneous = true
        lastComplete = point.at
        valid++
      }
      return true
    },
    finish(end: number) {
      if (end - lastComplete > maxGap || valid < Math.ceil((end - start) / interval * 0.8)) throw Error('Insufficient idle coverage')
      if (!simultaneous) throw Error('Not all conversation owners were observed')
      return { valid, remaining }
    }
  }
}

export async function recordIdleWindow(page: Page, ids: string[], config: NonNullable<ReturnType<typeof idleWindow>>, path: string, provider: ResourceLoad) {
  const start = Date.now()
  const deadline = start + config.duration
  const coverage = idleCoverage(start, ids.length)
  const instances = new Map<number, number>()
  const record = (value: object) => appendFileSync(path, JSON.stringify(value) + '\n')
  record({ event: 'start', start, provider, count: ids.length, providers: conversationProviders(provider, ids.length), ...config })
  let first: ReturnType<typeof idlePoint> | undefined
  let last: ReturnType<typeof idlePoint> | undefined
  // Poll diagnostics only. Reading thread history during the idle interval could affect the experiment.
  while (Date.now() < deadline) {
    const before = Date.now()
    const snapshot = await page.evaluate(() => window.oxe.diagnostics.resourceUsage?.())
    if (!snapshot) throw Error('Resource monitor unavailable')
    const point = idlePoint(snapshot, ids, instances)
    if (coverage.accept(point, Date.now())) {
      record({ event: 'sample', ...point })
      if (!point.warming && !point.partial) {
        first ??= point
        last = point
      }
    }
    await new Promise(resolve => setTimeout(resolve, Math.max(0, Math.min(deadline, before + interval) - Date.now())))
  }
  const summary = coverage.finish(Date.now())
  const suspended = await page.evaluate(async ids => {
    const list = await window.oxe.thread!.list()
    return ids.filter(id => list.some(t => t.id === id && t.connection?.suspendedAt !== undefined)).length
  }, ids)
  const result = { provider, ...summary, suspended,
    firstRoleCosts: roleCosts(first ? [first] : []), lastRoleCosts: roleCosts(last ? [last] : []) }
  record({ event: 'end', ...result })
  console.log('idle-window', JSON.stringify(result))
  if (config.ttl ? suspended !== ids.length || summary.remaining !== 0 : suspended !== 0 || summary.remaining !== ids.length) {
    throw Error('Suspension and process ownership did not match the configured policy')
  }
}
