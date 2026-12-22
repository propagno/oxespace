import { channel } from 'node:diagnostics_channel'
import type { DiagnosticsMetrics } from '../../../../shared/types/diagnostics'
import { collectMetrics, type MetricsSources } from './metrics'

const timing = channel('oxespace.diagnostics.sample')
const STORAGE_TTL_MS = 60_000
type Storage = DiagnosticsMetrics['storage']

/**
 * One sampler per diagnostics runtime. Watchers can reuse a disk measurement
 * for a minute. Explicit exports and summaries still ask for fresh storage.
 * Only readers already waiting for the same scan share its promise.
 */
export function createMetricsSampler(sources: MetricsSources, now = Date.now) {
  let storage: { at: number; value: Storage } | undefined
  let scanning: Promise<Storage> | undefined
  let watching: Promise<DiagnosticsMetrics> | undefined

  function readStorage(explicit: boolean): Promise<Storage> {
    if (scanning) return scanning
    const at = now()
    if (!explicit && storage && at >= storage.at && at - storage.at < STORAGE_TTL_MS) {
      if (timing.hasSubscribers) timing.publish({ operation: 'storage', result: 'cached' })
      return Promise.resolve(storage.value)
    }
    const start = timing.hasSubscribers ? performance.now() : undefined
    scanning = Promise.resolve().then(() => sources.storage()).then(value => {
      storage = { at: now(), value }
      return value
    }).finally(() => {
      scanning = undefined
      if (start !== undefined) timing.publish({ operation: 'storage', result: 'scan', elapsedMs: performance.now() - start })
    })
    return scanning
  }

  return function read(kind: 'watch' | 'explicit'): Promise<DiagnosticsMetrics> {
    if (kind === 'watch' && watching) {
      if (timing.hasSubscribers) timing.publish({ operation: kind, result: 'joined' })
      return watching
    }
    const start = timing.hasSubscribers ? performance.now() : undefined
    const sample = collectMetrics({ ...sources, storage: () => readStorage(kind === 'explicit') }, now()).finally(() => {
      if (kind === 'watch') watching = undefined
      if (start !== undefined) timing.publish({ operation: kind, result: 'sample', elapsedMs: performance.now() - start })
    })
    if (kind === 'watch') watching = sample
    return sample
  }
}
