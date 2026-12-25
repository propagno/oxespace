import { freemem, totalmem } from 'node:os'
import type { BatchKind } from '../../../shared/batch-command'
import type { ResourceSnapshot } from '../../../shared/types/resources'
import { memoryFloor } from './resource-pressure'

const MiB = 1024 ** 2
const freshMs = 7500
interface Reservation { bytes: number; start: number; measured?: number; at?: number }
const observing = new Map<string, Reservation>()

// Reuse only the native collector's fully attributed private counters. No new polling.
export function observeBuildMemory(snapshot: ResourceSnapshot): void {
  if (!observing.size || snapshot.partial) return
  for (const group of snapshot.groups) {
    if (group.kind !== 'job' || !group.jobId || group.privateResidentBytes === undefined) continue
    const reservation = observing.get(group.jobId)
    if (reservation && snapshot.at >= reservation.start) {
      reservation.measured = group.privateResidentBytes
      reservation.at = snapshot.at
    }
  }
}

export function buildBudget(kind: BatchKind, env: NodeJS.ProcessEnv = process.env): number | undefined {
  const budgets: Record<BatchKind, string> = {
    build: 'OXESPACE_BUILD_BUDGET_MIB',
    typecheck: 'OXESPACE_TYPECHECK_BUDGET_MIB',
    test: 'OXESPACE_TEST_BUDGET_MIB'
  }
  const value = env[budgets[kind]]
  if (value && /^[1-9][0-9]{0,5}$/.test(value)) return Number(value) * MiB
}

export function assessBuild(bytes?: number, available = freemem(), total = totalmem(), now = Date.now()) {
  if (!bytes || !Number.isSafeInteger(available) || !Number.isSafeInteger(total)
    || total <= 0 || available < 0 || available > total) return 'unknown'
  let needed = memoryFloor(total) + bytes
  for (const active of observing.values()) {
    if (now < active.start || now - (active.at ?? active.start) > freshMs) return 'unknown'
    needed += Math.max(0, active.bytes - (active.measured ?? 0))
  }
  return available < needed ? 'wait' : 'fit'
}

// Only the observation mode can overlap eligible jobs. The pilot holds an exclusive
// slot through child close, so it never subtracts an active job a second time.
export function observeBuildStart(id: string, bytes: number): () => void {
  observing.set(id, { start: Date.now(), bytes })
  return () => { observing.delete(id) }
}
