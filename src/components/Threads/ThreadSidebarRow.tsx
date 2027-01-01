import { threadTiming } from '../../lib/threadTiming'
import { useLiveNow } from './liveClock'
import { useBackgroundExpiry } from './useBackgroundExpiry'
import { liveBackgroundCount } from '../../../shared/threadBackground'
import { memo, useId, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Pin } from 'lucide-react'
import { i18n } from '../../i18n'
import { SidebarRow, cx } from '../../ui'
import { StatusSignal } from '../../ui/StatusSignal'
import type { ConversationThread, ThreadPendingRequestSummary } from '../../../shared/types/thread'
import type { SessionChanges } from '../../../shared/types/thread-session'
import type { useSectionDrag } from './sections/useSectionDrag'
import { threadActivityDescription, threadNavigationStatus, threadRowStateWord } from './threadNavigationStatus'
import { displayThreadTitle } from './threadTitle'
import { ROW_SIGNAL, threadRowVariant } from './threadRowVariant'
import { ThreadRowAttention } from './ThreadRowAttention'
import { ThreadPrBadge } from './ThreadPrBadge'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import styles from './ThreadSidebar.module.css'

type DragRowProps = ReturnType<ReturnType<typeof useSectionDrag>['rowProps']>

/**
 * One conversation in the OxeChat sidebar (BRD-02, OXE-166; calm list OXE-552, CR-S1 PO 29/11): a src/ui SidebarRow whose
 * variant (threadRowVariant.ts) fixes its height. The lead is the provider's icon, line 1 the title ([data-ui=row-title])
 * and, on the right, the age, or the one glyph of a state that asks for something (needs you, failed, working). Line 2
 * ([data-ui=row-meta]) shows only when it says something: the state word of a
 * signalled row. The whole state (stopped, unconfirmed, read-only, the age) is the row's tooltip and its accessible
 * description ([data-ui=row-state]). No provider product name. The mini card of a waiting request comes right after the
 * row (a card with buttons may not nest in the row's role=button), and the hover actions after it. A parallel or
 * delegated child (`child`, OXC-5 / OXE-346) is one line under its parent, inside a sibling role="group" outside
 * [data-thread-row]. Outside the list (/resume, `listed` false) the row is the resume variant, with every fact on line 2.
 */
