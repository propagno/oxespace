import type { ConversationThread, ThreadEvent, ThreadFileChange } from '../../../shared/types/thread'

/**
 * The checkout the conversation is working in: a worktree of the same repository the provider reported
 * moving into, or the thread's own root. Branch, changes, Git and files follow it.
 */
export function threadWorkingRoot(thread: Pick<ConversationThread, 'rootPath' | 'observedLocation'>): string {
  const observed = thread.observedLocation
  return observed?.sameRepository && observed.checkoutRoot ? observed.checkoutRoot : thread.rootPath
}

function normalizePath(path: string): string {
  let value = path
  if (/^file:\/\//i.test(value)) {
    value = value.replace(/^file:\/\/(?:localhost)?/i, '')
    try { value = decodeURIComponent(value) } catch { /* keep raw URI text */ }
  }
  return value
    .replace(/\\/g, '/')
    .replace(/^\/\/\?\/(?=[A-Za-z]:(?:\/|$))/, '')
    .replace(/^\/+(?=[A-Za-z]:(?:\/|$))/, '')
}

function pathKey(path: string): string {
  const normalized = normalizePath(path)
  return /^[a-z]:\//i.test(normalized) || normalized.startsWith('//') ? normalized.toLowerCase() : normalized
}

export function threadFileScope(path: string, root: string): string {
  const key = pathKey(path), prefix = pathKey(root).replace(/\/$/, '') + '/'
  if (/(?:^|\/)\.(?:claude|codex)\/(?:projects|sessions|tasks)(?:\/|$)/.test(key)) return 'Agent state'
  if (key === '..' || key.startsWith('../')) return 'External'
  return key.startsWith(prefix) || !/^(?:[a-z]:)?\//i.test(key) ? 'Project' : 'External'
}

