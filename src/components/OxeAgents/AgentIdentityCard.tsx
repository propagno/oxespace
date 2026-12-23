import { Brain, Clock, Sparkles } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { MascotState } from '../../../shared/types/oxe-agents'
import type { ThreadProvider } from '../../../shared/types/thread'
import type { OxeAgentSkillDetail, OxePersonalAgentView } from '../../store/oxe-agents.store'
import { Button, cx } from '../../ui'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { SergipeMascot } from './mascots'
import type { OxeAgentConfigTab } from './OxeAgentConfigTabs'
import styles from './OxeAgentsStudio.module.css'

export interface AgentIdentityCardProps {
  agent: OxePersonalAgentView
  provider: ThreadProvider
  providerName: string
  state: MascotState
  skills: readonly OxeAgentSkillDetail[]
  viewMode: 'chat' | 'settings'
  configTab: OxeAgentConfigTab
  onToggleTab: (tab: OxeAgentConfigTab) => void
}

/**
 * Living Agent Routine Identity Card in the OxeAgents rail:
 * Interactive Sergipe mascot (smiles on hover), brief summary, motor badge,
 * and 1-click capability shortcuts (Skills, Memory, Routines).
 */
export function AgentIdentityCard({
  agent,
  provider,
  providerName,
  state,
  skills,
  viewMode,
  configTab,
  onToggleTab
}: AgentIdentityCardProps): ReactElement {
  const { t, i18n } = useTranslation('thread')
  const [hovered, setHovered] = useState(false)
  const enabledSkills = skills.filter(skill => skill.enabled).length
  const locale = i18n.language === 'pt-BR' ? 'pt-BR' : 'en'

  return (
    <div
      className={styles.featuredStage}
      data-testid="featured-mascot-stage"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div className={styles.featuredTop}>
        <div className={styles.featuredMascotHalo}>
          <SergipeMascot
            face={agent.face}
            size={40}
            state={hovered && state === 'idle' ? 'done' : state}
            label={agent.name}
            locale={locale}
          />
        </div>
        <div className={styles.featuredIdentity}>
          <p className={styles.featuredName}>{agent.name}</p>
          <span className={styles.featuredEngine}>
            <AgentProviderIcon provider={provider} size={12} />
            <span>{providerName}</span>
          </span>
        </div>
      </div>
      {agent.brief.trim() ? (
        <p className={styles.featuredBrief}>{agent.brief.trim()}</p>
      ) : null}
      <div className={styles.featuredCapabilities} role="group" aria-label={t('oxeAgents.identity.shortcutsLabel')}>
        <Button
          variant="ghost"
          size="sm"
          className={cx(styles.capChip, viewMode === 'settings' && configTab === 'skills' && styles.capChipActive)}
          onClick={() => onToggleTab('skills')}
        >
          <Sparkles size={12} aria-hidden="true" />
          <span>{t('oxeAgents.canvas.tabSkills')}</span>
          {enabledSkills > 0 && <span className={styles.capCount}>{enabledSkills}</span>}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className={cx(styles.capChip, viewMode === 'settings' && configTab === 'memory' && styles.capChipActive)}
          onClick={() => onToggleTab('memory')}
        >
          <Brain size={12} aria-hidden="true" />
          <span>{t('oxeAgents.canvas.tabMemory')}</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className={cx(styles.capChip, viewMode === 'settings' && configTab === 'routines' && styles.capChipActive)}
          onClick={() => onToggleTab('routines')}
        >
          <Clock size={12} aria-hidden="true" />
          <span>{t('oxeAgents.canvas.tabRoutines')}</span>
        </Button>
      </div>
    </div>
  )
}
