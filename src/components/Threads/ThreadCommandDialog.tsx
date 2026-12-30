import { useEffect, useState } from 'react'
import { threadAgentName } from '../../../shared/threadProviders'
import { useTranslation } from 'react-i18next'
import type { ThreadSnapshot } from '../../../shared/types/thread'
import type { DelegationTask } from '../../../shared/types/delegation'
import type { SessionSummary } from '../../../shared/types/session'
import { useThreadStore } from '../../store/thread.store'
import { DetailList } from '../Navigation/DetailList'
import { ThreadUsageDetails } from './ThreadFailureCard'
import ThreadEventsPanel from './ThreadEventsPanel'
import ThreadPermissionsPanel from './ThreadPermissionsPanel'
import ThreadUsagePanel from './ThreadUsagePanel'
import { CodexCommandDialog, CodexMenu } from './ThreadCommandDialogCodex'
import { codexSection, nativeResumeSessions, type ThreadPanelState } from './threadCommandPanels'
import { threadNavigationStatus } from './threadNavigationStatus'
import { ThreadSidebarRow } from './ThreadSidebarRow'
import { PanelRow, ResumeSessionRow, ResumeTaskRow } from './ThreadResumeRows'
import { relativeAge } from './threadAge'
import { compactModelLabel } from './threadModelName'
import { Button, ConfirmDialog, cx, Dialog, EmptyState, ErrorState, LoadingState, Skeleton, Spinner, TextField } from '../../ui'
import { formatDateTime } from '../../utils/formatTime'
import { displayThreadTitle, namedThreadTitle } from './threadTitle'
import { localizeConfirmation } from './threadConfirmationText'
import { openExternalLink } from '../../lib/externalLinks'
import styles from './ThreadCommandDialog.module.css'

const folderOf = (path: string | undefined): string => path?.split(/[\\/]/).filter(Boolean).at(-1) ?? ''

/** Integrated surfaces with a line under their title saying what they are for. Output panels have no description. */
const DESCRIBED = new Set(['rename', 'rules', 'events', 'spending', 'delegations'])
/** The shape of a native session ID, shown as the placeholder; the same in every language. */
const SESSION_ID_SHAPE = 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'
/** The rows /status sends, in the order shown, with their catalog keys; the main process names them in English. */
const STATUS_ROWS: Record<string, string> = { Provider: 'provider', 'Native session ID (resume)': 'nativeSession', Status: 'status', Model: 'model', Effort: 'effort', Access: 'access', Network: 'network', Approvals: 'approvals', Mode: 'mode', Connection: 'connection', Directory: 'directory' }
const INTERNAL_ROWS: Record<string, string> = { 'Conversation ID': 'threadId', 'Project ID': 'projectId', 'Workspace ID': 'workspaceId', Generation: 'generation', Operation: 'operation', Hooks: 'hooks' }

/** Numbers the native list requests, so each dialog only shows the partial events of its own request. */
let resumeRequestSeq = 0