/** Canonical comparison key for a file change path, resolving absolute paths under `roots` to a project-relative key. */
export function changePathKey(path: string, roots?: string | readonly (string | undefined)[]): string {
  const list = typeof roots === 'string' ? [roots] : (roots ?? [])
  let normalized = normalizePath(path).replace(/^\.\//, '')
  for (const root of list) {
    if (!root?.trim()) continue
    const prefix = normalizePath(root).replace(/\/+$/, '') + '/'
    if (pathKey(normalized).startsWith(pathKey(prefix))) {
      normalized = normalized.slice(prefix.length).replace(/^\.\//, '')
      break
    }
  }
  const caseless = /^[a-z]:\//i.test(normalized) || normalized.startsWith('//')
    || list.some(root => Boolean(root && (/^[a-z]:[\\/]/i.test(root) || root.startsWith('\\\\') || root.startsWith('//'))))
  return caseless ? normalized.toLowerCase() : normalized
}

export interface ThreadChangeEntry { key: string; toolId: string; file: ThreadFileChange }
export function threadChanges(events: ThreadEvent[]): ThreadChangeEntry[] {
  return events.flatMap(event => event.type === 'tool' || event.type === 'turn-diff' ? (event.files ?? []).map((file, index) => ({ key: `${event.id}:${index}`, toolId: event.id, file })) : [])
}
/**
 * During live text updates only the assistant message changes. Retain the file count
 * for the same ordered list of immutable tool/diff events and the same root pair.
 * Retain only the file lists, never the tool output or the response text.
 */
export function createThreadFileCounter() {
  let previous: ThreadFileChange[][] = []
  let previousRoots: readonly string[] | undefined
  let count = 0
  return (events: ThreadEvent[], roots: readonly string[]): number => {
    let index = 0
    let next: ThreadFileChange[][] | undefined
    for (const event of events) {
      if ((event.type !== 'tool' && event.type !== 'turn-diff') || !event.files?.length) continue
      if (!next && previous[index] !== event.files) next = previous.slice(0, index)
      next?.push(event.files)
      index++
    }
    if (!next && index === previous.length && roots === previousRoots) return count
    previous = next ?? previous.slice(0, index)
    previousRoots = roots
    const paths = new Set<string>()
    for (const files of previous) for (const file of files) paths.add(changePathKey(file.path, roots))
    count = paths.size
    return count
  }
}
export function turnChanges(events: ThreadEvent[], roots?: string | readonly (string | undefined)[]): ThreadChangeEntry[] {
  const aggregates = events.filter(event => event.type === 'turn-diff')
  if (!aggregates.length) return threadChanges(events)
  const native = aggregates.filter(event => event.type === 'turn-diff' && event.id.startsWith('turn-diff:')).at(-1)
  const observed = aggregates.filter(event => event.type === 'turn-diff' && event.id.startsWith('verified-diff:')).at(-1)
  if (!native && !observed) return threadChanges(aggregates.slice(-1))
  const entries = threadChanges([...(native ? [native] : []), ...(observed ? [observed] : [])])
  const seen = new Set<string>()
  return entries.filter(entry => {
    const path = changePathKey(entry.file.path, roots)
    if (seen.has(path)) return false
    seen.add(path)
    return true
  })
}
export function threadFileLabel(path: string, root: string): string {
  const normalized = normalizePath(path), prefix = normalizePath(root).replace(/\/$/, '') + '/'
  return pathKey(normalized).startsWith(pathKey(prefix)) ? normalized.slice(prefix.length) : normalized
}
/** Per-file cumulative additions/deletions and distinct turn count across conversation events, keyed by `changePathKey`. */
export function threadEventFileDeltas(events: ThreadEvent[], roots?: string | readonly (string | undefined)[]): Map<string, { path: string; additions?: number; deletions?: number; turns: number }> {
  const turns: ThreadEvent[][] = []
  let current: ThreadEvent[] = []
  for (const event of events) {
    if (event.type === 'message' && event.role === 'user' && current.length) { turns.push(current); current = [] }
    current.push(event)
  }
  if (current.length) turns.push(current)
  const totals = new Map<string, { path: string; additions?: number; deletions?: number; turns: number }>()
  for (const turnEvents of turns) {
    const seenInTurn = new Set<string>()
    for (const entry of turnChanges(turnEvents, roots)) {
      const key = changePathKey(entry.file.path, roots)
      if (seenInTurn.has(key)) continue
      seenInTurn.add(key)
      const label = (() => {
        const list = typeof roots === 'string' ? [roots] : (roots ?? [])
        for (const root of list) {
          if (!root?.trim()) continue
          const rel = threadFileLabel(entry.file.path, root)
          if (rel !== normalizePath(entry.file.path)) return rel
        }
        return normalizePath(entry.file.path).replace(/^\.\//, '')
      })()
      const existing = totals.get(key)
      const add = entry.file.additions
      const del = entry.file.deletions
      if (!existing) {
        totals.set(key, { path: label, ...(add !== undefined ? { additions: add } : {}), ...(del !== undefined ? { deletions: del } : {}), turns: 1 })
      } else {
        existing.turns += 1
        if (add !== undefined) existing.additions = (existing.additions ?? 0) + add
        if (del !== undefined) existing.deletions = (existing.deletions ?? 0) + del
      }
    }
  }
  return totals
}
/** Totals are exact only when each path has one successful, complete native patch. */
export function changeSummary(entries: ThreadChangeEntry[], roots?: string | readonly (string | undefined)[]) {
  const paths = new Set(entries.map(entry => changePathKey(entry.file.path, roots)))
  const exact = paths.size === entries.length && entries.every(({ file }) => file.source !== 'tool-input' && file.state === 'completed' && !file.truncated && file.additions !== undefined && file.deletions !== undefined)
  return { files: paths.size, operations: entries.length, exact, additions: exact ? entries.reduce((sum, entry) => sum + entry.file.additions!, 0) : undefined, deletions: exact ? entries.reduce((sum, entry) => sum + entry.file.deletions!, 0) : undefined }
}
