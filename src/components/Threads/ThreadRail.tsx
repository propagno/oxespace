import type { CSSProperties, ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Archive, CalendarClock, CircleAlert, Plus, Sparkles, Sun, UserRound } from 'lucide-react'
import type { AgentFaceConfig } from '../../../shared/types/oxe-agents'
import type { ThreadNavigationStatus } from './threadNavigationStatus'
import type { ThreadProvider } from '../../../shared/types/thread'
import { workspaceColorAttrs } from '../../../shared/workspace-color'
import { IconButton, Tooltip } from '../../ui'
import { SergipeMascot } from '../OxeAgents/mascots'
import { SidebarCollapseButton } from '../Sidebar/SidebarCollapseButton'

const RAIL_BUTTON_STYLE: CSSProperties = { width: 36, height: 36, minWidth: 36, minHeight: 36 }

function initialsOf(title: string): string {
  const words = title.trim().split(/[\s\-_/·]+/).filter(Boolean)
  if (words.length >= 2) {
    return `${[...words[0]][0] ?? ''}${[...words[1]][0] ?? ''}`.toUpperCase()
  }
  const chars = [...title.trim().replace(/^[^a-zA-Z0-9\p{L}]+/u, '')]
  return chars.slice(0, 2).join('').toUpperCase() || '·'
}

export interface ThreadRailConversation {
  id: string
  title: string
  subtitle?: string
  needsYou?: boolean
  current?: boolean
  status?: ThreadNavigationStatus
  provider?: ThreadProvider
  projectId?: string
  color?: string | number | null
  isPersonalAgent?: boolean
  agentFace?: AgentFaceConfig | null
}

export interface ThreadRailProps {
  conversations: ThreadRailConversation[]
  onSelect: (id: string) => void
  onArchived: () => void
  onNewConversation?: () => void
  newConversationDisabled?: boolean
  onOpenAgents?: () => void
  onOpenSchedules?: () => void
  onOpenAccounts?: () => void
  reviewPendingCount?: number
}

