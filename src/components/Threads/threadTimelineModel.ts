import type { ThreadEvent, ThreadRequest } from '../../../shared/types/thread'
import { groupThreadEvents } from './ThreadActivityGroup'
import { failedTool } from './threadTurnPresentation'
import type { ThreadViewMode } from '../../store/thread-view-mode.store'

/**
 * The intermediate work of a finished turn, shown as one row ("Completed 7 steps in 1m 3s") in place of the
 * rows it stands for; expanded, it is followed by those rows again.
 */
export interface ThreadTurnFold {
  type: 'turn-fold'; id: string; steps: number; expanded: boolean
  /** What the fold holds (OXE-529): its tools and thoughts, so its line can say "Thought 6 s · 1 command · 1 read". */
  work?: ThreadEvent[]
}

type ActivityGroup = ReturnType<typeof groupThreadEvents>[number] | ThreadTurnFold

export interface ThreadTimelineRow {
  key: string
  event: ActivityGroup
}

export interface ThreadTimelineTurn {
  id: string
  events: ThreadEvent[]
  rows: ThreadTimelineRow[]
}

export interface ThreadTimelineItem extends ThreadTimelineRow {
  turnId: string
  turnEvents: ThreadEvent[]
  firstInTurn: boolean
  lastInTurn: boolean
}

const HIDDEN_EVENTS = new Set<ThreadEvent['type']>(['session', 'native-signal', 'context-usage', 'turn-cost', 'activity', 'configuration', 'approval-resolved', 'request-resolved', 'queue', 'delta', 'model-picker', 'cli-command', 'turn-diff', 'failure-details'])

function rowKey(turnId: string, event: ActivityGroup, ordinal: number): string {
  if (event.type === 'activity-group') return `${turnId}:activity:${event.id}`
  if ('id' in event && typeof event.id === 'string') return `${turnId}:${event.type}:${event.id}`
  return `${turnId}:${event.type}:${ordinal}`
}

/** The tool calls that start a provider task (Claude's Agent/Task): the task's own row already says what it does. */
const SPAWN_TOOLS = new Set(['Agent', 'Task'])

function spawnDescription(detail: string): string | undefined {
  if (!detail.trimStart().startsWith('{')) return undefined
  try {
    const value = (JSON.parse(detail) as { description?: unknown }).description
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : undefined
  } catch { return undefined }
}

/**
 * Lane Q: the call that started a background task and the task's row said the same thing twice ("Agent · Analyze the
 * repo" above "Analyze the repo · running"). The task's row stays; the call that started it goes, unless it failed.
 */
function withoutSpawnEcho(events: ThreadEvent[]): ThreadEvent[] {
  const tasks = new Set(events.flatMap(event => event.type === 'subagent' && event.prompt?.trim() ? [event.prompt.replace(/\s+/g, ' ').trim()] : []))
  if (!tasks.size) return events
  const echoes = events.filter(event => event.type === 'tool' && SPAWN_TOOLS.has(event.name) && event.state !== 'failed' && tasks.has(spawnDescription(event.detail) ?? ''))
  return echoes.length ? events.filter(event => !echoes.includes(event)) : events
}

function splitTurns(events: ThreadEvent[]): Array<{ id: string; events: ThreadEvent[] }> {
  const turns: Array<{ id: string; events: ThreadEvent[] }> = []
  for (const event of events) {
    if (HIDDEN_EVENTS.has(event.type) && event.type !== 'turn-diff') continue
    // Background shell commands are listed in the Background activity panel; as cards they split the reply.
    if (event.type === 'subagent' && event.action === 'Background command') continue
    if (event.type === 'message' && event.role === 'user') turns.push({ id: event.id, events: [] })
    if (!turns.length) turns.push({ id: 'initial', events: [] })
    turns[turns.length - 1].events.push(event)
  }
  for (const turn of turns) turn.events = withoutSpawnEcho(turn.events)
  return turns
}

