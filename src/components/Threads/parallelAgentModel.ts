import type { ThreadEvent, ThreadSnapshot, ThreadSubagent } from '../../../shared/types/thread'
import { BACKGROUND_TRUST_MS, backgroundRunning } from '../../../shared/threadBackground'

export interface ParallelAgent {
  id: string
  number: number
  status: ThreadSubagent['status'] | 'waiting'
  parent?: string
  task?: string
  started?: number
  signal?: number
  ended?: number
}

// Index each immutable event list once, shared by the timeline and roster.
const byEvents = new WeakMap<ThreadEvent[], Map<string, ParallelAgent>>()
export function indexAgents(events: ThreadEvent[]): ReadonlyMap<string, ParallelAgent> {
  const cached = byEvents.get(events)
  if (cached) return cached
  const rows = new Map<string, ParallelAgent>()
  for (const event of events) {
    if (event.type !== 'subagent' || event.action === 'Background command') continue
    for (const child of event.agents) {
      const id = child.threadId
      if (!id) continue
      const prior = rows.get(id)
      const signal = event.signalAt ?? event.completedAt ?? event.startedAt
      if (signal !== undefined && prior?.signal !== undefined && signal < prior.signal) continue
      const spawn = event.action === 'spawnAgent' || event.action === 'Background agent'
      const status = event.action === 'closeAgent' && event.state === 'completed' ? 'closed'
        : event.action === 'interruptAgent' && event.state === 'completed' ? 'interrupted'
        : event.action === 'Background agent' ? event.state : child.status
      rows.set(id, {
        id, number: prior?.number ?? rows.size + 1, status,
        parent: prior?.parent ?? event.senderThreadId,
        task: (spawn && event.prompt?.trim()) || prior?.task,
        started: event.action === 'resumeAgent' ? event.startedAt ?? prior?.started : prior?.started ?? event.startedAt,
        signal: signal ?? prior?.signal,
        ended: status === 'running' || status === 'pending' ? undefined : event.completedAt
      })
    }
  }
  byEvents.set(events, rows)
  return rows
}

export function parallelAgents(snapshot: ThreadSnapshot, now: number): ParallelAgent[] {
  const waiting = new Set(snapshot.pendingRequests?.filter(r => r.state === 'pending').map(r => r.taskId))
  const live = snapshot.thread.status === 'running' || snapshot.thread.status === 'approval' || backgroundRunning(snapshot.thread, now)
  return Array.from(indexAgents(snapshot.events).values(), row => {
    if (row.status !== 'running' && row.status !== 'pending') return row
    if (waiting.has(row.id)) return { ...row, status: 'waiting' }
    if (!live || row.signal === undefined || row.signal < 0 || now - row.signal >= BACKGROUND_TRUST_MS) return { ...row, status: 'unknown' }
    return row
  })
}
