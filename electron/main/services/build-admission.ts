import { freemem, totalmem } from 'node:os'
import type { BatchKind } from '../../../shared/batch-command'
import type { ResourceSnapshot } from '../../../shared/types/resources'
import { memoryFloor } from './resource-pressure'

const MiB = 1024 ** 2
const freshMs = 7500
interface Reservation {
  bytes: number; start: number; measured?: number; at?: number
  frames: number; complete: number; peak?: number; minimum?: number; combinedPeak?: number
}
const observing = new Map<string, Reservation>()
let sample: (() => Promise<unknown>) | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let sampling = false

// A single observer across all calibrated jobs. Reuse the monitor's in-flight
// request and cache, even when no renderer is subscribed. Never block launch.
function schedule(delay: number): void {
  if (!sample || timer || sampling || !observing.size) return
  timer = setTimeout(async () => {
    timer = undefined
    if (!sample || !observing.size) return
    sampling = true
    try { await sample() } catch { /* missing evidence cannot grant capacity */ }
    finally { sampling = false; schedule(2000) }
  }, delay)
  timer.unref()
}

export function installBuildSampler(read: () => Promise<unknown>): () => void {
  sample = read
  schedule(250)
  return () => {
    if (sample !== read) return
    sample = undefined
    clearTimeout(timer)
    timer = undefined
  }
}

export function observeBuildMemory(snapshot: ResourceSnapshot): void {
  if (!observing.size || !Number.isSafeInteger(snapshot.at)) return
  const jobs = new Map(snapshot.groups.filter(g => g.kind === 'job' && g.jobId).map(g => [g.jobId, g]))
  let combined = 0
  let covered = 0
  for (const [id, reservation] of observing) {
    if (snapshot.at < reservation.start || (reservation.at !== undefined && snapshot.at <= reservation.at)) continue
    reservation.frames++
    reservation.at = snapshot.at
    reservation.measured = undefined
    const bytes = jobs.get(id)?.privateResidentBytes
    if (snapshot.partial || snapshot.warming || bytes === undefined || !Number.isSafeInteger(bytes) || bytes < 0) continue
    reservation.measured = bytes
    combined += bytes
    covered++
    reservation.peak = Math.max(reservation.peak ?? 0, bytes)
    reservation.complete++
    const free = snapshot.availableMemory
    if (Number.isSafeInteger(free) && free >= 0 && free <= snapshot.systemMemory) {
      reservation.minimum = Math.min(reservation.minimum ?? free, free)
    }
  }
  // Never sum individual peaks from different frames, or silently omit a
  // reservation whose tree closed while the OS sample was in flight.
  if (covered === observing.size && Number.isSafeInteger(combined)) {
    for (const r of observing.values()) r.combinedPeak = Math.max(r.combinedPeak ?? 0, combined)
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
  let incomplete = false
  for (const active of observing.values()) {
    const at = active.at ?? active.start
    if (now < at || now - at > freshMs) return 'unknown'
    // A reservation is an estimate, not evidence that a second job can overlap.
    // A peak above it invalidates calibration until the entire child tree closes.
    if (active.peak !== undefined && active.peak > active.bytes) return 'wait'
    if (active.measured === undefined) incomplete = true
    needed += Math.max(0, active.bytes - (active.measured ?? 0))
  }
  return available < needed ? 'wait' : incomplete ? 'unknown' : 'fit'
}

// Reserve the full budget synchronously at spawn. Only measured consumption
// may offset it during a second admission, and only until the sample expires.
export function observeBuildStart(id: string, bytes: number) {
  const reservation: Reservation = { start: Date.now(), bytes, frames: 0, complete: 0 }
  observing.set(id, reservation)
  schedule(250)
  return () => {
    if (observing.get(id) !== reservation) return
    observing.delete(id)
    if (!observing.size) {
      clearTimeout(timer)
      timer = undefined
    }
    return {
      durationMs: Math.max(0, Date.now() - reservation.start),
      budgetMiB: bytes / MiB, frames: reservation.frames, privateFrames: reservation.complete,
      peakPrivateMiB: reservation.peak === undefined ? undefined : Math.ceil(reservation.peak / MiB),
      peakBatchMiB: reservation.combinedPeak === undefined ? undefined : Math.ceil(reservation.combinedPeak / MiB),
      minFreeMiB: reservation.minimum === undefined ? undefined : Math.floor(reservation.minimum / MiB)
    }
  }
}