function buildTurn(turn: { id: string; events: ThreadEvent[] }, mode: ThreadViewMode): ThreadTimelineTurn {
  return { ...turn, rows: groupThreadEvents(turn.events.filter(event => event.type !== 'turn-diff'), mode).map((event, ordinal) => ({ key: rowKey(turn.id, event, ordinal), event })) }
}

/** Pure projection from provider events to stable, renderable conversation rows. */
export function buildThreadTimeline(events: ThreadEvent[], mode: ThreadViewMode = 'verbose'): ThreadTimelineTurn[] {
  return splitTurns(events).map(turn => buildTurn(turn, mode))
}

const sameEvents = (a: ThreadEvent[], b: ThreadEvent[]): boolean => a.length === b.length && a.every((event, index) => event === b[index])

/**
 * buildThreadTimeline that only rebuilds the turns whose events changed, returning the previous turn object
 * for the others. A streamed delta keeps every earlier event object (store/threadDelta.ts), so an append
 * rebuilds the last turn only, and unchanged turns keep their identity for the steps below
 * (foldFinishedTurns, flattenThreadTimeline). A full reread brings new objects and rebuilds everything,
 * which is what buildThreadTimeline does anyway.
 */
export function createThreadTimelineBuilder(): (events: ThreadEvent[], mode?: ThreadViewMode) => ThreadTimelineTurn[] {
  let previous: { mode: ThreadViewMode; byId: Map<string, ThreadTimelineTurn> } | undefined
  return (events, mode = 'verbose') => {
    const reusable = previous?.mode === mode ? previous.byId : undefined
    const turns = splitTurns(events).map(turn => {
      const prior = reusable?.get(turn.id)
      return prior && sameEvents(prior.events, turn.events) ? prior : buildTurn(turn, mode)
    })
    previous = { mode, byId: new Map(turns.map(turn => [turn.id, turn])) }
    return turns
  }
}

export interface ThreadEventSummary {
  lastResult?: Extract<ThreadEvent, { type: 'completed' }>
  lastMessage?: Extract<ThreadEvent, { type: 'message' }>
  lastPrompt?: Extract<ThreadEvent, { type: 'message' }>
  /** Pending requests in event order. */
  pendingRequests: ThreadRequest[]
}

/** The values the conversation view reads from its events on every render, in one pass per events array. */
export function summarizeThreadEvents(events: ThreadEvent[]): ThreadEventSummary {
  const summary: ThreadEventSummary = { pendingRequests: [] }
  for (const event of events) {
    if (event.type === 'completed') summary.lastResult = event
    else if (event.type === 'message') {
      summary.lastMessage = event
      if (event.role === 'user') summary.lastPrompt = event
    } else if (event.type === 'request' && event.request.state === 'pending') summary.pendingRequests.push(event.request)
  }
  return summary
}

/** Rows a fold never hides: what was asked, the answer, a plan (a decision stays open), and anything that still needs the person. */
function staysVisible(row: ThreadTimelineRow, finalAnswerKey: string | undefined): boolean {
  const event = row.event
  if (event.type === 'message') return event.role === 'user' || row.key === finalAnswerKey
  return event.type === 'completed' || event.type === 'turn-fold' || event.type === 'plan'
}

/** Counts the tool steps a fold stands for. Thoughts and messages are not actions. */
function stepCount(rows: ThreadTimelineRow[]): number {
  return rows.reduce((sum, row) => sum + (row.event.type === 'activity-group' ? row.event.events.length : row.event.type === 'tool' ? 1 : 0), 0)
}

/**
 * What a fold really takes away (OXE-529): tool calls and thoughts. What the agent wrote to the person is never hidden
 * unasked, and a failed action stays out of the fold, open (Claude Desktop keeps the prose; VS Code opens a failed tool).
 */
function foldsAway(row: ThreadTimelineRow): boolean {
  const event = row.event
  if (event.type === 'message') return false
  if (event.type === 'activity-group') return event.events.some(item => !failedTool(item))
  if (event.type === 'tool') return !failedTool(event)
  // Lane Q: a background task that failed, stopped or still runs is news, not finished work: it stays out of the fold.
  if (event.type === 'subagent') return event.state === 'completed'
  return !staysVisible(row, undefined)
}

