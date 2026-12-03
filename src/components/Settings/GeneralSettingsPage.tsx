import type { ReactElement } from 'react'
import { Cpu, Layers, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { UiDensity } from '../../../shared/types/workspace'
import { useSettingsStore, VISITED_WORKSPACES_CAP_MAX, VISITED_WORKSPACES_CAP_MIN } from '../../store/settings.store'
import { Card, SettingRow, SettingsSection as SettingsGroup, TextField, toast } from '../../ui'
import { SettingsPageTitle } from '../../ui/Settings'
import { ExternalEditorSetting } from './ExternalEditorSetting'
import { SeenSitesSetting } from './SeenSitesSetting'
import styles from './GeneralSettingsPage.module.css'

interface CockpitPreset {
  id: 'solo' | 'multirepo' | 'lean'
  icon: typeof Sparkles
  titleKey: 'liveStudios.general.soloTitle' | 'liveStudios.general.multirepoTitle' | 'liveStudios.general.leanTitle'
  hintKey: 'liveStudios.general.soloHint' | 'liveStudios.general.multirepoHint' | 'liveStudios.general.leanHint'
  cap: number
  density: UiDensity
}

const COCKPIT_PRESETS: readonly CockpitPreset[] = [
  { id: 'solo', icon: Sparkles, titleKey: 'liveStudios.general.soloTitle', hintKey: 'liveStudios.general.soloHint', cap: 2, density: 'comfortable' },
  { id: 'multirepo', icon: Layers, titleKey: 'liveStudios.general.multirepoTitle', hintKey: 'liveStudios.general.multirepoHint', cap: 5, density: 'compact' },
  { id: 'lean', icon: Cpu, titleKey: 'liveStudios.general.leanTitle', hintKey: 'liveStudios.general.leanHint', cap: 1, density: 'compact' }
]

/** Settings › General: 1-click Cockpit Presets + navigation cache, external editor and seen sites. */
export function GeneralSettingsPage(): ReactElement {
  const cap = useSettingsStore(s => s.visitedWorkspacesCap)
  const setCap = useSettingsStore(s => s.setVisitedWorkspacesCap)
  const density = useSettingsStore(s => s.density)
  const setDensity = useSettingsStore(s => s.setDensity)
  const { t } = useTranslation('settings')

  const applyPreset = (preset: CockpitPreset): void => {
    setCap(preset.cap)
    setDensity(preset.density)
    toast({
      title: t('liveStudios.general.presetApplied', { title: t(preset.titleKey) }),
      description: t(preset.hintKey),
      intent: 'info',
      duration: 2400
    })
  }

  return (
    <section className="settings-general" data-ui="settings-page">
      <SettingsPageTitle>{t('general.title')}</SettingsPageTitle>
      <p>{t('general.description')}</p>

      <SettingsGroup title={t('liveStudios.general.presetsLabel')}>
        <SettingRow
          label={t('liveStudios.general.presetsLabel')}
          control={
            <div className={styles.presets} role="group" aria-label={t('liveStudios.general.presetsLabel')} data-testid="general-cockpit-presets">
              {COCKPIT_PRESETS.map(preset => {
                const Icon = preset.icon
                const active = cap === preset.cap && density === preset.density
                return (
                  <Card
                    key={preset.id}
                    interactive
                    padding="sm"
                    className={styles.presetCard}
                    data-active={active ? 'true' : undefined}
                    onClick={() => applyPreset(preset)}
                  >
                    <span className={styles.presetHead}>
                      <Icon size={14} aria-hidden="true" />
                      <strong>{t(preset.titleKey)}</strong>
                    </span>
                    <span className={styles.presetHint}>{t(preset.hintKey)}</span>
                  </Card>
                )
              })}
            </div>
          }
        />
      </SettingsGroup>

      <SettingsGroup title={t('general.navigation')}>
        <SettingRow
          htmlFor="workspace-cache-cap"
          label={t('general.cacheLabel')}
          description={t('general.cacheHint')}
          control={
            <TextField
              id="workspace-cache-cap"
              className="settings-general-cap"
              type="number"
              min={VISITED_WORKSPACES_CAP_MIN}
              max={VISITED_WORKSPACES_CAP_MAX}
              value={cap}
              onChange={e => {
                const value = e.currentTarget.valueAsNumber
                if (Number.isFinite(value)) setCap(value)
              }}
            />
          }
        />
        <ExternalEditorSetting />
      </SettingsGroup>
      <SeenSitesSetting />
    </section>
  )
}
