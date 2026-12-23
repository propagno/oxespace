// Consume the existing resource sample. Never poll the host or retain process data.
export type MemoryPressure = 'normal' | 'moderate' | 'high' | 'critical'
let level: MemoryPressure = 'normal'
let recovering = 0
let lastSample = -Infinity
const listeners = new Set<(value: MemoryPressure) => void>()
export function memoryPressure(): MemoryPressure { return level }

export function onMemoryPressure(listener: (value: MemoryPressure) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const severity = { normal: 0, moderate: 1, high: 2, critical: 3 }
export function observeAvailableMemory(available: number, total: number, at: number): void {
  if (!Number.isFinite(total) || !Number.isFinite(available) || !Number.isFinite(at) ||
      total <= 0 || available < 0 || available > total || at <= lastSample) return
  lastSample = at
  const share = available / total
  const next = share < 0.05 ? 'critical' : share < 0.1 ? 'high' : share < 0.15 ? 'moderate' : 'normal'
  // React promptly to pressure, require two fresh samples to resume speculative work.
  if (severity[next] < severity[level] && ++recovering < 2) return
  recovering = 0
  if (level === next) return
  level = next
  for (const listener of listeners) {
    try { listener(next) } catch { /* A cache failure must not suppress resource updates. */ }
  }
}

export function cacheBudget(normal: number, pressure = level): number {
  switch (pressure) {
    case 'critical': return 0
    case 'high': return Math.floor(normal / 4)
    case 'moderate': return Math.floor(normal / 2)
    default: return normal
  }
}
