import type { ThreadEvent } from '../../../shared/types/thread'
import type { ThreadViewMode } from '../../store/thread-view-mode.store'
import { taskNotification } from '../../../shared/native-session-text'

/** Keep each plan at its first position. A replay may append an older revision
 * after the current one, even after a different plan has already started. */
export function projectPlanRevisions(events: ThreadEvent[]): ThreadEvent[] {
  let positions: Map<string, number> | undefined
  let projected: ThreadEvent[] | undefined
  for (let index = 0; index < events.length; index++) {
    const event = events[index]
    if (positions && event.type === 'message' && event.role === 'user' && event.phase !== 'steer' && !taskNotification(event.text)) positions.clear()
    if (event.type === 'plan') {
      positions ??= new Map()
      const key = JSON.stringify([event.turnId, event.id])
      const position = positions.get(key)
      if (position !== undefined) {
        projected ??= events.slice(0, index)
        const previous = projected[position]
        if (previous.type === 'plan' && (previous.revision === undefined || (event.revision !== undefined && event.revision > previous.revision))) {
          projected[position] = event
        }
        continue
      }
      positions.set(key, projected?.length ?? index)
    }
    projected?.push(event)
  }
  return projected ?? events
}

export function latestPlanEvent(events: ThreadEvent[]) {
  const projected = projectPlanRevisions(events)
  for (let index = projected.length - 1; index >= 0; index--) {
    const event = projected[index]
    if (event.type === 'plan') return event
  }
  return undefined
}

export function groupThreadEvents(events: ThreadEvent[], mode: ThreadViewMode = 'verbose', completedReplay = false): (ThreadEvent | { type: 'activity-group'; id: string; events: Tool[] })[] {
  const blocks: ReturnType<typeof groupThreadEvents> = []
  let barrier = false
  for (const event of events) {
    const previous = blocks.at(-1)
    if (event.type === 'turn-diff') { barrier = true; continue }
    if (mode === 'summary' && event.type === 'tool' && event.name !== 'contextCompaction' && !needsAttention(event) && !event.files?.length && toolActionKind(event.name) !== 'edit') { barrier = true; continue }
    if (mode === 'summary' && (event.type === 'reasoning' || event.type === 'subagent' && event.state === 'completed')) { barrier = true; continue }
    if (event.type === 'tool' && !event.files?.length) {
      if (!barrier && previous?.type === 'activity-group' && canJoinActivity(previous.events, event, mode, completedReplay)) previous.events.push(event)
      else blocks.push({ type: 'activity-group', id: toolKey(event), events: [event] })
    } else blocks.push(event)
    barrier = false
  }
  return blocks
}

type Tool = Extract<ThreadEvent, { type: 'tool' }>
export const operations = {
  commands: new Set(['commandExecution', 'Bash', 'PowerShell']),
  edits: new Set(['fileChange', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']),
  reads: new Set(['Read', 'LS', 'read_file', 'list_dir']),
  searches: new Set(['Glob', 'Grep', 'grep_files'])
}

export function toolActionKind(name: string): 'command' | 'edit' | 'read' | 'search' | 'other' {
  if (operations.commands.has(name)) return 'command'
  if (operations.edits.has(name)) return 'edit'
  if (operations.reads.has(name)) return 'read'
  if (operations.searches.has(name)) return 'search'
  return 'other'
}

export function toolKey(tool: Tool): string {
  return tool.agentId || tool.attempt || tool.turnId ? JSON.stringify([tool.turnId, tool.agentId, tool.attempt, tool.id]) : tool.id
}

export function needsAttention(tool: Tool): boolean {
  return tool.state === 'unknown' || tool.state === 'failed' || tool.state === 'cancelled' || Boolean(tool.interrupted || tool.exitCode)
}

export function canFoldTool(tool: Tool): boolean {
  return tool.state === 'completed' && !needsAttention(tool) && !tool.files?.length &&
    tool.name !== 'contextCompaction' && toolActionKind(tool.name) !== 'edit'
}

export function separateWork(a: Tool, b: Tool, completedReplay = false): boolean {
  if (a.turnId !== b.turnId || a.agentId !== b.agentId || a.attempt !== b.attempt) return true
  // Timing bounds a run of exploration. A command can start before the last
  // read completes, or take much longer. Preserve its event order in a turn.
  if (!exploration(a) || !exploration(b)) return false
  // Legacy tools may have only a shared native turn id. Older replays without
  // even that id need both boundaries of a successfully completed user turn.
  const scoped = Boolean(a.turnId) || (completedReplay && !a.agentId && a.attempt === undefined)
  if (scoped && a.state === 'completed' && b.state === 'completed' &&
    a.startedAt === undefined && b.startedAt === undefined && a.completedAt === undefined && b.completedAt === undefined) return false
  if (a.startedAt === undefined || b.startedAt === undefined || !Number.isFinite(a.startedAt) || !Number.isFinite(b.startedAt)) return true
  return b.startedAt < a.startedAt || b.startedAt - a.startedAt > 5000
}

const exploration = (tool: Tool) => operations.reads.has(tool.name) || operations.searches.has(tool.name)

export function canJoinActivity(group: Tool[], next: Tool, mode: ThreadViewMode, completedReplay = false): boolean {
  const last = group.at(-1)
  if (!last || group.length >= 50 || mode === 'debug' || mode === 'verbose') return false
  if (needsAttention(last) || needsAttention(next) || last.files?.length || next.files?.length) return false
  // A search followed by reading the hits is a single exploration. Its
  // disclosure keeps the per-step verbs, paths, timestamps and results.
  return exploration(last) && exploration(next) && !separateWork(last, next, completedReplay)
}