export function ThreadRail({
  conversations,
  onSelect,
  onArchived,
  onNewConversation,
  newConversationDisabled,
  onOpenAgents,
  onOpenSchedules,
  onOpenAccounts,
  reviewPendingCount = 0
}: ThreadRailProps): ReactElement {
  const { t } = useTranslation('thread')
  const archivedLabel = t('sidebar.archived')
  const newConversationLabel = t('view.newConversation')
  const agentsLabel = t('oxeAgents.sidebar.agentsTab')
  const schedulesLabel = reviewPendingCount > 0 ? t('schedules.titleWithReview', { count: reviewPendingCount }) : t('schedules.title')
  const accountsLabel = t('sidebar.agentAccounts')

  const projectConvs = conversations.filter(conv => !conv.isPersonalAgent)
  const agentConvs = conversations.filter(conv => conv.isPersonalAgent)

  const renderConv = (conv: ThreadRailConversation) => {
    const label = conv.needsYou ? t('sidebar.railNeedsDecision', { name: conv.title }) : conv.status === 'unconfirmed' ? conv.title + ' · ' + t('activity.state.unknown') : conv.title
    const hasColor = conv.color != null || Boolean(conv.projectId)
    const colorAttrs = typeof conv.color !== 'string' && hasColor
      ? workspaceColorAttrs({ id: conv.projectId ?? conv.id, color: conv.color ?? null })
      : undefined
    const tooltipContent = (
      <span className="nav-rail-tip">
        <strong>{conv.title}</strong>
        {conv.subtitle && <small>{conv.subtitle}</small>}
      </span>
    )

    return (
      <Tooltip key={conv.id} side="right" content={tooltipContent}>
        <IconButton
          size="lg"
          variant="ghost"
          className="nav-rail-btn"
          style={RAIL_BUTTON_STYLE}
          {...colorAttrs}
          label={label}
          aria-current={conv.current ? 'page' : undefined}
          data-needs-you={conv.needsYou ? 'true' : undefined}
          data-status={conv.status}
          data-kind={conv.isPersonalAgent ? 'agent' : 'project'}
          onClick={() => onSelect(conv.id)}
          icon={<>
            {conv.needsYou ? (
              <Sun size={15} aria-hidden="true" />
            ) : conv.status === 'failed' || conv.status === 'unconfirmed' ? (
              <CircleAlert size={14} aria-hidden="true" />
            ) : conv.agentFace ? (
              <SergipeMascot face={conv.agentFace} size={22} state={conv.status === 'running' ? 'working' : 'idle'} decorative />
            ) : (
              <span className="nav-rail-monogram" aria-hidden="true">{initialsOf(conv.title)}</span>
            )}
            {conv.status === 'running' ? (
              <span className="nav-rail-status-dot is-running" aria-hidden="true" />
            ) : hasColor && !conv.agentFace ? (
              <span
                className="nav-rail-color-dot"
                style={typeof conv.color === 'string' && conv.color ? { background: conv.color } : undefined}
                aria-hidden="true"
              />
            ) : null}
          </>}
        />
      </Tooltip>
    )
  }

  return (
    <div className="nav-rail" data-collapsed data-mode="thread">
      <div className="nav-rail-group">
        <SidebarCollapseButton mode="thread" collapsed />
        {onNewConversation && (
          <Tooltip side="right" content={newConversationLabel}>
            <IconButton
              size="lg"
              variant="ghost"
              className="nav-rail-btn"
              style={RAIL_BUTTON_STYLE}
              label={newConversationLabel}
              disabled={newConversationDisabled}
              onClick={onNewConversation}
              icon={<Plus size={16} aria-hidden="true" />}
            />
          </Tooltip>
        )}
        {onOpenAgents && (
          <Tooltip side="right" content={agentsLabel}>
            <IconButton
              size="lg"
              variant="ghost"
              className="nav-rail-btn"
              style={RAIL_BUTTON_STYLE}
              label={agentsLabel}
              onClick={onOpenAgents}
              icon={<Sparkles size={15} aria-hidden="true" />}
            />
          </Tooltip>
        )}
        {onOpenSchedules && (
          <Tooltip side="right" content={schedulesLabel}>
            <IconButton
              size="lg"
              variant="ghost"
              className="nav-rail-btn"
              style={RAIL_BUTTON_STYLE}
              label={schedulesLabel}
              onClick={onOpenSchedules}
              icon={<>
                <CalendarClock size={15} aria-hidden="true" />
                {reviewPendingCount > 0 && <span className="nav-rail-status-dot is-attention" aria-hidden="true" />}
              </>}
            />
          </Tooltip>
        )}
      </div>

      <span className="nav-rail-sep" aria-hidden="true" />

      <nav aria-label={t('sidebar.conversations')} data-rail-items="">
        {projectConvs.map(renderConv)}
        {projectConvs.length > 0 && agentConvs.length > 0 && (
          <span className="nav-rail-sep" aria-hidden="true" />
        )}
        {agentConvs.map(renderConv)}
      </nav>

      <span className="nav-rail-sep" aria-hidden="true" />

      <div className="nav-rail-group">
        <Tooltip side="right" content={archivedLabel}>
          <IconButton
            size="lg"
            variant="ghost"
            className="nav-rail-btn"
            style={RAIL_BUTTON_STYLE}
            label={archivedLabel}
            onClick={onArchived}
            icon={<Archive size={15} aria-hidden="true" />}
          />
        </Tooltip>
        {onOpenAccounts && (
          <Tooltip side="right" content={accountsLabel}>
            <IconButton
              size="lg"
              variant="ghost"
              className="nav-rail-btn"
              style={RAIL_BUTTON_STYLE}
              label={accountsLabel}
              onClick={onOpenAccounts}
              icon={<UserRound size={15} aria-hidden="true" />}
            />
          </Tooltip>
        )}
      </div>
    </div>
  )
}
