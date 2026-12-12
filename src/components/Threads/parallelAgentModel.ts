import type { ThreadSnapshot, ThreadSubagent } from '../../../shared/types/thread'
import { BACKGROUND_TRUST_MS } from '../../../shared/threadBackground'

export interface ParallelAgent {
  id: string
  status: ThreadSubagent['status'] | 'waiting'
  parent?: string
  task?: string
  started?: number
  signal?: number
  ended?: number
}

// A Codex collaboration action may finish while its receiver is still working.
// Claude and Antigravity also send commands on the subagent channel.
export function parallelAgents(snapshot: ThreadSnapshot, now: number): ParallelAgent[] {
  const latest = new Map<string, ParallelAgent>()
  const waiting = new Set(snapshot.pendingRequests?.filter(r => r.state === 'pending').map(r => r.taskId))
  for (const e of snapshot.events) {
    if (e.type !== 'subagent' || e.action === 'Background command') continue
    for (const child of e.agents) {
      const id = child.threadId
      if (!id) continue
      const prior = latest.get(id)
      const signal = e.signalAt ?? e.completedAt ?? e.startedAt
      if (signal && prior?.signal && signal < prior.signal) continue
      const resumed = e.action === 'resumeAgent' || e.action === 'spawnAgent'
      const started = resumed ? e.startedAt ?? prior?.started : prior?.started ?? e.startedAt
      const status = e.action === 'closeAgent' && e.state === 'completed' ? 'closed'
        : e.action === 'interruptAgent' && e.state === 'completed' ? 'interrupted'
        : e.action === 'Background agent' ? e.state : child.status
      latest.set(id, {
        id, status, started, signal: signal ?? prior?.signal,
        parent: prior?.parent ?? e.senderThreadId,
        task: (e.action === 'wait' ? undefined : e.prompt?.trim().slice(0, 160)) || prior?.task,
        ended: status === 'running' || status === 'pending' ? undefined : e.completedAt
      })
    }
  }
  for (const row of latest.values()) {
    if (row.status !== 'running' && row.status !== 'pending') continue
    if (waiting.has(row.id)) row.status = 'waiting'
    else if (now - (row.signal ?? now) >= BACKGROUND_TRUST_MS ||
      (snapshot.thread.status !== 'running' && snapshot.thread.status !== 'approval' && !snapshot.thread.background?.running)) {
      row.status = 'unknown'
    }
  }
  return [...latest.values()]
}
