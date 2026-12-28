import { turnCompletion } from './threadTimelineModel'
import { ToolRowView } from './ToolRowView'
import { needsAttention, operations, toolKey } from './threadPresentation'
export { toolActionKind, groupThreadEvents } from './threadPresentation'
import { Suspense, useMemo, useState } from 'react'
import { isOxespaceMcpTool, oxespaceToolLabel } from '../../../shared/oxespace-mcp-tools'
import { classifyToolRowKind, toolRow } from '../../../shared/thread-tool-rows'
import { threadToolSummary as toolSummary } from '../../../shared/threadToolSummary'
import { threadActionFailure } from '../../../shared/threadActionFailure'
import { Check, ChevronDown, ChevronRight, CircleAlert, CircleHelp, TerminalSquare } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ThreadEvent, ThreadProviderObservation } from '../../../shared/types/thread'
import type { ThreadMediaGalleryItem } from '../../../shared/types/media'
import type { ThreadViewMode } from '../../store/thread-view-mode.store'
import { recoveryReference, RECOVERY_PREFIX } from '../../../shared/threadRecoveryIdentity'
import { useThreadStore } from '../../store/thread.store'
import { useThreadPrefs } from '../../store/thread-prefs.store'
import { useThreadWorkbenchStore } from '../../store/thread-workbench.store'
import { i18n } from '../../i18n'
import { formatNumber } from '../../utils/formatTime'
import { Button, Spinner, StatusSignal } from '../../ui'
import { chunk, lazyFrom } from '../../lib/chunk'
import { useThreadMediaGallery } from '../Media/ThreadMediaGalleryContext'
import { resolveToolOutputCut, useToolOutputCuts } from '../../store/tool-output-cut.store'
import { STEP_OUTPUT_PAGE, STEP_OUTPUT_TAIL, ToolOutputCutBanner, stepOutputTail } from './toolOutputCut'
import { ThreadInlineEvidence } from './ThreadFileActivity'
import { PathLink } from './PathLink'
import { extractRawToolTarget, summarizeShellCommand } from './toolStepFormat'
import { exploreSummaryText } from './foldSummaryText'
import { formatLiveDuration, useLiveNow } from './liveClock'
import { failedTool } from './threadTurnPresentation'
const LazyMediaThumbStrip = lazyFrom(chunk(() => import('../Media/MediaThumbStrip')), m => m.MediaThumbStrip)

export function filterMediaForEvents(items: readonly ThreadMediaGalleryItem[] | undefined, events: readonly Tool[], turnId?: string, turnEvents: readonly ThreadEvent[] = events): ThreadMediaGalleryItem[] {
  if (!items?.length || !events.length) return []
  if (events.length === 1 && events === turnEvents) {
    const tool = events[0]
    return items.filter(item => item.source === 'tool' && !!item.eventId && item.eventId === tool.id &&
      item.toolName === tool.name && item.turnId === (tool.turnId ?? turnId) &&
      item.agentId === tool.agentId && item.attempt === tool.attempt)
  }
  const index = toolsById(turnEvents)
  const group = new Set(events)
  return items.filter(item => {
    if (item.source !== 'tool' || !item.eventId) return false
    let matched: Tool | undefined
    for (const tool of index.get(item.eventId) ?? []) {
      if (item.toolName !== tool.name || item.turnId !== (tool.turnId ?? turnId) ||
        item.agentId !== tool.agentId || item.attempt !== tool.attempt) continue
      if (matched) return false
      matched = tool
    }
    return matched && (group.has(matched) || events.some(tool => tool.id === matched.id &&
      tool.name === matched.name && tool.agentId === matched.agentId && tool.attempt === matched.attempt &&
      (tool.turnId ?? turnId) === (matched.turnId ?? turnId)))
  })
}

const byTurn = new WeakMap<readonly ThreadEvent[], Map<string, Tool[]>>()
function toolsById(events: readonly ThreadEvent[]) {
  const cached = byTurn.get(events)
  if (cached) return cached
  const index = new Map<string, Tool[]>()
  for (const event of events) {
    if (event.type !== 'tool') continue
    const bucket = index.get(event.id)
    if (bucket) bucket.push(event)
    else index.set(event.id, [event])
  }
  byTurn.set(events, index)
  return index
}
type Tool = Extract<ThreadEvent, { type: 'tool' }>
const NAMED = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'contextCompaction', 'Read', 'Glob', 'Grep', 'Bash', 'Edit', 'Write', 'Tool result'])
/** What an action did, in words; a tool the app does not know keeps the provider's own name. */
const toolName = (name: string): string => NAMED.has(name) ? i18n.t(`thread:activity.names.${name as 'Read'}`) : (oxespaceToolLabel(name) ?? name)

