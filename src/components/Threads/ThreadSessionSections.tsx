import { visibleInterval } from './visibleInterval'
import { useBackgroundExpiry } from './useBackgroundExpiry'
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { Check, Copy, FileCode2, Folder, GitBranch, Globe } from 'lucide-react'
import { threadProductName } from '../../../shared/threadProviders'
import { useTranslation } from 'react-i18next'
import type { ThreadContextReport, ThreadSnapshot } from '../../../shared/types/thread'
import type { Workspace } from '../../../shared/types/workspace'
import type { ThreadPanel } from '../../store/thread-workbench.store'
import { useUIStore } from '../../store/ui.store'
import { useGitBranch } from '../../hooks/useGitBranch'
import { Badge, Button, IconButton, LoadingState, Meter, Notice } from '../../ui'
import { formatMainMessage } from '../../i18n/mainMessage'
import { worktreeNoticeIntent } from '../Worktree/WorktreeCreationNotices'
import { formatClock, formatNumber } from '../../utils/formatTime'
import { evaluatePromptCacheStatus } from '../../../shared/prompt-cache'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { compactTokens } from './ThreadUsagePanel'
import { formatPromptCacheHint } from './promptCacheLabel'
import { formatThreadCost } from './threadCost'
import { ThreadMcpServerList } from './ThreadMcpServerList'
import { ThreadIntegratedTools } from './ThreadIntegratedTools'
import { changeSummary, threadChanges, threadFileLabel, threadWorkingRoot } from './threadChanges'
import { sessionBackground, sessionContext, sessionToolUse } from './threadSessionModel'
import { computeTurnWaterfall, formatWaterfallMs } from './turnWaterfall'
import styles from './ThreadSessionPanel.module.css'

/** How many tools, files and pages a section lists before it says how many more there are. */
const LISTED = 6

export interface SessionSectionProps {
  snapshot: ThreadSnapshot
  workspace?: Workspace
  running: boolean
  onOpenPanel(panel: ThreadPanel): void
  onCompact?: () => void
}

const lastSegment = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path

function NativeSessionId({ id }: { id: string }): ReactElement {
  const { t } = useTranslation('thread')
  const [status, setStatus] = useState<'copied' | 'failed' | null>(null)
  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(null), 2000)
    return () => clearTimeout(timer)
  }, [status])
  const copy = async () => {
    try { await navigator.clipboard.writeText(id); setStatus('copied') }
    catch { setStatus('failed') }
  }
  return <div className={styles.sessionId}>
    <div className={styles.envKey}>
      <span>{t('commandDialog.nativeId')}</span>
      <IconButton size="sm" variant="ghost" label={t('commandDialog.copyNativeId')} onClick={() => void copy()}
        icon={status === 'copied' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} />
      <span aria-live="polite">{status === 'failed' ? t('commandDialog.copyFailed') : status ? t('approvalDetails.copied') : ''}</span>
    </div>
    <code>{id}</code>
  </div>
}