/** A group's failed actions, as a row of their own outside the fold. */
function failedPart(row: ThreadTimelineRow): ThreadTimelineRow[] {
  if (row.event.type !== 'activity-group') return []
  const failed = row.event.events.filter(failedTool)
  return failed.length ? [{ key: `${row.key}:failed`, event: { type: 'activity-group', id: `${row.event.id}:failed`, events: failed } }] : []
}

/**
 * Folds the intermediate rows of finished turns, so a long conversation reads as questions and answers.
 * A turn folds only when it completed successfully, has at least two tool steps (or one tool step beside
 * another hidden row), and no unresolved request; failures, interruptions and the running turn stay open.
 * `expanded` lists the turns the person opened.
 */
export function foldFinishedTurns(turns: ThreadTimelineTurn[], expanded: ReadonlySet<string>, unresolvedRequestIds: ReadonlySet<string> = new Set()): ThreadTimelineTurn[] {
  return turns.map(turn => {
    const completed = turn.events.find((event): event is Extract<ThreadEvent, { type: 'completed' }> => event.type === 'completed')
    if (completed?.status !== 'completed') return turn
    if (turn.events.some(event => event.type === 'request' && unresolvedRequestIds.has(event.request.id))) return turn
    const open = expanded.has(turn.id)
    // Turn objects are immutable; one the builder reused folds the same way as before.
    const cached = foldCache.get(turn)
    if (cached?.open === open) return cached.folded
    const folded = foldTurn(turn, open)
    foldCache.set(turn, { open, folded })
    return folded
  })
}

const foldCache = new WeakMap<ThreadTimelineTurn, { open: boolean; folded: ThreadTimelineTurn }>()

function foldTurn(turn: ThreadTimelineTurn, open: boolean): ThreadTimelineTurn {
  const answers = turn.rows.filter(row => row.event.type === 'message' && row.event.role === 'assistant')
  const finalAnswerKey = answers.at(-1)?.key
  // Whether a turn folds is decided as before (the intermediate answers count as work to fold)...
  const between = turn.rows.filter(row => !staysVisible(row, finalAnswerKey))
  // One lone tool stays open. Two tools in a single group, or one tool beside another hidden row, fold.
  if (stepCount(between) < 1 || (stepCount(between) < 2 && between.length < 2)) return turn
  // ...but only tools and thoughts go into it (OXE-529).
  const hidden = turn.rows.filter(foldsAway)
  if (!hidden.length) return turn
  const work = hidden.flatMap((row): ThreadEvent[] => row.event.type === 'activity-group' ? row.event.events.filter(item => !failedTool(item))
    : row.event.type === 'tool' || row.event.type === 'reasoning' ? [row.event] : [])
  const steps = work.filter(event => event.type === 'tool').length
  const fold: ThreadTimelineRow = { key: `${turn.id}:turn-fold`, event: { type: 'turn-fold', id: turn.id, steps, expanded: open, work } }
  // The fold sits where the work started: before the first row it holds.
  const firstHidden = turn.rows.indexOf(hidden[0])
  const rows = open
    ? [...turn.rows.slice(0, firstHidden), fold, ...turn.rows.slice(firstHidden)]
    : [...turn.rows.slice(0, firstHidden), fold, ...turn.rows.slice(firstHidden).flatMap(row => foldsAway(row) ? failedPart(row) : [row])]
  return { ...turn, rows }
}

/** Flat semantic rows are the unit mounted by the virtual timeline. */
export function flattenThreadTimeline(turns: ThreadTimelineTurn[]): ThreadTimelineItem[] {
  return turns.flatMap(turn => {
    let items = flatCache.get(turn)
    if (!items) {
      items = turn.rows.map((row, index) => ({
        ...row,
        turnId: turn.id,
        turnEvents: turn.events,
        firstInTurn: index === 0,
        lastInTurn: index === turn.rows.length - 1
      }))
      flatCache.set(turn, items)
    }
    return items
  })
}