const { commands: COMMANDS, edits: EDITS, reads: READS, searches: SEARCHES } = operations

/** A command that failed: it opens by itself with the end of its output (OXE-529); an integration's payload stays closed. */
const failedCommand = (event: Tool): boolean => COMMANDS.has(event.name) && failedTool(event)

/** "Ran 4 commands, edited 2 files" — what happened, never the raw arguments. */
export function summarizeActivity(events: Tool[]): string {
  const t = i18n.t.bind(i18n)
  const count = (names: Set<string>): number => events.filter(event => names.has(event.name)).length
  const integrations = events.filter(event => event.name === 'mcpToolCall' || event.name.startsWith('mcp__')).length
  const parts: string[] = []
  const commands = count(COMMANDS), reads = count(READS), searches = count(SEARCHES)
  const editEvents = events.filter(event => EDITS.has(event.name))
  const editedFiles = new Set(editEvents.flatMap(event => event.files?.map(file => file.path) ?? []))
  const edits = editedFiles.size || editEvents.length
  if (commands) parts.push(t('thread:activity.ran', { count: commands }))
  if (edits) parts.push(t('thread:activity.edited', { count: edits }))
  if (reads) parts.push(t('thread:activity.read', { count: reads }))
  if (searches) parts.push(t('thread:activity.searched', { count: searches }))
  if (integrations) parts.push(t('thread:activity.used', { count: integrations }))
  const other = events.length - commands - editEvents.length - reads - searches - integrations
  if (other > 0) parts.push(parts.length ? t('thread:activity.other', { count: other }) : t('thread:activity.actionsOnly', { count: other }))
  const text = parts.join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function diagnosticKind(event: Tool): { label: string; className: string } {
  const t = i18n.t.bind(i18n)
  if (event.state === 'cancelled') return { label: t('thread:presentation.cancelled'), className: 'is-unconfirmed' }
  if (event.interrupted) return { label: t('thread:activity.interrupted'), className: 'is-unconfirmed' }
  const text = `${event.detail}\n${event.output ?? ''}`
  if (/not reachable|unavailable after \d+ attempts|request timed out|ECONN(?:REFUSED|RESET)|outcome=infrastructure/i.test(text)) return { label: t('thread:activity.infrastructure'), className: 'is-infrastructure' }
  if (/Quality Controller|outcome=validation|verdict=(?:PASS|WARN|FAIL)/i.test(text)) return { label: t('thread:activity.validation'), className: event.state === 'failed' || /verdict=FAIL/i.test(text) ? 'is-validation-warning' : 'is-validation' }
  return { label: t(event.state === 'failed' ? 'thread:activity.failed' : event.state === 'running' ? 'thread:activity.inProgress' : event.state === 'unknown' ? 'thread:activity.unconfirmed' : 'thread:activity.completed'), className: event.state === 'failed' ? 'is-failure' : event.state === 'unknown' ? 'is-unconfirmed' : '' }
}

/** Strips raw `<tool_use_error>...</tool_use_error>` XML wrapper tags emitted by Claude tool errors. */
export function stripToolUseErrorTags(text: string): string {
  return /<\/?tool_use_error>/i.test(text) ? text.replace(/<\/?tool_use_error>/gi, '').trim() : text
}

/** Runs a person-only recovery command for one interrupted call. */
export type ResolveInterrupted = (command: string) => void
type ResolveTool = (command: string, event: Tool) => void

function ToolRecovery({ event, onResolve, threadId, reference }: {
  event: Tool; onResolve?: ResolveTool; threadId?: string; reference: string
}) {
  const { t } = useTranslation('thread')
  const [state, setState] = useState<ThreadProviderObservation['state'] | 'checking'>()
  const check = async () => {
    if (!threadId || state === 'checking') return
    setState('checking')
    try {
      const result = await window.oxe.thread?.observe?.(threadId, reference)
      setState(result?.state ?? 'unknown')
    } catch { setState('unknown') }
  }
  const message = state === 'checking' ? t('live.checking')
    : state === 'completed' || state === 'interrupted' || state === 'failed' ? t('activity.checkedTurn', { state: t(`live.state.${state}`) })
    : state === 'running' ? t('live.confirmsActiveFull')
    : state === 'awaiting-input' ? t('live.waitingInputFull') : t('live.notConfirmed')
  if (!event.interrupted && !event.interruptedHandled) return null
  return <div className="thread-tool-diagnostic">
    {event.interrupted && !event.interruptedHandled && <><p>{t('activity.interruptedHint')}</p>{onResolve && <div className="thread-tool-diagnostic-actions">
      {threadId && <Button type="button" size="sm" disabled={state === 'checking'} onClick={check}>{t('activity.checkTurn')}</Button>}
      <Button size="sm" variant="primary" disabled={state === 'checking'} onClick={() => onResolve('/continue-interrupted', event)}>{t('activity.continue')}</Button>
      <Button size="sm" onClick={() => onResolve('/dismiss-interrupted', event)}>{t('activity.dismiss')}</Button>
    </div>}{state && <p role="status">{message}</p>}</>}
    {event.interruptedHandled && <p>{t(`activity.interruptedHandled.${event.interruptedHandled}`)}</p>}
  </div>
}

function ThreadToolDiagnostic({ event }: { event: Tool }) {
  const { t } = useTranslation('thread')
  const recordedCut = useToolOutputCuts((state) => state.cuts[event.id])
  const kind = diagnosticKind(event)
  const failureKind = event.state === 'failed' ? threadActionFailure(event.output ?? '') : undefined
  const failure = failureKind && { label: t(`actionFailure.${failureKind}.label`), guidance: t(`actionFailure.${failureKind}.guidance`) }
  const detail = event.detail.trim(), output = stripToolUseErrorTags(event.output ?? '').trim()
  const cut = resolveToolOutputCut(recordedCut, output, event.outputTruncated)
  const displayOutput = cut ? output.slice(0, cut.keptBytes) : output
  const technical = cut
    ? displayOutput
    : [detail && `${t('activity.input')}\n${detail}`, output && `${t('activity.output')}\n${output}`, event.exitCode !== undefined && t('activity.exitCode', { code: event.exitCode })].filter(Boolean).join('\n\n')
  const newline = output.indexOf('\n')
  const firstLine = newline < 0 ? output : output.slice(0, newline)
  const primary = event.state === 'failed'
    ? firstLine || (event.exitCode !== undefined ? t('activity.failedExit', { code: event.exitCode }) : t('activity.failedPlain'))
    : event.state === 'unknown' ? t('activity.notConfirmed')
      : toolSummary(event) || firstLine || kind.label
  const shownStepOutput = failedCommand(event) && displayOutput ? stepOutputTail(displayOutput, false).shown : ''
  const showPrimary = !(shownStepOutput && shownStepOutput.trim() === primary.slice(0, 320).trim())
  return <div className="thread-tool-diagnostic">
    <div className="thread-tool-diagnostic-meta"><span className={kind.className}>{failure?.label ?? kind.label}</span>{event.startedAt && event.completedAt && <time>{t('activity.duration', { ms: formatNumber(Math.max(0, event.completedAt - event.startedAt)) })}</time>}</div>
    {showPrimary && <p>{primary.slice(0, 320)}</p>}
    {failure && <p>{failure.guidance}</p>}
    {/* OXE-529: a failed action shows the end of its output and its exit code, not only its first line. */}
    {shownStepOutput && <pre data-ui="step-output">{shownStepOutput}</pre>}
    {failedCommand(event) && typeof event.exitCode === 'number' && <p className="thread-step-exit" data-ui="step-exit">{t('activity.exitCode', { code: event.exitCode })}</p>}
    {cut && <ToolOutputCutBanner cut={cut} fullOutput={output} toolLabel={toolName(event.name)} />}
    {technical && <details className="thread-tool-technical"><summary>{t('activity.technical')}</summary><pre>{technical}</pre></details>}
  </div>
}

const DIRECTORY_NAMES = new Set(['LS', 'list_dir'])
const EXPLORE_NAMES = new Set([...READS, ...SEARCHES])

function toolInput(detail: string): Record<string, unknown> | undefined {
  const text = detail.trim()
  if (!text.startsWith('{')) return undefined
  try { return JSON.parse(text) as Record<string, unknown> } catch { return undefined }
}

function stepState(event: Tool): 'running' | 'failed' | 'done' | 'unknown' | 'cancelled' {
  if (event.state === 'unknown' || event.state === 'cancelled') return event.state
  if (event.state === 'running') return 'running'
  if (event.state === 'failed' || (typeof event.exitCode === 'number' && event.exitCode !== 0)) return 'failed'
  return 'done'
}

const BADGED = new Set(['query', 'http', 'container', 'other'])

function mcpTitle(name: string): string | undefined {
  const match = /^mcp__(.+?)__(.+)$/.exec(name)
  return match ? `${match[1]} · ${match[2]}` : undefined
}

function httpStatus(output: string | undefined): string {
  return /HTTP\/\d+(?:\.\d+)?\s+(\d{3}\s+[A-Za-z]+)/.exec(output ?? '')?.[1] ?? ''
}

const TABLE_ROWS = 50
const TABLE_COLUMNS = 20
const MAX_TABLE_CHARS = 256 * 1024

function queryTable(output: string | undefined) {
  if (!output || output.length > MAX_TABLE_CHARS || !output.trimStart().startsWith('{')) return undefined
  try {
    const parsed = JSON.parse(output) as { columns?: unknown; rows?: unknown }
    if (!Array.isArray(parsed.columns) || !Array.isArray(parsed.rows)) return undefined
    if (!parsed.columns.length || !parsed.rows.every(row => Array.isArray(row) && row.length === (parsed.columns as unknown[]).length)) return undefined
    return {
      limited: parsed.rows.length > TABLE_ROWS || parsed.columns.length > TABLE_COLUMNS,
      columns: parsed.columns.slice(0, TABLE_COLUMNS).map(String),
      rows: parsed.rows.slice(0, TABLE_ROWS).map(row => row.slice(0, TABLE_COLUMNS).map(String)) as string[][]
    }
  } catch { return undefined }
}

function TargetLink({ threadId, raw, turnId }: { threadId?: string; raw: string; turnId?: string }) {
  if (!threadId || !raw) return <>{raw}</>
  return <PathLink threadId={threadId} raw={raw} turnId={turnId} />
}

/** One read or search inside an exploration, with the lines read or the hits found. */
function ExploreStep({ event, root, threadId }: { event: Tool; root: string; threadId?: string }) {
  const { t } = useTranslation('thread')
  const target = toolRow(event, root).target
  const fullTarget = extractRawToolTarget(event, 'read')
  const search = SEARCHES.has(event.name)
  const directory = DIRECTORY_NAMES.has(event.name)
  const running = event.state === 'running'
  const input = toolInput(event.detail)
  const from = typeof input?.offset === 'number' ? input.offset : undefined
  const limit = typeof input?.limit === 'number' ? input.limit : undefined
  const range = !search && !directory && !running && from !== undefined && limit !== undefined ? t('explore.lines', { from, to: from + limit - 1 }) : ''
  // Only count complete file:line:match records, never a header or a partial stream.
  const records = search && !running && !event.outputTruncated && event.output?.trim() ? event.output.trim().split(/\r?\n/) : []
  const hits = records.length && records.every(line => /^.+?:[1-9]\d*:/.test(line)) ? records.length : undefined
  const verb = directory ? t(running ? 'explore.listing' : 'explore.listed') : t(running ? 'explore.reading' : 'explore.read')
  return <div data-ui="step" data-kind={classifyToolRowKind(event.name)} data-state={stepState(event)} title={fullTarget || target || undefined}>
    {search
      ? <>{t(running ? 'explore.searching' : 'explore.searched')} &quot;<TargetLink threadId={threadId} raw={target} turnId={event.turnId} />&quot;{hits !== undefined && <> · {t('explore.hits', { count: hits })}</>}</>
      : <>{verb} <TargetLink threadId={threadId} raw={target} turnId={event.turnId} />{range ? ` · ${range}` : ''}</>}
  </div>
}

/** A run of reads and searches, closed into one line until the person opens it. */
function ExploreGroup({ events, root, threadId, groupMedia }: { events: Tool[]; root: string; threadId?: string; groupMedia: ThreadMediaGalleryItem[] }) {
  // The catalog's language: the line follows a language switch, like the rest of the conversation.
  const { i18n: bundle } = useTranslation('thread')
  const [open, setOpen] = useState(false)
  const searches = events.filter(event => SEARCHES.has(event.name)).length
  const directories = events.filter(event => DIRECTORY_NAMES.has(event.name)).length
  const running = events.some(event => event.state === 'running')
  const timed = events.every(event => Number.isFinite(event.startedAt) && Number.isFinite(event.completedAt) &&
    event.startedAt! > 0 && event.completedAt! >= event.startedAt!)
  const ms = timed ? Math.max(...events.map(event => event.completedAt!)) - Math.min(...events.map(event => event.startedAt!)) : 0
  const label = exploreSummaryText({ files: events.length - searches - directories, searches, directories, running, ms }, bundle.language)
  return <div data-ui="explore-group">
    <div className="thread-explore-head">
      <Button variant="ghost" size="sm" className="thread-explore-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <ChevronRight size={12} aria-hidden="true" className="thread-explore-chevron" />
        <span className="thread-step-label">{label}</span>
      </Button>
      {groupMedia.length > 0 && (
        <Suspense fallback={null}>
          <LazyMediaThumbStrip items={groupMedia} />
        </Suspense>
      )}
    </div>
    {open && <div data-ui="explore-steps">{events.map(event => <ExploreStep key={toolKey(event)} event={event} root={root} threadId={threadId} />)}</div>}
  </div>
}

/** A command's clock shows once it has run this long (OXE-532). */
export const RUNNING_CLOCK_AFTER_MS = 10_000

/** How long a running action has run, from its start, on the conversation's shared tick (liveClock); from 10 s. */
function RunningFor({ startedAt }: { startedAt: number }) {
  const { t } = useTranslation('thread')
  const now = useLiveNow()
  if (now - startedAt < RUNNING_CLOCK_AFTER_MS) return null
  const time = formatLiveDuration(now - startedAt)
  return <time className="thread-step-elapsed" data-ui="step-elapsed" title={t('live.runningFor', { time })}>{time}</time>
}

/** One tool that is not part of an exploration: its state signal, and the detail it keeps closed. */
function ToolStep({ event, root, threadId, onDraft, stepMedia, suppressAutoOpen }: { suppressAutoOpen: boolean; event: Tool; stepMedia: ThreadMediaGalleryItem[]; root: string; threadId?: string; onDraft?: (text: string) => void }) {
  const { t } = useTranslation('thread')
  const autoExpandFailures = useThreadPrefs(store => store.autoExpandFailures)
  const row = toolRow(event, root)
  const state = stepState(event)
  const [manualOpen, setManualOpen] = useState<boolean>()
  const open = manualOpen ?? (!suppressAutoOpen && autoExpandFailures && state === 'failed' && row.kind === 'run')
  const toggleOpen = (): void => setManualOpen(!open)
  const [visibleLines, setVisibleLines] = useState(STEP_OUTPUT_TAIL)
  const recordedCut = useToolOutputCuts(store => store.cuts[event.id])
  const rawOutput = stripToolUseErrorTags(event.output ?? '')
  const cut = resolveToolOutputCut(recordedCut, rawOutput, event.outputTruncated)
  const output = cut ? rawOutput.slice(0, cut.keptBytes) : rawOutput
  const { shown, hidden } = useMemo(() => open && row.kind === 'run'
    ? stepOutputTail(output, false, visibleLines) : { shown: '', hidden: 0 }, [open, row.kind, output, visibleLines])
  const nextLines = Math.min(STEP_OUTPUT_PAGE, hidden)
  const input = toolInput(event.detail)
  const status = row.kind === 'http' ? httpStatus(event.output) : ''
  const table = useMemo(() => open && row.kind === 'query' && !cut ? queryTable(output) : undefined, [open, row.kind, output, cut])
  const mcp = mcpTitle(event.name)
  const isShellRun = row.kind === 'run' && !event.name.startsWith('mcp__') && !isOxespaceMcpTool(event.name)
  const fullTarget = extractRawToolTarget(event, row.kind)
  const shellSummary = isShellRun ? (summarizeShellCommand(fullTarget || row.target, root) || row.target || toolName(event.name)) : ''
  const showFullCommand = open && isShellRun && Boolean(fullTarget) && fullTarget !== shellSummary
  const sql = typeof input?.sql === 'string' ? input.sql : ''
  const headline = row.kind === 'http' ? [row.target, status].filter(Boolean).join(' ')
    : row.kind === 'other' && mcp ? mcp
      : row.kind === 'query' ? (sql || row.target || toolName(event.name))
        : row.target || toolName(event.name)
  const isEditWithTarget = row.kind === 'edit' && Boolean(row.target)
  const editFile = event.files?.[0]
  const editVerbKey = editFile
    ? (editFile.state === 'cancelled' || editFile.state === 'failed' || editFile.state === 'running' || editFile.state === 'unknown'
        ? editFile.state
        : editFile.kind === 'add' || editFile.kind === 'delete' || editFile.kind === 'rename'
          ? editFile.kind
          : 'update')
    : null
  const editLabel = editVerbKey === 'cancelled' ? t('presentation.cancelled') : editVerbKey ? t(`files.verb.${editVerbKey}`) : t('fold.kinds.edit')
  const openChanges = () => { if (threadId) useThreadWorkbenchStore.getState().setView(threadId, { panel: 'changes' }) }
  const artifactId = event.files?.find(file => file.artifactId)?.artifactId
  const showsPlainOutput = row.kind === 'http' || row.kind === 'other' || row.kind === 'container' || row.kind === 'read' || (row.kind === 'query' && !table) || (row.kind === 'edit' && !(threadId && artifactId))
  return <div data-ui="step" data-kind={row.kind} data-state={state} data-open={open ? 'true' : 'false'}>
    <div className="thread-step-line">
      <span className="thread-step-signal">
        {state === 'unknown' || state === 'cancelled' ? <CircleHelp size={14} aria-hidden="true" /> : state === 'running' ? <Spinner size="sm" decorative /> : <StatusSignal state={state === 'failed' ? 'failed' : 'done'} label={t(`activity.state.${state === 'failed' ? 'failed' : 'completed'}`)} size={14} />}
      </span>
      {state === 'failed' && <span className="thread-failure-label" aria-hidden="true">{t('activity.state.failed')}</span>}
      {(state === 'unknown' || state === 'cancelled') && <span className="thread-activity-state">{t(state === 'unknown' ? 'activity.unconfirmed' : 'presentation.cancelled')}</span>}
      {BADGED.has(row.kind) && <span data-ui="kind-badge" data-kind={row.kind}>{t(`fold.kinds.${row.kind}`)}</span>}
      {isEditWithTarget ? (
        <>
          <Button variant="ghost" size="sm" className="thread-step-toggle thread-step-edit-toggle" aria-expanded={open} title={t('files.expand', { path: row.target })} onClick={toggleOpen}>
            <ChevronRight size={12} aria-hidden="true" className="thread-step-chevron" />
            <span>{editLabel}</span>
          </Button>
          <Button variant="ghost" size="sm" data-ui="file-pill" title={fullTarget || row.target} aria-expanded={threadId && artifactId ? open : undefined} onClick={threadId && artifactId ? toggleOpen : openChanges}>
            <span className="thread-step-label">{row.target}</span>
          </Button>
        </>
      ) : isShellRun ? (
        <Button variant="ghost" size="sm" className="thread-step-toggle" aria-expanded={open} title={fullTarget || shellSummary} onClick={toggleOpen}>
          <code>$ <span>{shellSummary}</span></code>
        </Button>
      ) : (
        <Button variant="ghost" size="sm" className="thread-step-toggle" aria-expanded={open} title={fullTarget || headline} onClick={toggleOpen}>
          <span className="thread-step-label">{headline}</span>
        </Button>
      )}
      {state === 'running' && event.startedAt !== undefined && <RunningFor startedAt={event.startedAt} />}
      {/* OXE-529: a failed command says its exit code in its own row, quiet, not as a red line under the output. */}
      {state === 'failed' && typeof event.exitCode === 'number' && <span className="thread-step-exit" data-ui="step-exit">{t('activity.exitCode', { code: event.exitCode })}</span>}
      {(row.meta.additions || row.meta.deletions) ? <span className="thread-step-stats">+{row.meta.additions ?? 0} −{row.meta.deletions ?? 0}</span> : null}
      {stepMedia.length > 0 && (
        <Suspense fallback={null}>
          <LazyMediaThumbStrip items={stepMedia} />
        </Suspense>
      )}
    </div>
    {showFullCommand && <pre data-ui="step-command">{fullTarget}</pre>}
    {open && row.kind === 'run' && output && <>
      {cut && <ToolOutputCutBanner cut={cut} fullOutput={rawOutput} toolLabel={headline} />}
      <pre data-ui="step-output">{shown}</pre>
      {hidden > 0 && <Button variant="ghost" size="sm" className="thread-step-more" onClick={() => setVisibleLines(value => value + nextLines)}>{t('steps.showMoreLines', { count: nextLines })}</Button>}
    </>}
    {table && <>
      {table.limited && <p>{t('queryOutput.preview', { rows: table.rows.length, columns: table.columns.length })}</p>}
      <div className="thread-query-preview" role="region" tabIndex={0} aria-label={t('queryOutput.table')}>
      <table>
      <thead><tr>{table.columns.map((column, index) => <th scope="col" key={index}>{column}</th>)}</tr></thead>
      <tbody>{table.rows.map((cells, index) => <tr key={index}>{cells.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>)}</tbody>
      </table>
      </div>
      {table.limited && <details><summary>{t('queryOutput.raw')}</summary><pre data-ui="step-output">{output}</pre></details>}
    </>}
    {open && showsPlainOutput && output && <>
      {cut && <ToolOutputCutBanner cut={cut} fullOutput={rawOutput} toolLabel={headline} />}
      <pre data-ui="step-output">{output}</pre>
    </>}
    {open && row.kind === 'edit' && threadId && artifactId && <ThreadInlineEvidence threadId={threadId} artifactId={artifactId} onComment={(_line, body) => onDraft?.(body)} />}
  </div>
}

function segmentTools(events: Tool[]): Array<{ kind: 'explore' | 'other'; events: Tool[] }> {
  const out: Array<{ kind: 'explore' | 'other'; events: Tool[] }> = []
  for (const event of events) {
    const kind = EXPLORE_NAMES.has(event.name) && !needsAttention(event) ? 'explore' : 'other'
    const last = out.at(-1)
    if (last?.kind === kind) last.events.push(event)
    else out.push({ kind, events: [event] })
  }
  return out
}

function DebugTool({ event, root }: { event: Tool; root: string }) {
  const [expanded, setExpanded] = useState<boolean>()
  const open = expanded ?? needsAttention(event)
  return <div className="thread-activity-debug">
    <ToolRowView row={toolRow(event, root)} expanded={open} onSelect={() => setExpanded(!open)} />
    <code>{event.id} · {event.state}</code>
    {open && <ThreadToolDiagnostic event={event} />}
  </div>
}

export function ThreadActivityGroup({ events, turnId, turnEvents, mode = 'verbose', rootPath = '', threadId, onResolveInterrupted, onDraft }: { events: Tool[]; mode?: ThreadViewMode; rootPath?: string; threadId?: string; turnId?: string; turnEvents?: readonly ThreadEvent[]; onResolveInterrupted?: ResolveInterrupted; onDraft?: (text: string) => void }) {
  const generation = useThreadStore(state => threadId
    ? (state.snapshot?.thread.id === threadId ? state.snapshot : state.snapshotCache[threadId])?.thread.generation
    : undefined)
  const resolve: ResolveTool | undefined = onResolveInterrupted && ((command, event) => {
    const legacy = !threadId && !event.turnId && !event.agentId && event.attempt === undefined &&
      /^\S+$/.test(event.id) && !event.id.startsWith(RECOVERY_PREFIX)
    onResolveInterrupted(`${command} ${legacy ? event.id : recoveryReference(event, generation)}`)
  })
  return <>
    <ActivityRows turnEvents={turnEvents} turnId={turnId} events={events} mode={mode} rootPath={rootPath} threadId={threadId} onDraft={onDraft} />
    {events.map(event => {
      if (!event.interrupted && !event.interruptedHandled) return null
      const reference = recoveryReference(event, generation)
      return <ToolRecovery key={JSON.stringify([threadId, reference])} threadId={threadId} reference={reference} event={event} onResolve={resolve} />
    })}
  </>
}

// During a turn, only a confirmed retry of the same command closes its automatic preview.
function successfulRetries(events: readonly Tool[]): Set<Tool> {
  const retried = new Set<Tool>()
  if (!events.some(failedCommand)) return retried
  const succeeded = new Set<string>()
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (!COMMANDS.has(event.name) || !event.detail.trim() || event.interrupted || event.state === 'unknown') continue
    const key = JSON.stringify([event.turnId, event.agentId, event.name, event.detail])
    if (event.state === 'completed' && event.exitCode === 0) succeeded.add(key)
    else if (failedCommand(event) && succeeded.has(key)) retried.add(event)
  }
  return retried
}

function ActivityRows({ events, turnId, turnEvents, mode, rootPath, threadId, onDraft }: { events: Tool[]; turnId?: string; turnEvents?: readonly ThreadEvent[]; mode: ThreadViewMode; rootPath: string; threadId?: string; onDraft?: (text: string) => void }) {
  const { t } = useTranslation('thread')
  const autoExpandFailures = useThreadPrefs(store => store.autoExpandFailures)
  const gallery = useThreadMediaGallery()
  const groupMedia = useMemo(() => filterMediaForEvents(gallery?.items, events, turnId, turnEvents), [gallery?.items, events, turnId, turnEvents])
  const running = events.some(event => event.state === 'running'), failures = events.filter(event => event.state === 'failed').length, unconfirmed = events.filter(event => event.state === 'unknown').length
  const finished = mode === 'normal' && !!turnEvents && !!turnCompletion(turnEvents)
  const retried = useMemo(() => mode === 'normal' && !finished ? successfulRetries(events) : undefined, [mode, events, finished])
  if (mode === 'debug') return <>{events.map(event => <DebugTool key={toolKey(event)} event={event} root={rootPath} />)}</>
  if (mode === 'normal') {
    return <>{segmentTools(events).map(part => part.kind === 'explore'
      ? <ExploreGroup groupMedia={filterMediaForEvents(groupMedia, part.events, turnId)} key={toolKey(part.events[0])} events={part.events} root={rootPath} threadId={threadId} />
      : part.events.map(event => <ToolStep suppressAutoOpen={finished || !!retried?.has(event)} stepMedia={filterMediaForEvents(groupMedia, [event], turnId)} key={toolKey(event)} event={event} root={rootPath} threadId={threadId} onDraft={onDraft} />))}</>
  }
  const commands = events.every(event => COMMANDS.has(event.name))
  const reading = events.every(event => READS.has(event.name) || SEARCHES.has(event.name))
  if (events.length === 1) {
    const event = events[0]
    return <details className={`thread-activity-single${failedTool(event) ? ' has-failure' : ''}`} open={(autoExpandFailures && failedCommand(event)) || undefined}>
      <summary>{event.state === 'running' ? <Spinner size="sm" decorative /> : event.state === 'failed' ? <CircleAlert size={14} /> : event.state === 'unknown' || event.state === 'cancelled' ? <CircleHelp size={14} /> : <TerminalSquare size={14} />}
        {needsAttention(event) && <span className="thread-activity-state">{t(event.state === 'cancelled' ? 'presentation.cancelled' : event.state === 'unknown' ? 'activity.unconfirmed' : 'activity.failed')}</span>}
        <span>{mode === 'verbose' ? toolName(event.name) : summarizeActivity([event])}{mode === 'verbose' && <small>{toolSummary(event)}</small>}</span>{event.state === 'running' && event.startedAt !== undefined && <RunningFor startedAt={event.startedAt} />}<ChevronDown size={14} className="thread-activity-chevron" />{groupMedia.length > 0 && <Suspense fallback={null}><LazyMediaThumbStrip items={groupMedia} /></Suspense>}</summary>
      <ThreadToolDiagnostic event={event} />
    </details>
  }
  return <details className={`thread-activity-group${failures ? ' has-failure' : ''}`} open={(autoExpandFailures && events.some(failedCommand)) || undefined}>
    <summary>{running ? <Spinner size="sm" decorative /> : failures ? <CircleAlert size={14} /> : unconfirmed ? <CircleHelp size={14} /> : <Check size={14} />}{mode === 'verbose'
      ? <span>{t(running ? 'activity.running' : failures ? 'activity.attention' : unconfirmed ? 'activity.verify' : commands ? 'activity.ranCommands' : reading ? 'activity.explored' : 'activity.completedActions')}<small>{t('activity.count', { count: events.length })}{failures ? t('activity.failedCount', { count: failures }) : ''}{unconfirmed ? t('activity.unconfirmedCount', { count: unconfirmed }) : ''}</small></span>
      : <span>{summarizeActivity(events)}{running ? '…' : ''}{(failures > 0 || unconfirmed > 0) && <small>{failures ? t('activity.failedCount', { count: failures }) : ''}{unconfirmed ? t('activity.unconfirmedCount', { count: unconfirmed }) : ''}</small>}</span>}<ChevronDown size={14} className="thread-activity-chevron" />{groupMedia.length > 0 && <Suspense fallback={null}><LazyMediaThumbStrip items={groupMedia} /></Suspense>}</summary>
    <div className="thread-activity-items">{events.map(event => <ActivityItem key={toolKey(event)} event={event} />)}</div>
  </details>
}

function ActivityItem({ event }: { event: Tool }) {
  const { t } = useTranslation('thread')
  const autoExpandFailures = useThreadPrefs(store => store.autoExpandFailures)
  return <details className="thread-activity-item" open={(autoExpandFailures && failedCommand(event)) || undefined}>
    <summary><TerminalSquare size={14} /><span>{toolName(event.name)}<small>{toolSummary(event)}</small></span><span className="thread-activity-state">{event.state === 'cancelled' ? t('presentation.cancelled') : t(`activity.state.${event.state === 'running' || event.state === 'failed' || event.state === 'unknown' ? event.state : 'completed'}`)}</span></summary>
    <ThreadToolDiagnostic event={event} />
  </details>
}