/** Project, folder, worktree, branch, agent and model as a dense icon-led list. */
export function SessionEnvironment({ snapshot, workspace }: SessionSectionProps): ReactElement {
  const { t } = useTranslation('thread')
  const thread = snapshot.thread
  const root = threadWorkingRoot(thread)
  const branch = useGitBranch(thread.workspaceId, root)
  const observed = thread.observedLocation
  const projectName = workspace?.name ?? lastSegment(thread.rootPath)
  const hasWorktree = Boolean(thread.ownedWorktree || (observed?.sameRepository && observed.checkoutRoot))
  const worktree = thread.ownedWorktree ? t('sessionPanel.environment.worktreeOwn')
    : observed?.sameRepository && observed.checkoutRoot ? t('sessionPanel.environment.worktreeMoved')
      : t('sessionPanel.environment.worktreeNone')
  const refusals = (thread.ownedWorktree?.notices ?? []).filter(notice => worktreeNoticeIntent(notice) === 'warning')
  const branchName = branch?.branch ?? thread.ownedWorktree?.branch
  const model = thread.model ?? thread.contextReport?.model ?? thread.sessionModel
  return <div className={styles.card}>
    <div className={styles.envList}>
      <div className={styles.envRow} title={root}>
        <span className={styles.envKey}>
          <span className={styles.envIcon} aria-hidden="true"><Folder size={13} /></span>
          <span>{t('sessionPanel.environment.project')}</span>
        </span>
        <span className={styles.envValue}>
          <strong>{projectName}</strong>
        </span>
      </div>
      <div className={styles.envRow}>
        <span className={styles.envKey}>
          <span className={styles.envIcon} aria-hidden="true"><GitBranch size={13} /></span>
          <span>{t('sessionPanel.environment.branch')}</span>
        </span>
        <span className={styles.envValue}>
          {branchName ? <code>{branchName}</code> : <span className={styles.muted}>{t('sessionPanel.environment.branchUnknown')}</span>}
          {hasWorktree && <span className={styles.envMeta}> · {worktree}</span>}
        </span>
      </div>
      {observed && !observed.sameRepository && (
        <div className={styles.envRow} title={observed.cwd}>
          <span className={styles.envKey}>
            <span className={styles.envIcon} aria-hidden="true"><Folder size={13} /></span>
            <span>{t('sessionPanel.environment.outside')}</span>
          </span>
          <span className={styles.envValue}>
            <span className={styles.path}>{observed.cwd}</span>
          </span>
        </div>
      )}
      <div className={styles.envRow}>
        <span className={styles.envKey}>
          <span className={styles.envIcon} aria-hidden="true"><AgentProviderIcon provider={thread.provider} size={13} /></span>
          <span>{t('sessionPanel.environment.agent')}</span>
        </span>
        <span className={styles.envValue}>
          <strong>{threadProductName(thread.provider)}</strong>
          <span className={styles.envMeta}> · <span className="sr-only">{t('sessionPanel.environment.model')}</span>{model ?? t('sessionPanel.environment.modelDefault')}</span>
        </span>
      </div>
      {thread.nativeSessionId && <NativeSessionId key={thread.nativeSessionId} id={thread.nativeSessionId} />}
    </div>
    {/* DESIGN on #487: what creating the worktree refused stays reachable here after the first message, whatever was
        dismissed on the opening screen; info notices stay there only. Same words as there. */}
    {refusals.length > 0 && <Notice intent="warning" className={styles.worktreeNotices}>
      <ul data-testid="session-worktree-refusals">{refusals.map((notice, index) => <li key={`${notice.code}-${index}`}>{formatMainMessage(notice)}</li>)}</ul>
    </Notice>}
  </div>
}

/** Per-bridge cache so reopening Conversation details never flashes "No context report yet". */
const contextReportCacheByBridge = new WeakMap<object, Map<string, ThreadContextReport>>()
function readContextReportCache(threadId: string): ThreadContextReport | null {
  const api = window.oxe?.thread
  return api ? contextReportCacheByBridge.get(api)?.get(threadId) ?? null : null
}
function writeContextReportCache(threadId: string, report: ThreadContextReport): void {
  const api = window.oxe?.thread
  if (!api) return
  let map = contextReportCacheByBridge.get(api)
  if (!map) { map = new Map(); contextReportCacheByBridge.set(api, map) }
  const current = map.get(threadId)
  if (current && current.capturedAt > report.capturedAt) return
  if (map.size >= 60 && !map.has(threadId)) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(threadId, report)
}

/**
 * The context window as the latest usage event reported it, by category, with Compact. While idle it asks the
 * provider once for a fresher report, as the composer's ring does; the newer of the two is shown.
 */
