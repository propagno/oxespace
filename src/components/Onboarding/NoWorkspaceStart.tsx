import { Plus } from 'lucide-react'
import { OxeChatIcon } from '../../design/icons/OxeChatIcon'
import { OxeQueryIcon } from '../../design/icons/OxeQueryIcon'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppView } from '../../keyboard/keybindings'
import { Button } from '../../ui'
import { OxeLogo } from '../Brand/OxeLogo'
import { SergipeModeStage } from '../Branding/SergipeModeStage'

export interface NoWorkspaceStartProps {
  onNewWorkspace: () => void
  onSelectMode: (view: AppView) => void
  onAddProject: () => void
}

/**
 * OxeCode with no workspace yet: start one or go to another mode. The first run has one start, the FirstRun screen
 * (BRD-12, OXE-77), so this empty state never shows the first-run checklist as a second one.
 */
export function NoWorkspaceStart({ onNewWorkspace, onSelectMode }: NoWorkspaceStartProps): ReactElement {
  const { t } = useTranslation()
  return (
    <div className="empty-state">
      <SergipeModeStage mascot="chapeu" modeLabel="Code" />
      <OxeLogo size={56} variant="hero" />
      <p className="sergipe-editorial-heading">{t('app.start.prompt')}</p>
      <Button variant="primary" size="lg" icon={<Plus size={14} aria-hidden="true" />} onClick={onNewWorkspace}>{t('app.start.newWorkspace')}</Button>
      <div className="empty-state-alt" role="group" aria-label={t('app.start.otherWays')}>
        <span>{t('app.start.elsewhere')}</span>
        {(['thread', 'data'] as const).map(view => {
          const Icon = view === 'thread' ? OxeChatIcon : OxeQueryIcon
          return <Button key={view} variant="ghost" size="sm" icon={<Icon size={15} aria-hidden="true" />}
            onClick={() => onSelectMode(view)}>{t(`app.start.open.${view}`)}</Button>
        })}
      </div>
    </div>
  )
}
