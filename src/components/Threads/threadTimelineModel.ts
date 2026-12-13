import type { ThreadEvent, ThreadRequest } from '../../../shared/types/thread'
import { taskNotification } from '../../../shared/native-session-text'
import { groupThreadEvents } from './ThreadActivityGroup'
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
  const subagents = events.filter((event): event is Extract<ThreadEvent, { type: 'subagent' }> => event.type === 'subagent')
  if (!subagents.length) return events
  const tasks = new Set(subagents.flatMap(event => event.prompt?.trim() ? [event.prompt.replace(/\s+/g, ' ').trim()] : []))
  const taskIds = new Set(subagents.flatMap(event => event.receiverThreadIds))
  const echoes = events.filter(event => {
    if (event.type !== 'tool' || !SPAWN_TOOLS.has(event.name) || event.state === 'failed') return false
    if (taskIds.has(event.id) || subagents.some(sub => sub.id.endsWith(`:${event.id}`))) return true
    return tasks.has(spawnDescription(event.detail) ?? '')
  })
  return echoes.length ? events.filter(event => !echoes.includes(event)) : events
}

function isTaskNotificationMessage(event: ActivityGroup | ThreadEvent): event is Extract<ThreadEvent, { type: 'message' }> {
  return event.type === 'message' && event.role === 'user' && taskNotification(event.text) !== null
}

/** The turn's final completion event, ignoring trailing metadata; undefined if work continued after an earlier completion. */
function turnCompletion(events: ThreadEvent[]): Extract<ThreadEvent, { type: 'completed' }> | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event.type === 'turn-diff') continue
    return event.type === 'completed' ? event : undefined
  }
  return undefined
}

function splitTurns(events: ThreadEvent[]): Array<{ id: string; events: ThreadEvent[] }> {
  const turns: Array<{ id: string; events: ThreadEvent[] }> = []
  for (const event of events) {
    if (HIDDEN_EVENTS.has(event.type) && event.type !== 'turn-diff') continue
    // Background shell commands are listed in the Background activity panel; as cards they split the reply.
    if (event.type === 'subagent' && event.action === 'Background command') continue
    if (event.type === 'message' && event.role === 'user' && !taskNotification(event.text)) turns.push({ id: event.id, events: [] })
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
      if (event.role === 'user' && !taskNotification(event.text)) summary.lastPrompt = event
    } else if (event.type === 'request' && event.request.state === 'pending') summary.pendingRequests.push(event.request)
  }
  return summary
}

/** Rows a fold never hides: what was asked, the answer, a plan (a decision stays open), and anything that still needs the person. */
function staysVisible(row: ThreadTimelineRow, finalAnswerKey: string | undefined): boolean {
  const event = row.event
  if (event.type === 'message') return (event.role === 'user' && !taskNotification(event.text)) || row.key === finalAnswerKey
  return event.type === 'completed' || event.type === 'turn-fold' || event.type === 'plan'
}

/** Counts the tool steps a fold stands for. Thoughts and messages are not actions. */
function stepCount(rows: ThreadTimelineRow[]): number {
  return rows.reduce((sum, row) => sum + (row.event.type === 'activity-group' ? row.event.events.length : row.event.type === 'tool' ? 1 : 0), 0)
}

/**
 * What a fold really takes away (OXE-529): tool calls (including failed ones so the timeline stays clean),
 * thoughts, and provider background-task notifications. What the agent wrote to the person is never hidden unasked.
 */
function foldsAway(row: ThreadTimelineRow): boolean {
  const event = row.event
  if (event.type === 'message') return isTaskNotificationMessage(event)
  if (event.type === 'activity-group') return event.events.some(item => item.state !== 'running' && item.name !== 'contextCompaction')
  if (event.type === 'tool') return event.state !== 'running' && event.name !== 'contextCompaction'
  // Lane Q: a background task that failed, stopped or still runs is news, not finished work: it stays out of the fold.
  if (event.type === 'subagent') return event.state === 'completed'
  return !staysVisible(row, undefined)
}

/** True when a finished turn has foldable work both before and after an intermediate assistant commentary message. */
function hasInterleavedAssistantWork(turn: ThreadTimelineTurn): boolean {
  const answers = turn.rows.filter(row => row.event.type === 'message' && row.event.role === 'assistant')
  if (answers.length < 2) return false
  const intermediate = answers.slice(0, -1)
  return intermediate.some(msg => {
    const idx = turn.rows.indexOf(msg)
    return turn.rows.slice(0, idx).some(foldsAway) && turn.rows.slice(idx + 1).some(foldsAway)
  })
}