export const ThreadSidebarRow = memo(function ThreadSidebarRow({ thread, selected, unread, child = false, agentGrouped = false, changes, request, time, snippet, dragProps, actions, actionCount = 0, extraMeta = [], listed = true, onSelect, onMenu, onShift, onOpenRequest, onAnswered }: {
  thread: ConversationThread
  /** A parallel or delegated child conversation, drawn under its parent's row (OXE-170, OXE-346). */
  child?: boolean
  /** True when this conversation is already grouped under its personal agent header in the Agents section. */
  agentGrouped?: boolean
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
  onShift?: (delta: -1 | 1) => void
  onOpenRequest: () => void
  onAnswered?: () => void
}): ReactElement {
  const { t } = useTranslation('thread')
  const descriptionId = useId()
  const status = threadNavigationStatus(thread)
  const title = displayThreadTitle(thread.title)
  // Keep a numbered subject visible even when the shared description is much longer.
  const numbered = title.match(/^(.+?)( #?\d+)( [·|/–—-] .+)$/u)
  const tail = numbered?.[2] ?? (title.length > 22 ? Array.from(title).slice(-8).join('') : '')
  const branch = thread.ownedWorktree?.branch
  const changed = !!changes && (changes.additions > 0 || changes.deletions > 0)
  useBackgroundExpiry(thread)
  const now = useLiveNow(false)
  const background = status.kind === 'running' && thread.status !== 'running' ? liveBackgroundCount(thread, now) : 0
  const parent = thread.status === 'idle' ? thread.lastTurnStatus : thread.status
  const compound = background && (parent === 'failed' || parent === 'interrupted')
    ? t(parent === 'failed' ? 'status.failed' : 'status.interrupted') + ' · ' + t('dockChanges.backgroundCount', { count: background })
    : ''
  const variant = compound && listed ? 'signal' : threadRowVariant(status.kind, { child, listed })
  const signal = ROW_SIGNAL[status.kind]
  const stateWord = threadRowStateWord(thread)
  const failure = thread.status === 'failed' && thread.lastFailureCode
    ? t(`failure.title.${i18n.exists(`thread:failure.title.${thread.lastFailureCode}`) ? thread.lastFailureCode : 'unknown'}`) : ''
  const unconfirmed = thread.providerObservation?.state === 'unknown' ? t('sidebar.meta.unconfirmed') : ''
  const readOnly = thread.access === 'read-only' ? t('sidebar.meta.readOnly') : ''
  // Every variant says the whole state in its tooltip and accessible description: stopped, unconfirmed and read-only
  // are never lost, only kept off the calm row's face (CR-S1).
  const changesText = changed ? `+${changes!.additions} −${changes!.deletions}` : ''
  const facts = [threadActivityDescription(thread, stateWord), failure, unconfirmed, readOnly, branch]
  const tooltip = [...facts, time].filter(Boolean).join(' · ')
  const description = changesText ? [...facts, changesText, time].filter(Boolean).join(' · ') : tooltip
  const parts: ReactNode[] = []
  if (variant === 'resume') {
    if (branch) parts.push(<span key="branch" className={styles.branchName}>{branch}</span>)
    if (changed) parts.push(<span key="changes" className={styles.changes}>+{changes!.additions} −{changes!.deletions}</span>)
  }
  if (variant === 'signal' || variant === 'resume') {
    parts.push(<span key="state" className={cx('thread-session-state', styles.state)} data-status={compound ? parent : status.kind}>{compound || stateWord}</span>)
    if (failure && !compound) parts.push(<span key="failure" className={styles.state} data-status="failed">{failure}</span>)
  }
  if (variant === 'resume') {
    if (unconfirmed) parts.push(<span key="unconfirmed" data-meta-suffix="unconfirmed">{unconfirmed}</span>)
    if (readOnly) parts.push(<span key="read-only" data-meta-suffix="read-only">{readOnly}</span>)
    extraMeta.forEach((fact, index) => { if (fact) parts.push(<span key={`extra-${index}`} data-meta-suffix="extra">{fact}</span>) })
  }
  const line2 = parts.flatMap((part, index) => index ? [<span key={`separator-${index}`} aria-hidden="true"> · </span>, part] : [part])
  // One glyph per state that asks for something, on the right where the age was; the age stays in the tooltip.
  const glyph = signal ? <span className={cx('thread-session-indicator', styles.glyph)} data-status={status.kind} aria-hidden="true"><StatusSignal state={signal} label={status.label} size={12} /></span> : null
  const showAge = !glyph || variant === 'resume'
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented) return
    if (onShift && event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey &&
      (event.key === 'ArrowUp' || event.key === 'ArrowDown') && (event.target as HTMLElement).matches('[data-list-item]')) {
      event.preventDefault()
      event.stopPropagation()
      onShift(event.key === 'ArrowUp' ? -1 : 1)
      return
    }
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) { event.preventDefault(); onMenu() }
  }
  const onContextMenu = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented) return
    event.preventDefault(); onMenu()
  }
  // OXE-533: the hover actions' width (icon buttons and their gaps), the room the row keeps free for them.
  const room = actionCount > 0 ? { '--row-actions-w': `calc(${actionCount} * var(--control-sm) + ${actionCount - 1} * var(--space-0-5))` } as CSSProperties : undefined
  return <div className={cx('thread-navigation-row', styles.row, child && styles.child, unread && cx('is-unread', styles.unread))} style={room} title={tooltip} data-variant={variant} data-thread-row={listed ? thread.id : undefined} data-resume-row={listed ? undefined : thread.id} data-parent-thread={child ? thread.parentThreadId : undefined} {...dragProps} onContextMenu={onContextMenu} onKeyDown={onKeyDown}>
    <SidebarRow className={cx('thread-navigation-item', styles.item)} data-list-item data-status={status.kind} data-variant={variant} aria-describedby={descriptionId} selected={selected} onSelect={() => { if (!selected) threadTiming?.beginOpen(thread.id); onSelect() }}
      aria-keyshortcuts={onShift ? 'Alt+Shift+ArrowUp Alt+Shift+ArrowDown' : undefined}
      lead={agentGrouped ? <span className={styles.agentThreadBullet} aria-hidden="true" /> : thread.provider ? <AgentProviderIcon provider={thread.provider} size={14} /> : <span aria-hidden="true" />}
      title={<>{unread && <span className={cx('thread-unread-marker', styles.unreadMark)} aria-label={t('sidebar.unread')} />}{unread && ' '}<span className={styles.rowTitleWrap}
        role={tail ? 'group' : undefined} aria-label={tail ? title : undefined}>
        {/* Flex can split a word before the suffix. Announce the original name only once. */}
        <span aria-hidden={tail ? true : undefined} data-ui="row-title" data-truncate-tip title={branch && listed ? [title, branch].join(' · ') : title} className={cx('thread-session-title', styles.title)}>{tail
        ? <>
            <span className={styles.titleStart}>{numbered?.[1] ?? title.slice(0, -tail.length)}</span>
            <span className={styles.titleEnd}>{tail}</span>
            {numbered && <span className={styles.titleDetail}>{numbered[3]}</span>}
          </>
        : title}</span></span></>}
      meta={<span className={styles.rowMetaRight}>{thread.linkedPrs?.length ? <ThreadPrBadge threadId={thread.id} prs={thread.linkedPrs} /> : null}<small className={styles.time}>{thread.pinned && <Pin size={11} className={styles.pin} data-ui="row-pin" aria-label={t('sidebar.pinned')} />}{glyph}{showAge && time}</small></span>}
      detail={parts.length ? <span data-ui="row-meta" className={cx('thread-session-meta', styles.meta)}>{line2}</span> : undefined} />
    {request ? <ThreadRowAttention request={request} onOpen={onOpenRequest} onAnswered={onAnswered} /> : null}
    {snippet}
    {actions ? <span className={styles.actions}>{actions}</span> : null}
    {/* Last, so the mini card stays the row's next sibling; aria-describedby reads it wherever it is. */}
    <span id={descriptionId} className="sr-only" data-ui="row-state">{description}</span>
  </div>
})