/** The dialog a desktop command opens: confirmations, command output, rename, resume, delegations and permission rules. Loaded on demand. */
export default function ThreadCommandDialog({ panel, snapshot, pending, error, onClose, onError, action, runCommand, onDelegations }: {
  panel: ThreadPanelState
  snapshot: ThreadSnapshot | null
  pending: boolean
  error: string
  onClose: () => void
  onError: (message: string) => void
  action: (run: () => Promise<unknown>) => Promise<void>
  runCommand: (text: string) => Promise<void>
  onDelegations?: () => void
}) {
  const { t } = useTranslation('thread')
  const threads = useThreadStore(state => state.threads)
  const [rename, setRename] = useState(namedThreadTitle(snapshot?.thread.title))
  const [resumeQuery, setResumeQuery] = useState('')
  const [nativeResumeId, setNativeResumeId] = useState('')
  // /resume opens before the native list is read: the sessions arrive in partial events of this dialog's request.
  const [nativeLive, setNativeLive] = useState<{ sessions: SessionSummary[]; done: boolean; failed: boolean }>({ sessions: [], done: false, failed: false })
  const streamNative = Boolean(panel.resume?.nativeLoading)
  const workspaceId = snapshot?.thread.workspaceId, workspaceRootPath = snapshot?.thread.rootPath, provider = snapshot?.thread.provider
  useEffect(() => {
    if (!streamNative || !provider || workspaceId === undefined || workspaceRootPath === undefined) return
    let active = true
    const requestId = `chat-resume:${Date.now().toString(36)}:${++resumeRequestSeq}`
    const unsubscribe = window.oxe.session.onPartial?.(event => {
      if (active && event.requestId === requestId) setNativeLive({ sessions: nativeResumeSessions(provider, event.sessions), done: false, failed: false })
    })
    window.oxe.session.list({ workspaceId, workspaceRootPath, provider, requestId })
      .then(list => { if (active) setNativeLive({ sessions: nativeResumeSessions(provider, list), done: true, failed: false }) })
      .catch(() => { if (active) setNativeLive(previous => ({ ...previous, done: true, failed: true })) })
      .finally(() => { active = false })
    return () => { active = false; unsubscribe?.() }
  }, [streamNative, workspaceId, workspaceRootPath, provider])
  const api = window.oxe?.thread
  const canRename = !pending && Boolean(rename.trim()) && rename.trim() !== snapshot?.thread.title
  // A panel whose rows are commands explains them in its text: show it as prose, not as copyable output.
  const explanation = Boolean(panel.rows?.some(row => row.id))
  const output = panel.text !== undefined && !explanation
  const resume = panel.resume
  const resumeTasks = resume?.tasks ?? [], nativeSessions = streamNative ? nativeLive.sessions : resume?.nativeSessions ?? []
  const nativeLoading = streamNative && Boolean(provider) && !nativeLive.done
  const nativeNotice = resume?.nativeNotice || (streamNative && nativeLive.failed ? t('resumeData.nativeFailed') : '')
  const resumeMatches = (parts: Array<string | number | null | undefined>) => !resumeQuery.trim() || parts.some(value => String(value ?? '').toLowerCase().includes(resumeQuery.trim().toLowerCase()))
  const savedThreads = threads.filter(thread => thread.id !== snapshot?.thread.id && thread.provider === snapshot?.thread.provider && thread.rootPath === snapshot?.thread.rootPath && resumeMatches([displayThreadTitle(thread.title), thread.nativeSessionId, thread.id, thread.status, threadNavigationStatus(thread).label, thread.model, thread.ownedWorktree?.branch, folderOf(thread.ownedWorktree?.path ?? thread.rootPath)]))
    // Most recent first, as the sidebar ages them.
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const filteredTasks = resumeTasks.filter(task => resumeMatches([task.objective, task.branch, task.state, task.id, task.nativeSession?.nativeSessionId]))
  const filteredNativeSessions = nativeSessions.filter(session => resumeMatches([session.firstMessagePreview, session.modelId, session.sessionId, formatDateTime(session.sessionStartedAtMs), formatDateTime(session.lastUpdatedMs)]))
  const openDelegatedSession = async (task: DelegationTask) => {
    if (!task.destinationThreadId || !api) throw Error(t('commandDialog.noSavedConversation'))
    const originWorkspaceId = task.originWorkspaceId ?? task.workspaceId
    if (task.recoveryActions?.includes('resume') && snapshot?.thread.workspaceId === originWorkspaceId) await window.oxe.delegation.control(originWorkspaceId, task.id, 'resume')
    useThreadStore.getState().adopt(await api.read(task.destinationThreadId))
    onClose()
  }

  const section = panel.codex?.section ?? codexSection(panel)
  const run = (command: string) => { if (!pending) void action(() => runCommand(command)) }
  if (section && provider === 'codex') {
    return <CodexCommandDialog panel={panel} section={section} pending={pending} error={error} run={run} onClose={onClose} />
  }

  // Archive and delete: one question, Cancel and one action.
  if (panel.kind === 'confirm' && panel.confirm) {
    const confirm = localizeConfirmation(panel.confirm)
    return <ConfirmDialog cancelLabel={t('common.cancel')} title={confirm.title} description={confirm.description} confirmLabel={confirm.confirmLabel} danger={confirm.danger} busy={pending} error={error}
      onCancel={onClose} onConfirm={() => void action(async () => { await runCommand(confirm.command); onClose() })} />
  }

  // U1 footer: extra · Cancel · primary. Output panels keep their one action as an extra, beside Close.
  const actions = panel.surface === 'rename'
    ? { cancel: { label: t('common.cancel') }, primary: { label: t('commandDialog.rename'), loading: pending, disabled: !canRename, onClick: () => (document.getElementById('thread-rename-form') as HTMLFormElement | null)?.requestSubmit() } }
    : !panel.surface && output && panel.externalUrl ? { cancel: { label: t('common.close') }, extra: <Button onClick={() => void openExternalLink(panel.externalUrl!, { source: 'app' })}>{t('commandDialog.openBrowser')}</Button> }
    : !panel.surface && output && panel.text ? { cancel: { label: t('common.close') }, extra: <Button onClick={() => void navigator.clipboard.writeText(panel.text!).catch(() => onError(t('commandDialog.copyFailed')))}>{t('commandDialog.copy')}</Button> }
    : undefined

  return <Dialog closeLabel={t('common.close')} size={panel.surface === 'sessions' || panel.surface === 'events' || panel.surface === 'spending' ? 'lg' : 'md'}
    title={panel.surface === 'sessions' ? t('commandDialog.resume') : panel.title === 'Conversation status' ? t('commandDialog.statusTitle') : panel.title || t('commandDialog.conversation')} description={panel.surface && DESCRIBED.has(panel.surface) ? t(`commandDialog.surface.${panel.surface as 'rename'}`) : undefined} onClose={onClose} actions={actions}><div className="thread-command-body">
    {error && <ErrorState compact title={error} />}
    {panel.surface === 'rename' ? <form id="thread-rename-form" className="thread-command-form" onSubmit={event => { event.preventDefault(); if (!canRename) return; void action(async () => { await runCommand(`/rename ${rename.trim()}`); onClose() }) }}>
      <label>{t('commandDialog.name')}<TextField aria-label={t('commandDialog.name')} value={rename} maxLength={120} autoFocus onFocus={event => event.currentTarget.select()} onChange={event => setRename(event.target.value)} /></label>
    </form>
    : panel.surface === 'rules' && snapshot ? <ThreadPermissionsPanel threadId={snapshot.thread.id} />
    : panel.surface === 'events' && snapshot ? <ThreadEventsPanel threadId={snapshot.thread.id} />
    : panel.surface === 'spending' && snapshot ? <ThreadUsagePanel threadId={snapshot.thread.id} />
    : panel.surface === 'sessions' ? resume?.loading ? <div className={cx('thread-resume-sections', styles.resumeSections)} data-ui="resume-loading">
      <LoadingState label={t('commandDialog.loadingSessions')} />
      <Skeleton decorative lines={3} />
    </div> : <div className={cx('thread-resume-sections', styles.resumeSections)}>
      {!nativeLoading && !resumeQuery.trim() && savedThreads.length === 0 && filteredTasks.length === 0 && filteredNativeSessions.length === 0 && (
        <div data-ui="resume-empty">
          <EmptyState compact title={t('commandDialog.noSessionsTitle')}>
            {t('commandDialog.noSessionsDescription', { provider: threadAgentName(snapshot?.thread.provider ?? 'claude') })}
          </EmptyState>
        </div>
      )}
      <label className={cx('thread-resume-search', styles.search)}>{t('commandDialog.find')}<TextField aria-label={t('commandDialog.find')} type="search" autoFocus placeholder={t('commandDialog.findPlaceholder')} value={resumeQuery} onChange={event => setResumeQuery(event.target.value)} /></label>
      <section className={styles.section}><h3 className={styles.sectionHeading}>{t('commandDialog.saved')} <span className={styles.sectionCount}>({savedThreads.length})</span></h3>
        {/* OXE-533: each saved conversation is drawn as its sidebar row (provider, title, age, state), left-aligned, with
            the folder and the model after the state; choosing it resumes it. */}
        <div className={cx(styles.panelList, styles.resumeList)} role="list" data-ui="resume-saved-list">{savedThreads.map(thread => <div key={thread.id} role="listitem">
          <ThreadSidebarRow thread={thread} listed={false} selected={false} unread={false} time={relativeAge(thread.updatedAt)}
            extraMeta={[thread.archived ? t('commandDialog.archived') : '', folderOf(thread.ownedWorktree?.path ?? thread.rootPath), thread.model ? compactModelLabel(thread.model) : '', thread.nativeSessionId ? '' : t('commandDialog.notStarted')]}
            onSelect={() => { if (!pending) void action(() => runCommand(`/resume ${thread.id}`)) }} onMenu={() => undefined} onOpenRequest={() => undefined} />
        </div>)}
          {savedThreads.length === 0 && <div role="listitem" className={styles.emptyRow}><EmptyState compact title={resumeQuery ? t('commandDialog.noSavedMatch') : t('commandDialog.noSaved')} /></div>}
        </div>
      </section>
      <section className={styles.section}><h3 className={styles.sectionHeading}>{t('commandDialog.delegated')} <span className={styles.sectionCount}>({filteredTasks.length})</span></h3>{resume?.notice && <p role="status">{resume.notice}</p>}
        {/* OXE-578: delegated and native sessions are drawn as the saved rows are (OXE-533), never as centred Buttons. */}
        <div className={cx(styles.panelList, styles.resumeList)} role="list" data-ui="resume-delegated-list">{filteredTasks.map(task => <ResumeTaskRow key={task.id} task={task} disabled={pending || !task.destinationThreadId} onSelect={() => void action(() => openDelegatedSession(task))} />)}
          {filteredTasks.length === 0 && <div role="listitem" className={styles.emptyRow}><EmptyState compact title={resumeQuery ? t('commandDialog.noDelegatedMatch') : t('commandDialog.noDelegated')} /></div>}
        </div>
        {onDelegations && <Button variant="link" size="sm" className={cx('thread-resume-all', styles.delegatedLink)} onClick={() => { onClose(); onDelegations() }}>{t('commandDialog.openDelegated')}</Button>}
      </section>
      <section className={styles.section}><h3 className={styles.sectionHeading}>{t('commandDialog.nativeTitle', { provider: threadAgentName(snapshot?.thread.provider ?? 'claude') })} <span className={styles.sectionCount}>({filteredNativeSessions.length})</span></h3>
        {nativeNotice && <p role="status">{nativeNotice}</p>}
        {nativeLoading && <Spinner size="sm" />}
        <div className={cx(styles.panelList, styles.resumeList)} role="list" data-ui="resume-native-list">{filteredNativeSessions.map(session => <ResumeSessionRow key={session.sessionId} session={session} disabled={pending} onSelect={() => void action(() => runCommand(`/resume ${session.sessionId}`))} />)}
          {filteredNativeSessions.length === 0 && !nativeNotice && !nativeLoading && <div role="listitem" className={styles.emptyRow}><EmptyState compact title={resumeQuery ? t('commandDialog.noNativeMatch') : t('commandDialog.noNative')} /></div>}
        </div>
      </section>
      <section className={styles.section}><h3 className={styles.sectionHeading}>{t('commandDialog.exactTitle')}</h3>
        <form className={cx('thread-resume-native', styles.nativeForm)} onSubmit={event => { event.preventDefault(); event.stopPropagation(); void action(() => runCommand(`/resume ${nativeResumeId.trim()}`)) }}><label className={cx('thread-resume-native-label', styles.nativeLabel)}>{t('commandDialog.nativeId')}<TextField aria-label={t('commandDialog.nativeId')} value={nativeResumeId} onChange={event => setNativeResumeId(event.target.value)} placeholder={SESSION_ID_SHAPE} /></label><Button type="submit" disabled={pending || !nativeResumeId.trim()}>{t('commandDialog.openSession')}</Button></form>
      </section>
      {/* OXE-533: one paragraph of help, below the lists, instead of four blocks above them. */}
      <p className={styles.resumeHelp} data-ui="resume-help"><span>{t('commandDialog.savedHint')}</span> <span>{t('commandDialog.resumeHelp')}</span> {t('commandDialog.exactHint')}</p>
    </div>
    : panel.surface === 'delegations' ? <div className="thread-panel-list">{panel.rows?.length ? panel.rows.map((row, index) => <PanelRow key={index} label={row.label} detail={row.detail} disabled={pending || !row.id} onClick={() => { if (row.id) { onClose(); void useThreadStore.getState().select(row.id) } }} />) : <EmptyState compact title={t('commandDialog.noDelegations')} />}</div>
    : <>{panel.text !== undefined && (explanation ? <p className="thread-command-explanation">{panel.text}</p> : <pre>{panel.text || t('commandDialog.noContent')}</pre>)}
      {panel.usage ? <ThreadUsageDetails usage={panel.usage} /> : panel.title === 'Conversation status' && panel.rows ? <div className="thread-status-summary">
        {provider === 'codex' && <CodexMenu pending={pending} run={run} />}
        <p className="terminal-session-identity-note">{t('commandDialog.statusNote')}</p>
        <DetailList rows={Object.entries(STATUS_ROWS).flatMap(([label, key]) => panel.rows!.filter(row => row.label === label).map(row => ({ ...row, label: t(`commandDialog.statusRow.${key as 'provider'}`) })))} />
        <details className="terminal-technical-details"><summary>{t('commandDialog.internal')}</summary><DetailList rows={Object.entries(INTERNAL_ROWS).flatMap(([label, key]) => panel.rows!.filter(row => row.label === label).map(row => ({ ...row, label: t(`commandDialog.statusRow.${key as 'provider'}`) })))} /></details>
      </div> : panel.rows && (panel.rows.length && panel.rows.every(row => !row.id) ? <DetailList rows={panel.rows} /> : <div className="thread-panel-list">{panel.rows.length ? panel.rows.map((row, index) => row.id ? <PanelRow key={index} label={row.label} detail={row.detail} disabled={pending} onClick={() => void action(async () => { onClose(); await runCommand(row.id!) })} /> : <div key={index}><strong>{row.label}</strong><span>{row.detail}</span></div>) : <EmptyState compact title={t('commandDialog.noItems')} />}</div>)}</>}</div>
  </Dialog>
}
