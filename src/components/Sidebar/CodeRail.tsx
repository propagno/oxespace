import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Moon, Plus, Settings, Sun } from 'lucide-react'
import { IconButton } from '../../ui'
import { SidebarCollapseButton } from './SidebarCollapseButton'
import { workspaceColorAttrs } from '../../../shared/workspace-color'
import { useUIStore } from '../../store/ui.store'
import { useSettingsStore } from '../../store/settings.store'
import { useColorMode } from '../../design/useColorMode'
import { runThemeTransition } from '../../design/themeTransition'

export interface CodeRailWorkspace {
  id: string
  name: string
  rootPath?: string
  color?: string | number | null
}

export interface CodeRailProps {
  workspaces: CodeRailWorkspace[]
  activeWorkspaceId: string | null
  needsYou: ReadonlySet<string>
  onSelect: (id: string) => void
  onNewWorkspace: () => void
}

/** The collapsed OxeCode sidebar: src/ui IconButtons at lg, like its collapse button (BRD-03, OXE-63). */
export function CodeRail({
  workspaces,
  activeWorkspaceId,
  needsYou,
  onSelect,
  onNewWorkspace
}: CodeRailProps): ReactElement {
  const { t } = useTranslation('code')
  const { t: tCommon } = useTranslation()
  const openSettings = useUIStore(state => state.toggleSettings)
  const mode = useColorMode()
  const setAppearance = useSettingsStore(state => state.setAppearance)
  const nextMode = mode === 'dark' ? 'light' : 'dark'
  const themeLabel = nextMode === 'light' ? tCommon('nav.switchToLight') : tCommon('nav.switchToDark')
  const newWorkspaceLabel = t('sidebar.newWorkspace')
  return (
    <div className="nav-rail" data-collapsed data-mode="code">
      <SidebarCollapseButton mode="code" collapsed />
      <nav className="sidebar-rail-list" aria-label={t('sidebar.collapsed')}>
        {workspaces.map((ws) => {
          const attention = needsYou.has(ws.id)
          const label = attention ? t('sidebar.railNeedsDecision', { name: ws.name }) : ws.name
          const active = ws.id === activeWorkspaceId
          return (
            <IconButton
              key={ws.id}
              size="lg"
              variant="ghost"
              className={`sidebar-rail-workspace-btn${active ? ' active' : ''}`}
              {...(typeof ws.color !== 'string' ? workspaceColorAttrs({ id: ws.id, color: ws.color ?? null }) : undefined)}
              style={typeof ws.color === 'string' && ws.color ? { borderColor: ws.color } : undefined}
              label={label}
              title={label}
              aria-current={active ? 'true' : undefined}
              onClick={() => onSelect(ws.id)}
              icon={<>
                <span aria-hidden="true">{ws.name.slice(0, 2).toUpperCase()}</span>
                {attention ? <Sun size={11} className="sidebar-rail-attention" aria-hidden="true" /> : null}
              </>}
            />
          )
        })}
      </nav>
      <footer className="sidebar-rail-footer">
        <IconButton
          size="lg"
          variant="ghost"
          label={themeLabel}
          title={themeLabel}
          data-testid="code-rail-theme"
          onClick={event => runThemeTransition(() => setAppearance(nextMode), event)}
          icon={mode === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
        />
        <IconButton
          size="lg"
          variant="ghost"
          label={tCommon('nav.openSettings')}
          title={tCommon('nav.settings')}
          data-testid="code-rail-settings"
          onClick={openSettings}
          icon={<Settings size={16} aria-hidden="true" />}
        />
      </footer>
      <IconButton
        size="lg"
        label={newWorkspaceLabel}
        title={newWorkspaceLabel}
        data-testid="btn-new-workspace"
        onClick={onNewWorkspace}
        icon={<Plus size={16} aria-hidden="true" />}
      />
    </div>
  )
}
