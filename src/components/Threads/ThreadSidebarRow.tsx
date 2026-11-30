import type { CSSProperties, KeyboardEvent, MouseEvent, ReactElement, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Circle, CircleX, Pin, Square, Sun } from 'lucide-react'
import { i18n } from '../../i18n'
import { SidebarRow, cx } from '../../ui'
import type { ConversationThread, ThreadPendingRequestSummary } from '../../../shared/types/thread'
import type { SessionChanges } from '../../../shared/types/thread-session'
import type { useSectionDrag } from './sections/useSectionDrag'
import { threadNavigationStatus, threadRowStateWord } from './threadNavigationStatus'
import { displayThreadTitle } from './threadTitle'
import { ThreadRowAttention } from './ThreadRowAttention'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import styles from './ThreadSidebar.module.css'

type DragRowProps = ReturnType<ReturnType<typeof useSectionDrag>['rowProps']>

/**
 * One conversation in the OxeChat sidebar (BRD-02, OXE-166): a src/ui SidebarRow of two lines. Line 1 is the title
 * ([data-ui=row-title]) and the age; line 2 ([data-ui=row-meta]) the worktree branch, +N −N only when the session has
 * changes, the state word, and any failure, unconfirmed, or read-only suffix. No provider product name. The mini card
 * of a waiting request comes right after the row (a card with buttons may not nest in the row's role=button), and the
 * hover actions after it (so NavigationChrome's [role='button'] + span stacking keeps actions above the row).
 * A parallel or delegated child (`child`, OXC-5 / OXE-346) is one line under its parent: the title and the age, on the
 * parent's guide inside a sibling role="group" outside [data-thread-row].
 */
export function ThreadSidebarRow({ thread, selected, unread, child = false, changes, request, time, snippet, dragProps, actions, actionCount = 0, extraMeta = [], listed = true, onSelect, onMenu, onOpenRequest, onAnswered }: {
  thread: ConversationThread
  /** A parallel or delegated child conversation, drawn under its parent's row (OXE-170, OXE-346). */
  child?: boolean
  selected: boolean
  unread: boolean
  changes?: SessionChanges
  request?: ThreadPendingRequestSummary
  time: string
  snippet?: ReactNode
  dragProps?: DragRowProps
  actions?: ReactNode
  /** OXE-533: how many hover actions sit over the right edge; the row leaves them that room, so they never cover the title. */
  actionCount?: number
  /** OXE-533: more facts at the end of line 2, such as the folder and the model in the /resume dialog. */
  extraMeta?: ReactNode[]
  /** False for a copy of the row outside the sidebar (/resume): it is not the sidebar's row of that conversation. */
  listed?: boolean
  onSelect: () => void
  onMenu: () => void
  onOpenRequest: () => void
  onAnswered?: () => void
}): ReactElement {
  const { t } = useTranslation('thread')
  const status = threadNavigationStatus(thread)
  const title = displayThreadTitle(thread.title)
  const branch = thread.ownedWorktree?.branch
  const parts: ReactNode[] = []
  if (branch) parts.push(<span key="branch" className={styles.branch}>{branch}</span>)
  if (changes && (changes.additions > 0 || changes.deletions > 0)) parts.push(<span key="changes" className={styles.changes}><span className={styles.added}>+{changes.additions}</span> <span className={styles.deleted}>−{changes.deletions}</span></span>)
  parts.push(<span key="state" className={cx('thread-session-state', styles.state)} data-status={status.kind}>{threadRowStateWord(thread)}</span>)
  if (thread.status === 'failed' && thread.lastFailureCode) {
    const code = i18n.exists(`thread:failure.title.${thread.lastFailureCode}`) ? thread.lastFailureCode : 'unknown'
    parts.push(<span key="failure" className={styles.state} data-status="failed">{t(`failure.title.${code}`)}</span>)
  }
  if (thread.providerObservation?.state === 'unknown') {
    parts.push(<span key="unconfirmed" data-meta-suffix="unconfirmed">{t('sidebar.meta.unconfirmed')}</span>)
  }
  if (thread.access === 'read-only') {
    parts.push(<span key="read-only" data-meta-suffix="read-only">{t('sidebar.meta.readOnly')}</span>)
  }
  extraMeta.forEach((fact, index) => { if (fact) parts.push(<span key={`extra-${index}`} data-meta-suffix="extra">{fact}</span>) })
  // OXE-578: in /resume (listed false) the stop mark is a solid square: an outline one read there as an empty checkbox.
  const line2 = parts.flatMap((part, index) => index ? [<span key={`separator-${index}`} aria-hidden="true"> · </span>, part] : [part])
  const icon = status.kind === 'ready' ? <Circle size={10} fill="currentColor" /> : status.kind === 'completed' ? <Check size={12} strokeWidth={2} /> : status.kind === 'attention' ? <Sun size={14} />
    : status.kind === 'failed' ? <CircleX size={14} /> : status.kind === 'interrupted' ? <Square size={11} fill={listed ? 'none' : 'currentColor'} data-ui="row-stopped" /> : null
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented) return
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) { event.preventDefault(); onMenu() }
  }
  const onContextMenu = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented) return
    event.preventDefault(); onMenu()
  }
  // OXE-533: the hover actions' width (icon buttons and their gaps), the room the row keeps free for them.
  const room = actionCount > 0 ? { '--row-actions-w': `calc(${actionCount} * var(--control-sm) + ${actionCount - 1} * var(--space-0-5))` } as CSSProperties : undefined
  return <div className={cx('thread-navigation-row', styles.row, child && styles.child, unread && cx('is-unread', styles.unread))} style={room} data-thread-row={listed ? thread.id : undefined} data-resume-row={listed ? undefined : thread.id} data-parent-thread={child ? thread.parentThreadId : undefined} {...dragProps} onContextMenu={onContextMenu} onKeyDown={onKeyDown}>
    <SidebarRow className={cx('thread-navigation-item', styles.item)} data-list-item data-status={status.kind} selected={selected} onSelect={onSelect}
      lead={<span className={cx('thread-session-indicator', styles.indicator)} data-status={status.kind} aria-hidden="true">{icon}</span>}
      title={<>{unread && <span className={cx('thread-unread-marker', styles.unreadMark)} aria-label={t('sidebar.unread')} />}{unread && ' '}{thread.provider && <AgentProviderIcon provider={thread.provider} size={14} />}<span data-ui="row-title" className={cx('thread-session-title', styles.title)}>{title}</span></>}
      meta={<small className={styles.time}>{thread.pinned && <Pin size={11} className={styles.pin} data-ui="row-pin" aria-label={t('sidebar.pinned')} />}{time}</small>}
      detail={child ? undefined : <span data-ui="row-meta" className={cx('thread-session-meta', styles.meta)}>{line2}</span>} />
    {request ? <ThreadRowAttention request={request} onOpen={onOpenRequest} onAnswered={onAnswered} /> : null}
    {snippet}
    {actions ? <span className={styles.actions}>{actions}</span> : null}
  </div>
}