/**
 * Folds the intermediate rows of finished turns, so a long conversation reads as questions and answers.
 * A turn folds only when it completed successfully, has at least two tool steps (or one tool step beside
 * another hidden row, or a background-task notification), and no unresolved request; failures, interruptions
 * and the running turn stay open. `expanded` lists the turns the person opened.
 */
export function foldFinishedTurns(turns: ThreadTimelineTurn[], expanded: ReadonlySet<string>, unresolvedRequestIds: ReadonlySet<string> = new Set()): ThreadTimelineTurn[] {
  return turns.map(turn => {
    const completed = turnCompletion(turn.events)
    if (completed?.status !== 'completed') return turn
    if (turn.events.some(event => event.type === 'request' && unresolvedRequestIds.has(event.request.id))) return turn
    // Preserve per-segment pills between intermediate commentary messages (handled by foldWorkRuns).
    if (hasInterleavedAssistantWork(turn)) return turn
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
  const hasTaskNotice = between.some(row => isTaskNotificationMessage(row.event))
  // One lone tool stays open. Two tools in a single group, one tool beside another hidden row, or a background-task notice fold.
  if (!hasTaskNotice && (stepCount(between) < 1 || (stepCount(between) < 2 && between.length < 2))) return turn
  // ...but only tools, thoughts and provider task notifications go into it (OXE-529).
  const hidden = turn.rows.filter(foldsAway)
  if (!hidden.length) return turn
  const work = hidden.flatMap((row): ThreadEvent[] => row.event.type === 'activity-group' ? row.event.events.filter(item => item.state !== 'running' && item.name !== 'contextCompaction')
    : row.event.type === 'tool' || row.event.type === 'reasoning' || isTaskNotificationMessage(row.event) ? [row.event] : [])
  const steps = work.filter(event => event.type === 'tool').length
  const fold: ThreadTimelineRow = { key: `${turn.id}:turn-fold`, event: { type: 'turn-fold', id: turn.id, steps, expanded: open, work } }
  // The fold sits where the work started: before the first row it holds.
  const firstHidden = turn.rows.indexOf(hidden[0])
  const rows = open
    ? [...turn.rows.slice(0, firstHidden), fold, ...turn.rows.slice(firstHidden)]
    : [...turn.rows.slice(0, firstHidden), fold, ...turn.rows.slice(firstHidden).filter(row => !foldsAway(row))]
  return { ...turn, rows }
}

/** Flat semantic rows are the unit mounted by the virtual timeline. */
export function flattenThreadTimeline(turns: ThreadTimelineTurn[]): ThreadTimelineItem[] {
  const raw = turns.flatMap(turn => {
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
  const seen = new Set<string>()
  let hasDuplicate = false
  for (const item of raw) {
    if (seen.has(item.key)) { hasDuplicate = true; break }
    seen.add(item.key)
  }
  if (!hasDuplicate) return raw
  const used = new Set<string>()
  return raw.map(item => {
    if (!used.has(item.key)) { used.add(item.key); return item }
    let count = 2
    while (used.has(`${item.key}#${count}`)) count++
    const uniqueKey = `${item.key}#${count}`
    used.add(uniqueKey)
    return { ...item, key: uniqueKey }
  })
}

const flatCache = new WeakMap<ThreadTimelineTurn, ThreadTimelineItem[]>()

interface TimelineProjection {
  turns: ThreadTimelineTurn[]
  timelineRows: ThreadTimelineItem[]
}

/** Keep one immutable projection per viewer. Only a replacement of the final assistant
 * message can skip splitting, folding and checking row keys across the history. */
export function createThreadTimelineProjection() {
  const build = createThreadTimelineBuilder()
  let previous: (TimelineProjection & {
    events: ThreadEvent[]
    mode: ThreadViewMode
    expanded: ReadonlySet<string> | null
    pending: string
  }) | undefined

  return (events: ThreadEvent[], mode: ThreadViewMode, expanded: ReadonlySet<string> | null, pending: string): TimelineProjection => {
    const fold = (turns: ThreadTimelineTurn[]) => expanded
      ? foldWorkRuns(foldFinishedTurns(turns, expanded, new Set(pending ? pending.split('\n') : [])), expanded)
      : turns
    const last = events.at(-1)
    const prior = previous?.events.at(-1)
    const turn = previous?.turns.at(-1)
    if (previous && turn && previous.mode === mode && previous.expanded === expanded && previous.pending === pending
      && last?.type === 'message' && last.role === 'assistant' && prior?.type === 'message' && prior.role === 'assistant'
      && turn.events.at(-1) === prior && prior.id === last.id && events.length === previous.events.length
      && events.every((event, i) => i === events.length - 1 || event === previous?.events[i])) {
      const tail = turn.events.slice()
      tail[tail.length - 1] = last
      const [updated] = fold([buildTurn({ id: turn.id, events: tail }, mode)])
      const turns = previous.turns.slice()
      turns[turns.length - 1] = updated
      let timelineRows: ThreadTimelineItem[]
      if (updated.rows.length === turn.rows.length && updated.rows.every((row, i) => row.key === turn.rows[i].key)) {
        // Same raw key sequence, so even duplicate keys keep the original disambiguation.
        timelineRows = previous.timelineRows.slice()
        const start = timelineRows.length - updated.rows.length
        flattenThreadTimeline([updated]).forEach((row, i) => {
          const key = timelineRows[start + i].key
          timelineRows[start + i] = row.key === key ? row : { ...row, key }
        })
      } else timelineRows = flattenThreadTimeline(turns)
      previous = { events, mode, expanded, pending, turns, timelineRows }
    } else {
      const turns = fold(build(events, mode))
      previous = { events, mode, expanded, pending, turns, timelineRows: flattenThreadTimeline(turns) }
    }
    return previous
  }
}

const EXPLORE_TOOL_NAMES = new Set(['Read', 'LS', 'Grep', 'Glob', 'read_file', 'list_dir', 'grep_files'])

function isPureExploreGroupRow(row: ThreadTimelineRow): boolean {
  return row.event.type === 'activity-group' && row.event.events.length > 0 && row.event.events.every(item => EXPLORE_TOOL_NAMES.has(item.name))
}

function toolRunFoldable(item: Extract<ThreadEvent, { type: 'tool' }>): boolean {
  return item.state !== 'running' && item.name !== 'contextCompaction'
}

/** A row a work run may fold: a finished thought, finished actions (including failed ones), or a background-task notification; never what still runs. */
function runFoldable(row: ThreadTimelineRow): boolean {
  const event = row.event
  if (event.type === 'reasoning') return event.completedAt !== undefined && Boolean(event.text.trim())
  if (event.type === 'activity-group') return event.events.every(toolRunFoldable)
  if (event.type === 'tool') return toolRunFoldable(event) && !event.files?.length
  if (isTaskNotificationMessage(event)) return true
  return false
}

/**
 * Splits an activity-group that mixes completed tools with running/failed tools so completed prefixes
 * can fold while running/failed tools stay visible outside.
 */
function splitMixedActivityPrefix(row: ThreadTimelineRow): { prefix: ThreadTimelineRow; rest: ThreadTimelineRow } | null {
  if (row.event.type !== 'activity-group') return null
  const firstOpen = row.event.events.findIndex(item => !toolRunFoldable(item))
  if (firstOpen <= 0) return null
  const doneEvents = row.event.events.slice(0, firstOpen)
  const restEvents = row.event.events.slice(firstOpen)
  return {
    prefix: { key: `${row.key}:done:${doneEvents[0].id}`, event: { type: 'activity-group', id: `${row.event.id}:done:${doneEvents[0].id}`, events: doneEvents } },
    rest: { key: `${row.key}:rest:${restEvents[0].id}`, event: { type: 'activity-group', id: `${row.event.id}:rest:${restEvents[0].id}`, events: restEvents } }
  }
}

const runCache = new WeakMap<ThreadTimelineTurn, { key: string; folded: ThreadTimelineTurn }>()

/**
 * Lane Q, on top of OXE-529: a turn that is not folded as a whole (it still runs, or it does not fold) encapsulates
 * finished runs of two or more thoughts and actions into a single collapsible fold line — both between agent texts and
 * during an active turn (while keeping any currently-running or failed tool visible outside the fold).
 */
export function foldWorkRuns(turns: ThreadTimelineTurn[], expanded: ReadonlySet<string>): ThreadTimelineTurn[] {
  return turns.map(turn => {
    if (turn.rows.some(row => row.event.type === 'turn-fold')) return turn
    // A failed or stopped turn stays open as OXE-529 left it: its work is what the person reads to understand it.
    const ended = turnCompletion(turn.events)
    if (ended && ended.status !== 'completed') return turn
    const isRunning = !ended
    const key = `${isRunning ? '1' : '0'}\n${[...expanded].filter(id => id.startsWith(`${turn.id}:run:`)).join('\n')}`
    const cached = runCache.get(turn)
    if (cached?.key === key) return cached.folded
    const folded = foldTurnRuns(turn, expanded, isRunning)
    runCache.set(turn, { key, folded })
    return folded
  })
}

function foldTurnRuns(turn: ThreadTimelineTurn, expanded: ReadonlySet<string>, isRunning: boolean): ThreadTimelineTurn {
  const queue = [...turn.rows]
  const rows: ThreadTimelineRow[] = []
  let changed = false
  for (let index = 0; index < queue.length;) {
    const startRow = queue[index]
    const startSplit = runFoldable(startRow) ? null : splitMixedActivityPrefix(startRow)
    if (!runFoldable(startRow) && !startSplit) {
      // If a mixed activity-group starts with running/failed tools followed by completed tools, split off the open prefix
      // so the trailing completed tools can be considered for folding.
      if (startRow.event.type === 'activity-group') {
        const firstDone = startRow.event.events.findIndex(toolRunFoldable)
        if (firstDone > 0) {
          const openEvents = startRow.event.events.slice(0, firstDone)
          const tailEvents = startRow.event.events.slice(firstDone)
          if (tailEvents.filter(toolRunFoldable).length >= 2) {
            rows.push({ key: `${startRow.key}:open:${openEvents[0].id}`, event: { type: 'activity-group', id: `${startRow.event.id}:open:${openEvents[0].id}`, events: openEvents } })
            queue.splice(index + 1, 0, { key: `${startRow.key}:tail:${tailEvents[0].id}`, event: { type: 'activity-group', id: `${startRow.event.id}:tail:${tailEvents[0].id}`, events: tailEvents } })
            index++
            continue
          }
        }
      }
      rows.push(queue[index++])
      continue
    }
    const run: ThreadTimelineRow[] = []
    let end = index
    let splitRemainder: ThreadTimelineRow | null = null
    if (startSplit) {
      run.push(startSplit.prefix)
      splitRemainder = startSplit.rest
      end = index + 1
    } else {
      while (end < queue.length && runFoldable(queue[end])) run.push(queue[end++])
      if (end < queue.length) {
        const tailSplit = splitMixedActivityPrefix(queue[end])
        if (tailSplit) {
          run.push(tailSplit.prefix)
          splitRemainder = tailSplit.rest
          end++
        }
      }
    }
    const closer = (splitRemainder ?? queue[end])?.event
    // The agent's text, a subagent, or turn completion closes a run; while a turn is actively running, completed work
    // runs also encapsulate into one quiet collapsible pill so the timeline never sprawls with intermediate rows.
    const closed = closer?.type === 'message'
      ? closer.role === 'assistant'
      : closer?.type === 'subagent' || closer?.type === 'completed'
    const hasTaskNotice = run.some(row => isTaskNotificationMessage(row.event))
    const singleExploreGroup = !closed && run.length === 1 && isPureExploreGroupRow(run[0])
    if (singleExploreGroup || (!closed && !isRunning) || (!closed && !hasTaskNotice && run.length < 2 && stepCount(run) < 2)) {
      rows.push(...queue.slice(index, end))
      index = end
      continue
    }
    const id = `${turn.id}:run:${run[0].key}`
    const open = expanded.has(id)
    const work = run.flatMap((row): ThreadEvent[] => row.event.type === 'activity-group' ? row.event.events : row.event.type === 'tool' || row.event.type === 'reasoning' || isTaskNotificationMessage(row.event) ? [row.event] : [])
    const steps = work.filter(event => event.type === 'tool').length
    const taskNotices = work.filter(isTaskNotificationMessage).length
    const thoughtMs = work.reduce((sum, event) => sum + (event.type === 'reasoning' && event.completedAt !== undefined ? Math.max(0, event.completedAt - event.startedAt) : 0), 0)
    // The fold line names what it holds; a run with nothing to name stays as it is.
    if (!steps && !taskNotices && thoughtMs < 1_000) {
      rows.push(...queue.slice(index, end))
      index = end
      continue
    }
    rows.push({ key: `${turn.id}:turn-fold:${run[0].key}`, event: { type: 'turn-fold', id, steps, expanded: open, work } })
    if (open) rows.push(...run)
    if (splitRemainder) queue.splice(end, 0, splitRemainder)
    changed = true
    index = end
  }
  return changed ? { ...turn, rows } : turn
}