export function SessionContextSection({ snapshot, running, onCompact }: SessionSectionProps): ReactElement {
  const { t } = useTranslation('thread')
  const thread = snapshot.thread
  const stored = thread.contextReport
  const cached = readContextReportCache(thread.id)
  const canReadContext = Boolean(!running && window.oxe?.thread?.contextUsage)
  const [fresh, setFresh] = useState<ThreadContextReport | null>(() => cached)
  const [loadingContext, setLoadingContext] = useState<boolean>(() => Boolean(!stored && !cached && canReadContext))
  const [now, setNow] = useState(() => Date.now())
  const prevThreadRef = useRef(thread.id)
  if (prevThreadRef.current !== thread.id) {
    prevThreadRef.current = thread.id
    const nextCached = readContextReportCache(thread.id)
    setFresh(nextCached)
    setLoadingContext(Boolean(!stored && !nextCached && canReadContext))
  }
  useEffect(() => {
    if (stored) writeContextReportCache(thread.id, stored)
  }, [thread.id, stored])
  useEffect(() => {
    const read = window.oxe?.thread?.contextUsage
    if (running || !read) { setLoadingContext(false); return }
    let live = true
    if (!stored && !readContextReportCache(thread.id)) setLoadingContext(true)
    void read(thread.id)
      .then(value => {
        if (!live) return
        if (value) {
          writeContextReportCache(thread.id, value)
          setFresh(value)
        }
      }, () => undefined)
      .finally(() => { if (live) setLoadingContext(false) })
    return () => { live = false }
  }, [thread.id, running, stored])
  useEffect(() => {
    if (running || !thread.promptCache) return
    return visibleInterval(() => setNow(Date.now()), 30_000)
  }, [running, thread.promptCache])
  const candidate = fresh ?? cached
  const report = candidate && (!stored || candidate.capturedAt >= stored.capturedAt) ? candidate : stored
  const context = useMemo(() => sessionContext(report), [report])
  const cacheStatus = evaluatePromptCacheStatus(thread.promptCache, now)
  const cacheHint = formatPromptCacheHint(cacheStatus, t)
  const cost = thread.costReport
  const waterfall = useMemo(() => computeTurnWaterfall(snapshot.events, snapshot.turns?.at(-1)), [snapshot.events, snapshot.turns])
  const waterfallParts = waterfall
    ? [
        ...(waterfall.prepMs !== undefined ? [t('sessionPanel.context.waterfallPrep', { time: formatWaterfallMs(waterfall.prepMs) })] : []),
        ...(waterfall.connectMs !== undefined ? [t('sessionPanel.context.waterfallConnect', { time: formatWaterfallMs(waterfall.connectMs) })] : []),
        ...(waterfall.dispatchMs !== undefined ? [t('sessionPanel.context.waterfallDispatch', { time: formatWaterfallMs(waterfall.dispatchMs) })] : []),
        ...(waterfall.firstActivityMs !== undefined ? [t('sessionPanel.context.waterfallFirstActivity', { time: formatWaterfallMs(waterfall.firstActivityMs) })] : []),
        ...(waterfall.firstTextMs !== undefined ? [t('sessionPanel.context.waterfallFirstText', { time: formatWaterfallMs(waterfall.firstTextMs) })] : []),
        ...(waterfall.compactionMs !== undefined ? [t('sessionPanel.context.waterfallCompaction', { time: formatWaterfallMs(waterfall.compactionMs) })] : []),
        ...(waterfall.toolsMs !== undefined ? [t('sessionPanel.context.waterfallTools', { time: formatWaterfallMs(waterfall.toolsMs) })] : []),
        ...(waterfall.totalMs !== undefined ? [t('sessionPanel.context.waterfallTotal', { time: formatWaterfallMs(waterfall.totalMs) })] : [])
      ].join(' · ')
    : ''
  const compactBlocked = running ? t('sessionPanel.context.compactBusy') : !context?.used ? t('sessionPanel.context.compactEmpty') : ''
  const compactButton = onCompact && <div className={styles.actions}>
    <Button size="sm" disabled={Boolean(compactBlocked)} title={compactBlocked || t('sessionPanel.context.compactHint')} onClick={onCompact}>{t('sessionPanel.context.compact')}</Button>
    {compactBlocked && <span className={styles.muted}>{compactBlocked}</span>}
  </div>
  if (!context && loadingContext) return <LoadingState label={t('common.loading')} />
  if (!context) return <div className={styles.card}>
    <div className={styles.cardBlock}>
      <p className={styles.emptyLine}>{t('sessionPanel.context.empty')}</p>
      <p className={styles.emptyHint}>{t('sessionPanel.context.emptyHint')}</p>
    </div>
    {waterfallParts && <div className={styles.notes}><p className={styles.note} data-testid="session-turn-waterfall">{t('sessionPanel.context.waterfall', { parts: waterfallParts })}</p></div>}
    {compactButton}
  </div>
  const segments = [
    ...context.rows.map(item => ({ key: item.bucket, tokens: item.tokens })),
    ...(context.unattributed > 0 ? [{ key: 'unattributed', tokens: context.unattributed }] : []),
    ...(context.reserved > 0 ? [{ key: 'reserved', tokens: context.reserved }] : [])
  ]
  const barTotal = Math.max(context.window, context.used + context.reserved)
  const row = (key: string, label: string, tokens: number, kind?: 'free' | 'reserved') => <tr key={key} data-kind={kind}>
    <th scope="row"><span className={styles.rowLabel}><span className={styles.swatch} data-bucket={key} aria-hidden="true" /><span>{label}</span></span></th><td>{compactTokens(tokens)}</td><td>{formatNumber(tokens / context.window, { style: 'percent', maximumFractionDigits: 1 })}</td>
  </tr>
  return <div className={styles.card}>
    <div className={styles.cardBlock}>
      <Meter label={t('sessionPanel.context.meter')} value={context.used} max={context.window}
        detail={t(context.over ? 'sessionPanel.context.detailOver' : 'sessionPanel.context.detail', { used: compactTokens(context.used), total: compactTokens(context.window), percent: context.percent })} />
      {context.itemized && segments.length > 1 && <div className={styles.segmentedBar} data-testid="session-context-bar" aria-hidden="true">
        {segments.map(seg => (
          <span
            key={seg.key}
            className={styles.segment}
            data-bucket={seg.key}
            style={{ width: `${Math.max(0.6, (seg.tokens / barTotal) * 100)}%` }}
          />
        ))}
      </div>}
      <table className={styles.table} aria-label={t('sessionPanel.context.breakdown')} data-testid="session-context-breakdown">
        <thead className="sr-only"><tr><th scope="col">{t('sessionPanel.context.category')}</th><th scope="col">{t('sessionPanel.context.tokens')}</th><th scope="col">{t('sessionPanel.context.share')}</th></tr></thead>
        <tbody>
          {context.rows.map(item => row(item.bucket, t(`sessionPanel.context.buckets.${item.bucket}`), item.tokens))}
          {context.unattributed > 0 && row('unattributed', context.itemized ? t('sessionPanel.context.unattributed') : t('sessionPanel.context.total'), context.unattributed)}
          {row('free', t('sessionPanel.context.free'), context.free, 'free')}
          {context.reserved > 0 && row('reserved', t('sessionPanel.context.reserved'), context.reserved, 'reserved')}
        </tbody>
      </table>
    </div>
    <div className={styles.notes}>
      {cost && cost.turns > 0 && <p className={styles.note}>{t(cost.source === 'codex-token-usage' || cost.source === 'antigravity-usage' ? 'sessionPanel.context.cost' : 'sessionPanel.context.costReported', { cost: formatThreadCost(cost.totalUsd), count: cost.turns })}</p>}
      {waterfallParts && <p className={styles.note} data-testid="session-turn-waterfall">{t('sessionPanel.context.waterfall', { parts: waterfallParts })}</p>}
      {cacheHint && <p className={styles.note} data-testid="session-prompt-cache-status" data-cache-state={cacheStatus.kind}>{cacheHint}</p>}
      {context.deferred > 0 && <p className={styles.note}>{t('sessionPanel.context.deferred', { tokens: compactTokens(context.deferred) })}</p>}
      {context.autoCompactAt !== undefined && <p className={styles.note}>{t('sessionPanel.context.autoCompact', { tokens: compactTokens(context.autoCompactAt) })}</p>}
      {!context.itemized && <p className={`${styles.note} ${styles.noteMuted}`}>{t('sessionPanel.context.notItemized', { provider: threadProductName(thread.provider) })}</p>}
      <p className={`${styles.note} ${styles.noteMuted}`}>{t('sessionPanel.context.capturedAt', { time: formatClock(context.capturedAt, { hour: '2-digit', minute: '2-digit' }) })}</p>
    </div>
    {compactButton}
  </div>
}

