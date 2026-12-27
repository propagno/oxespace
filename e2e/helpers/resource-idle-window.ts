import { appendFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { THREAD_IDLE_SUSPEND_DEFAULT_MINUTES } from '../../shared/threadLimits'
import type { ResourceSnapshot } from '../../shared/types/resources'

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
export function idlePoint(snapshot: ResourceSnapshot, ids: readonly string[]) {
  const { at, partial, warming, availableMemory, memoryBytes, privateResidentBytes, pssBytes, processes, cpuPercent } = snapshot
  const seen = new Set<number>()
  const groups = snapshot.groups.map(group => {
    if (group.pids.length !== group.processes) throw Error('Incomplete group membership')
    for (const pid of group.pids) {
      if (seen.has(pid)) throw Error('Repeated process attribution')
      seen.add(pid)
    }
    const index = group.kind === 'agent' && group.threadId ? ids.indexOf(group.threadId) : -1
    return { kind: group.kind, conversation: index < 0 ? undefined : index, reason: group.idleReason,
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
  const observed = new Set<number>()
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
          observed.add(group.conversation)
        }
        remaining = current.size
        lastComplete = point.at
        valid++
      }
      return true
    },
    finish(end: number) {
      if (end - lastComplete > maxGap || valid < Math.ceil((end - start) / interval * 0.8)) throw Error('Insufficient idle coverage')
      if (observed.size !== count) throw Error('Not all conversation owners were observed')
      return { valid, remaining }
    }
  }
}

export async function recordIdleWindow(page: Page, ids: string[], config: NonNullable<ReturnType<typeof idleWindow>>, path: string) {
  const start = Date.now()
  const deadline = start + config.duration
  const coverage = idleCoverage(start, ids.length)
  const record = (value: object) => appendFileSync(path, JSON.stringify(value) + '\n')
  record({ event: 'start', start, count: ids.length, ...config })
  // Poll diagnostics only. Reading thread history during the idle interval could affect the experiment.
  while (Date.now() < deadline) {
    const before = Date.now()
    const snapshot = await page.evaluate(() => window.oxe.diagnostics.resourceUsage?.())
    if (!snapshot) throw Error('Resource monitor unavailable')
    const point = idlePoint(snapshot, ids)
    if (coverage.accept(point, Date.now())) record({ event: 'sample', ...point })
    await new Promise(resolve => setTimeout(resolve, Math.max(0, Math.min(deadline, before + interval) - Date.now())))
  }
  const summary = coverage.finish(Date.now())
  const suspended = await page.evaluate(async ids => {
    const list = await window.oxe.thread!.list()
    return ids.filter(id => list.some(t => t.id === id && t.connection?.suspendedAt !== undefined)).length
  }, ids)
  record({ event: 'end', ...summary, suspended })
  console.log('idle-window', { ...summary, suspended })
  if (config.ttl ? suspended !== ids.length || summary.remaining !== 0 : suspended !== 0 || summary.remaining !== ids.length) {
    throw Error('Suspension and process ownership did not match the configured policy')
  }
}