const flatCache = new WeakMap<ThreadTimelineTurn, ThreadTimelineItem[]>()

/** A row a work run may fold: a finished thought, or finished actions; never a failure or what still runs. */
function runFoldable(row: ThreadTimelineRow): boolean {
  const event = row.event
  if (event.type === 'reasoning') return event.completedAt !== undefined && Boolean(event.text.trim())
  if (event.type === 'activity-group') return event.events.every(item => item.state !== 'running' && !failedTool(item) && item.name !== 'contextCompaction')
  if (event.type === 'tool') return event.state !== 'running' && !failedTool(event) && !event.files?.length && event.name !== 'contextCompaction'
  return false
}

const runCache = new WeakMap<ThreadTimelineTurn, { key: string; folded: ThreadTimelineTurn }>()

/**
 * Lane Q, on top of OXE-529: a turn that is not folded as a whole (it still runs, or it does not fold) shows at most one
 * line of work between two things the agent wrote. A run of two or more finished thoughts and actions that the agent's
 * text closes ("Thought 9 s", "Ran 2 commands", "Thought 7 s", "Completed 1 action") becomes one fold line, the same
 * row as a finished turn's fold, opened in place. The run still at the bottom of a running turn stays open: it is live.
 */
export function foldWorkRuns(turns: ThreadTimelineTurn[], expanded: ReadonlySet<string>): ThreadTimelineTurn[] {
  return turns.map(turn => {
    if (turn.rows.some(row => row.event.type === 'turn-fold')) return turn
    // A failed or stopped turn stays open as OXE-529 left it: its work is what the person reads to understand it.
    const ended = turn.events.find((event): event is Extract<ThreadEvent, { type: 'completed' }> => event.type === 'completed')
    if (ended && ended.status !== 'completed') return turn
    const key = [...expanded].filter(id => id.startsWith(`${turn.id}:run:`)).join('\n')
    const cached = runCache.get(turn)
    if (cached?.key === key) return cached.folded
    const folded = foldTurnRuns(turn, expanded)
    runCache.set(turn, { key, folded })
    return folded
  })
}

function foldTurnRuns(turn: ThreadTimelineTurn, expanded: ReadonlySet<string>): ThreadTimelineTurn {
  const rows: ThreadTimelineRow[] = []
  let changed = false
  for (let index = 0; index < turn.rows.length;) {
    if (!runFoldable(turn.rows[index])) { rows.push(turn.rows[index++]); continue }
    let end = index
    while (end < turn.rows.length && runFoldable(turn.rows[end])) end++
    const run = turn.rows.slice(index, end)
    const closer = turn.rows[end]?.event
    // The agent's text closes a run, and so does a background task's row: the work went on after it.
    const closed = closer?.type === 'message' ? closer.role === 'assistant' : closer?.type === 'subagent'
    if (run.length < 2 || !closed) { rows.push(...run); index = end; continue }
    const id = `${turn.id}:run:${run[0].key}`
    const open = expanded.has(id)
    const work = run.flatMap((row): ThreadEvent[] => row.event.type === 'activity-group' ? row.event.events : row.event.type === 'tool' || row.event.type === 'reasoning' ? [row.event] : [])
    const steps = work.filter(event => event.type === 'tool').length
    const thoughtMs = work.reduce((sum, event) => sum + (event.type === 'reasoning' && event.completedAt !== undefined ? Math.max(0, event.completedAt - event.startedAt) : 0), 0)
    // The fold line names what it holds; a run with nothing to name stays as it is.
    if (!steps && thoughtMs < 1_000) { rows.push(...run); index = end; continue }
    rows.push({ key: `${turn.id}:turn-fold:${run[0].key}`, event: { type: 'turn-fold', id, steps, expanded: open, work } })
    if (open) rows.push(...run)
    changed = true
    index = end
  }
  return changed ? { ...turn, rows } : turn
}