/** The providers' internal tool ids, said in words (OXE-559: "fileChange" was shown as is); other names are the tools' own. */
const TOOL_NAMES = new Set(['fileChange', 'commandExecution', 'mcpToolCall', 'contextCompaction', 'webSearch', 'imageView'])

/** MCP servers the session reported and the tools this conversation called. Read-only. */
export function SessionTools({ snapshot }: SessionSectionProps): ReactElement {
  const { t } = useTranslation('thread')
  const tools = useMemo(() => sessionToolUse(snapshot.events), [snapshot.events])
  const servers = snapshot.thread.mcpServers?.servers
  const toolName = (name: string): string => TOOL_NAMES.has(name) ? t(`sessionPanel.tools.names.${name as 'fileChange'}`) : name
  return <div className={styles.cardStack}>
    <div className={styles.card}>
      <div className={styles.cardHeader}>
        <h4 className={styles.subheading}>{t('sessionPanel.tools.used')}</h4>
        {tools.length > 0 && <span className={styles.count}>{t('sessionPanel.tools.calls', { count: tools.reduce((sum, item) => sum + item.calls, 0) })}</span>}
      </div>
      {tools.length ? <ul className={styles.list} aria-label={t('sessionPanel.tools.used')}>
        {tools.slice(0, LISTED).map(tool => <li key={`${tool.mcpServer ?? ''}:${tool.name}`}>
          <span className={styles.name} title={toolName(tool.name)}>{toolName(tool.name)}</span>
          {tool.mcpServer && <Badge>{tool.mcpServer}</Badge>}
          <span className={styles.count}>{t('sessionPanel.tools.calls', { count: tool.calls })}{tool.failed > 0 && <> · <span className={styles.failed}>{t('sessionPanel.tools.failed', { count: tool.failed })}</span></>}</span>
        </li>)}
      </ul> : <div className={styles.cardBlock}><p className={styles.emptyLine}>{t('sessionPanel.tools.none')}</p></div>}
      {tools.length > LISTED && <p className={styles.cardFooterNote}>{t('sessionPanel.more', { count: tools.length - LISTED })}</p>}
    </div>

    <div className={styles.card}>
      <div className={styles.cardHeader}>
        <h4 className={styles.subheading}>{t('sessionPanel.tools.mcp')}</h4>
        <Button size="sm" variant="secondary" onClick={() => useUIStore.getState().openMcpPanel()}>{t('sessionPanel.tools.manage')}</Button>
      </div>
      <ThreadIntegratedTools rootPath={snapshot.thread.rootPath} servers={servers} collapsible />
      <div className={styles.cardBlock}>
        {servers ? <ThreadMcpServerList servers={servers} workspaceId={snapshot.thread.workspaceId} /> : <p className={styles.emptyLine}>{t('sessionPanel.tools.mcpUnknown')}</p>}
      </div>
    </div>
  </div>
}

