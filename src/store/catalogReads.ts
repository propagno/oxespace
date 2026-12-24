/**
 * A list is authoritative for its scope at the time it was taken. Rows replaced
 * (or removed) locally while IPC was in flight belong to a newer transaction.
 * Use object identity rather than timestamps, which can repeat across hosts.
 */
export function reconcileCatalog<T extends { id: string }>(base: T[], current: T[], incoming: T[]): T[] {
  if (base === current) return incoming
  const before = new Map(base.map(row => [row.id, row]))
  const latest = new Map(current.map(row => [row.id, row]))
  const result: T[] = []
  for (const row of incoming) {
    const now = latest.get(row.id)
    if (now === before.get(row.id)) result.push(row)
    else if (now) result.push(now)
    latest.delete(row.id)
  }
  // Keep only concurrent insertions. Absence from an authoritative response
  // removes existing rows, including when visibility has been revoked.
  for (const row of latest.values()) if (!before.has(row.id)) result.push(row)
  return result
}

/**
 * One read plus one trailing invalidation per mounted scope. The event is an
 * invalidation, not a result. Publishing a superseded read would briefly bring
 * completed work back to life. Never retry an operation with side effects.
 */
export function observeCatalog<T>(read: () => Promise<T>, publish: (result: T) => void, fail?: (error: unknown) => void) {
  let active = true, reading = false, dirty = false
  const refresh = async (): Promise<void> => {
    if (!active) return
    if (reading) { dirty = true; return }
    reading = true
    try {
      do {
        dirty = false
        let value: T
        try { value = await read() }
        catch (error) { if (active && !dirty) fail?.(error); continue }
        if (active && !dirty) publish(value)
      } while (active && dirty)
    } finally { reading = false }
  }
  return { refresh, dispose: () => { active = false } }
}
