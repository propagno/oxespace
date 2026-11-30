import type { ReactElement, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentProvider } from '../../../shared/types/agent'
import type { DelegationTask } from '../../../shared/types/delegation'
import type { SessionSummary } from '../../../shared/types/session'
import { threadAgentName } from '../../../shared/threadProviders'
import { Button, SidebarRow, cx } from '../../ui'
import { formatDateTime } from '../../utils/formatTime'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { relativeAge } from './threadAge'
import sidebar from './ThreadSidebar.module.css'
import styles from './ThreadResumeRows.module.css'

/*
 * OXE-578: the /resume rows that are not saved conversations (native and delegated sessions) are drawn as the saved
 * ones are (OXE-533, OXE-552's resume variant): a src/ui SidebarRow, left-aligned, the provider icon as its lead, the
 * title on line 1 with the age on the right, and one meta line below. Before, they were ghost Buttons: the Button's fixed height, centring and nowrap
 * clipped their second and third lines under the next row. Loaded with the command dialog, never in the entry.
 */

const sessionDate = (timestamp: number): string => formatDateTime(timestamp, { dateStyle: 'medium', timeStyle: 'short' })

/** A native session ID, truncated in the middle: the head ellipsizes, the last 8 characters always show. */
export function SessionId({ id, label }: { id: string; label?: string }): ReactElement {
  return <code className={styles.id} data-ui="session-id" title={label ?? id}><span className={styles.idHead}>{id.slice(0, -8)}</span><span className={styles.idTail}>{id.slice(-8)}</span></code>
}

/** Facts joined by the sidebar's quiet separator. */
function facts(parts: ReactNode[]): ReactNode[] {
  return parts.filter(Boolean).flatMap((part, index) => index ? [<span key={`separator-${index}`} aria-hidden="true"> · </span>, <span key={index}>{part}</span>] : [<span key={index}>{part}</span>])
}

function ResumeRow({ kind, id, provider, title, age, ageTitle, meta, sessionId, disabled, onSelect }: {
  kind: 'native' | 'delegated'
  id: string
  provider?: AgentProvider
  title: ReactNode
  age: string
  ageTitle?: string
  meta: ReactNode[]
  sessionId?: ReactNode
  disabled?: boolean
  onSelect: () => void
}): ReactElement {
  return <div role="listitem" className={cx(sidebar.row, styles.resumeRow)} data-resume-kind={kind} data-resume-id={id}>
    <SidebarRow className={sidebar.item} data-list-item data-variant="resume" aria-disabled={disabled || undefined} onSelect={() => { if (!disabled) onSelect() }}
      lead={provider ? <AgentProviderIcon provider={provider} size={14} /> : <span aria-hidden="true" />}
      title={<span data-ui="row-title" className={sidebar.title}>{title}</span>}
      meta={<small className={sidebar.time} title={ageTitle}>{age}</small>}
      detail={<span data-ui="row-meta" className={cx(sidebar.meta, styles.detail)}><span className={styles.facts}>{facts(meta)}</span>{sessionId}</span>} />
  </div>
}

/** A Claude, Codex or Antigravity session found in the directory, not yet a saved conversation. */
export function ResumeSessionRow({ session, disabled, onSelect }: { session: SessionSummary; disabled: boolean; onSelect: () => void }): ReactElement {
  const { t } = useTranslation('thread')
  const provider: AgentProvider = session.provider === 'codex' || session.provider === 'antigravity' ? session.provider : 'claude'
  return <ResumeRow kind="native" id={session.sessionId} provider={provider} disabled={disabled} onSelect={onSelect}
    title={session.firstMessagePreview || t('commandDialog.providerSession', { provider: threadAgentName(provider) })}
    age={relativeAge(session.lastUpdatedMs)} ageTitle={t('commandDialog.updated', { date: sessionDate(session.lastUpdatedMs) })}
    meta={[session.modelId || t('commandDialog.modelUnknown'), session.requestCount > 0 ? t('commandDialog.requests', { count: session.requestCount }) : '', t('commandDialog.started', { date: sessionDate(session.sessionStartedAtMs) })]}
    sessionId={<SessionId id={session.sessionId} label={t('commandDialog.session', { id: session.sessionId })} />} />
}

/** A delegated session: its objective, its branch and state, and its native session when it has one. */
export function ResumeTaskRow({ task, disabled, onSelect }: { task: DelegationTask; disabled: boolean; onSelect: () => void }): ReactElement {
  const { t } = useTranslation('thread')
  const provider = task.nativeSession?.provider
  return <ResumeRow kind="delegated" id={task.id} provider={provider} disabled={disabled} onSelect={onSelect}
    title={task.objective} age={relativeAge(task.updatedAt)} ageTitle={t('commandDialog.updated', { date: sessionDate(task.updatedAt) })}
    meta={[task.branch, task.state, provider ? '' : task.agentProfileId, task.nativeSession?.nativeSessionId ? '' : t('commandDialog.noNativeId')]}
    sessionId={task.nativeSession?.nativeSessionId ? <SessionId id={task.nativeSession.nativeSessionId} label={t('commandDialog.session', { id: task.nativeSession.nativeSessionId })} /> : undefined} />
}

/**
 * A row of a command panel (/delegations, panels whose rows are commands): a ghost Button drawn as a list row, the
 * label on one line with an ellipsis and the detail wrapped in full below. data-ui="panel-row" and the module's (0,2,0)
 * rule reset the Button's control box (fixed height, centring, nowrap) without !important.
 */
export function PanelRow({ label, detail, disabled, onClick }: { label: ReactNode; detail?: ReactNode; disabled?: boolean; onClick: () => void }): ReactElement {
  return <Button variant="ghost" data-ui="panel-row" className={styles.panelRow} disabled={disabled} onClick={onClick}>
    <span data-ui="panel-row-title" className={styles.panelTitle}>{label}</span>
    {detail ? <span data-ui="panel-row-detail" className={styles.panelDetail}>{detail}</span> : null}
  </Button>
}
