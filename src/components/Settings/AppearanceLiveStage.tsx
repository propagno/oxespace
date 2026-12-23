import type { ReactElement } from 'react'
import { Sparkles, SunMoon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useColorMode } from '../../design/useColorMode'
import { getThemeIdentity } from '../../design/themeIdentity'
import { runThemeTransition } from '../../design/themeTransition'
import { useSettingsStore } from '../../store/settings.store'
import { Badge, Button } from '../../ui'
import { ThemeSignatureGlyph } from '../Branding/ThemeSignatureGlyph'
import styles from './AppearanceLiveStage.module.css'

/**
 * Interactive miniature OXESpace workbench preview at the top of Settings › Appearance.
 * Reacts live to mode, Sergipe color scheme, surface contrast, scale, and density,
 * with a one-click "Aracaju Sun Cycle" preset (Orla Light by day, Mandacaru Dark by night).
 */
export function AppearanceLiveStage(): ReactElement {
  const { t } = useTranslation('settings')
  const activeMode = useColorMode()
  const colorScheme = useSettingsStore(s => s.colorScheme)
  const setColorScheme = useSettingsStore(s => s.setColorScheme)
  const setAppearance = useSettingsStore(s => s.setAppearance)
  const surfaceStyle = useSettingsStore(s => s.surfaceStyle)
  const density = useSettingsStore(s => s.density)
  const uiScale = useSettingsStore(s => s.uiScale)
  const identity = getThemeIdentity(colorScheme)

  const hour = new Date().getHours()
  const isDaytime = hour >= 6 && hour < 18

  const applySergipeSunCycle = (event: React.MouseEvent<HTMLButtonElement>): void => {
    runThemeTransition(() => {
      if (isDaytime) {
        setAppearance('light')
        setColorScheme('atalaia')
      } else {
        setAppearance('dark')
        setColorScheme('mandacaru')
      }
    }, event)
  }

  const toggleModeWave = (event: React.MouseEvent<HTMLButtonElement>): void => {
    runThemeTransition(() => {
      setAppearance(activeMode === 'dark' ? 'light' : 'dark')
    }, event)
  }

  return (
    <div
      className={styles.stage}
      data-testid="appearance-live-stage"
      data-mode={activeMode}
      data-scheme={colorScheme}
      data-surface={surfaceStyle}
      data-density={density}
    >
      <div className={styles.topBar}>
        <div className={styles.topMeta}>
          {identity ? (
            <ThemeSignatureGlyph scheme={identity.id} size={14} blooming className={styles.glyph} />
          ) : null}
          <strong>{identity ? identity.title : colorScheme}</strong>
          <Badge intent="neutral">{Math.round(uiScale * 100)}%</Badge>
          <Badge intent="neutral">{density === 'compact' ? t('liveStudios.appearance.compact') : t('liveStudios.appearance.comfortable')}</Badge>
        </div>
        <div className={styles.topActions}>
          <Button size="sm" variant="secondary" onClick={toggleModeWave} data-testid="btn-appearance-wave">
            <SunMoon size={13} aria-hidden="true" />
            <span>{t('liveStudios.appearance.testWave')}</span>
          </Button>
          <Button size="sm" variant="secondary" onClick={applySergipeSunCycle} data-testid="btn-sergipe-sun-cycle">
            <Sparkles size={13} aria-hidden="true" />
            <span>{isDaytime ? t('liveStudios.appearance.sunCycleDay') : t('liveStudios.appearance.sunCycleNight')}</span>
          </Button>
        </div>
      </div>

      <div className={styles.miniWindow} aria-hidden="true">
        <aside className={styles.miniSidebar}>
          <span className={styles.miniPillActive} />
          <span className={styles.miniPill} />
          <span className={styles.miniPillShort} />
        </aside>
        <div className={styles.miniMain}>
          <div className={styles.miniChat}>
            <span className={styles.miniUserBubble}>{t('liveStudios.appearance.samplePrompt')}</span>
            <div className={styles.miniDiff}>
              <span className={styles.diffAdd}>+ export function SergipeStage()</span>
              <span className={styles.diffOk}>{t('liveStudios.appearance.sampleOk')}</span>
            </div>
          </div>
          <div className={styles.miniTerm}>
            <span className={styles.termPrompt}>PS&gt;</span>
            <span>{t('liveStudios.appearance.sampleCmd')}</span>
            <span className={styles.termCursor} />
          </div>
        </div>
      </div>
    </div>
  )
}
