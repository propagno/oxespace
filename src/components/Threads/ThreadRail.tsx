import type { CSSProperties, ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Archive, CircleAlert, Plus, Sun } from 'lucide-react'
import type { ThreadProvider } from '../../../shared/types/thread'
import { workspaceColorAttrs } from '../../../shared/workspace-color'
import { IconButton } from '../../ui'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { SidebarCollapseButton } from '../Sidebar/SidebarCollapseButton'

const RAIL_BUTTON_STYLE: CSSProperties = { width: 36, height: 36, minWidth: 36, minHeight: 36 }

export interface ThreadRailConversation {
  id: string
  title: string
  needsYou?: boolean
  current?: boolean
  status?: 'running' | 'ready' | 'completed' | 'attention' | 'failed' | 'interrupted'
  provider?: ThreadProvider
  projectId?: string
  color?: string | number | null
}

export interface ThreadRailProps {
  conversations: ThreadRailConversation[]
  onSelect: (id: string) => void
  onArchived: () => void
  onNewConversation?: () => void
  newConversationDisabled?: boolean
}

export function ThreadRail({ conversations, onSelect, onArchived, onNewConversation, newConversationDisabled }: ThreadRailProps): ReactElement {
  const { t } = useTranslation('thread')
  const archivedLabel = t('sidebar.archived')
  const newConversationLabel = t('view.newConversation')
  return (
    <div className="nav-rail" data-collapsed data-mode="thread">
      <SidebarCollapseButton mode="thread" collapsed />
      {onNewConversation && (
        <IconButton
          size="lg"
          variant="ghost"
          className="nav-rail-btn"
          style={RAIL_BUTTON_STYLE}
          label={newConversationLabel}
          title={newConversationLabel}
          disabled={newConversationDisabled}
          onClick={onNewConversation}
          icon={<Plus size={16} aria-hidden="true" />}
        />
      )}
      <nav aria-label={t('sidebar.conversations')} data-rail-items="">
        {conversations.map(conv => {
          const label = conv.needsYou ? t('sidebar.railNeedsDecision', { name: conv.title }) : conv.title
          const hasColor = conv.color != null || Boolean(conv.projectId)
          const colorAttrs = typeof conv.color !== 'string' && hasColor
            ? workspaceColorAttrs({ id: conv.projectId ?? conv.id, color: conv.color ?? null })
            : undefined
          return (
            <IconButton
              key={conv.id}
              size="lg"
              variant="ghost"
              className="nav-rail-btn"
              style={RAIL_BUTTON_STYLE}
              {...colorAttrs}
              label={label}
              title={label}
              aria-current={conv.current ? 'page' : undefined}
              data-needs-you={conv.needsYou ? 'true' : undefined}
              data-status={conv.status}
              onClick={() => onSelect(conv.id)}
              icon={<>
                {conv.needsYou ? (
                  <Sun size={15} aria-hidden="true" />
                ) : conv.status === 'failed' ? (
                  <CircleAlert size={14} aria-hidden="true" />
                ) : conv.provider ? (
                  <AgentProviderIcon provider={conv.provider} size={14} />
                ) : (
                  <span aria-hidden="true">{[...conv.title.trim()][0]?.toUpperCase() ?? '·'}</span>
                )}
                {hasColor && (
                  <span
                    className="nav-rail-color-dot"
                    style={typeof conv.color === 'string' && conv.color ? { background: conv.color } : undefined}
                    aria-hidden="true"
                  />
                )}
              </>}
            />
          )
        })}
      </nav>
      <IconButton
        size="lg"
        variant="ghost"
        className="nav-rail-btn"
        style={RAIL_BUTTON_STYLE}
        label={archivedLabel}
        title={archivedLabel}
        onClick={onArchived}
        icon={<Archive size={16} aria-hidden="true" />}
      />
    </div>
  )
}