interface PreviewPage { id: string; url: string }

/** Files the agent changed and pages open in this conversation's browser. */
export function SessionOutputs({ snapshot, onOpenPanel }: SessionSectionProps): ReactElement {
  const { t } = useTranslation('thread')
  const entries = useMemo(() => threadChanges(snapshot.events), [snapshot.events])
  const summary = changeSummary(entries)
  const root = threadWorkingRoot(snapshot.thread)
  const files = [...new Set(entries.map(entry => threadFileLabel(entry.file.path, root)))]
  const [result, setResult] = useState<{ threadId: string; pages: PreviewPage[] } | null>(null)
  const id = snapshot.thread.id
  const pages = result?.threadId === id ? result.pages : []
  useEffect(() => {
    const preview = window.oxe?.browserPreview
    if (!preview?.listTabs) return
    let live = true
    const show = (pages: PreviewPage[]) => { if (live) setResult({ threadId: id, pages }) }
    void preview.listTabs({ ownerKey: `thread:${id}` }).then(show, () => show([]))
    return () => { live = false }
  }, [id])
  return <div className={styles.cardStack}>
    <div className={styles.card}>
      <div className={styles.cardHeader}>
        <h4 className={styles.subheading}>{t('sessionPanel.outputs.files')}</h4>
        {files.length > 0 && <span className={styles.count}>{summary.exact ? <><span className={styles.added}>+{summary.additions}</span> <span className={styles.removed}>−{summary.deletions}</span></> : t('sessionPanel.outputs.summary', { count: summary.files })}</span>}
      </div>
      {files.length ? <>
        <ul className={styles.list} aria-label={t('sessionPanel.outputs.files')}>{files.slice(0, LISTED).map(file => <li key={file}><FileCode2 size={13} className={styles.itemIcon} aria-hidden="true" /><span className={styles.name} title={file}>{file}</span></li>)}</ul>
        {files.length > LISTED && <p className={styles.cardFooterNote}>{t('sessionPanel.more', { count: files.length - LISTED })}</p>}
        <div className={styles.actions}><Button size="sm" variant="secondary" onClick={() => onOpenPanel('changes')}>{t('sessionPanel.outputs.review')}</Button></div>
      </> : <div className={styles.cardBlock}><p className={styles.emptyLine}>{t('sessionPanel.outputs.none')}</p></div>}
    </div>

    <div className={styles.card}>
      <div className={styles.cardHeader}>
        <h4 className={styles.subheading}>{t('sessionPanel.outputs.previews')}</h4>
        <Button size="sm" variant="secondary" onClick={() => onOpenPanel('preview')}>{t('sessionPanel.outputs.openBrowser')}</Button>
      </div>
      {pages?.length ? <ul className={styles.list} aria-label={t('sessionPanel.outputs.previews')}>{pages.slice(0, LISTED).map(page => <li key={page.id}><Globe size={13} className={styles.itemIcon} aria-hidden="true" /><Button variant="ghost" size="sm" className={styles.name} title={page.url} onClick={() => {
          const ownerKey = 'thread:' + id
          void window.oxe.browserPreview.session({ownerKey, action:'select', tabId:page.id}).then(session => {
            window.dispatchEvent(new CustomEvent('oxe:preview-selected', { detail: session }))
            onOpenPanel('preview')
          }).catch(() => onOpenPanel('preview'))
        }}>{page.url}</Button></li>)}</ul>
        : <div className={styles.cardBlock}><p className={styles.emptyLine}>{t('sessionPanel.outputs.noPreviews')}</p></div>}
    </div>
  </div>
}

/** Agents and tasks the provider started and has not finished. */
export function SessionBackground({ snapshot, onOpenPanel }: SessionSectionProps): ReactElement {
  const { t } = useTranslation('thread')
  useBackgroundExpiry(snapshot.thread)
  const work = sessionBackground(snapshot.events, snapshot.thread.background)
  return <div className={styles.card}>
    {work.agents || work.tasks ? <ul className={styles.list}>
      {work.agents > 0 && <li><span className={styles.name}>{t('sessionPanel.background.agents', { count: work.agents })}</span></li>}
      {work.tasks > 0 && <li><span className={styles.name}>{t('sessionPanel.background.tasks', { count: work.tasks })}</span></li>}
    </ul> : <div className={styles.cardBlock}><p className={styles.emptyLine}>{t('sessionPanel.background.none')}</p></div>}
    <div className={styles.actions}><Button size="sm" variant="secondary" onClick={() => onOpenPanel('background')}>{t('sessionPanel.background.open')}</Button></div>
  </div>
}
