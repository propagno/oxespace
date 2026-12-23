import { useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { SergipeMascotShape } from '../../../shared/types/oxe-agents'
import { formatThemeEasterEgg, getThemeIdentity, isSignatureTheme, SIGNATURE_THEME_IDENTITIES } from '../../design/themeIdentity'
import { useColorScheme } from '../../design/useColorMode'
import { useSettingsStore } from '../../store/settings.store'
import { Button, toast } from '../../ui'
import { SergipeMascot } from '../OxeAgents/mascots'
import { SergipeHorizonBackdrop } from './SergipeHorizonBackdrop'
import styles from './SergipeModeStage.module.css'

export interface SergipeModeStageProps {
  /** Curated Sergipe mascot representing this mode (falls back to active theme mascot). */
  mascot?: SergipeMascotShape
  /** Short mode craft label shown alongside coordinates (e.g. "OxeCode"). */
  modeLabel: string
  /** Render only the architectural horizon backdrop (when the screen already displays its own mascot/hero). */
  hideBadge?: boolean
}

/**
 * Shared Sergipe Atelier stage decoration & quiet interactive mascot badge for empty/opening
 * states across OxeCode, OxeQuery, OxePod, OxeChat welcome, and OxeAgents.
 */
export function SergipeModeStage({ mascot, modeLabel, hideBadge = false }: SergipeModeStageProps): ReactElement | null {
  const { i18n } = useTranslation()
  const domScheme = useColorScheme()
  const storeScheme = useSettingsStore(state => state.colorScheme)
  const activeScheme = isSignatureTheme(domScheme) ? domScheme : storeScheme
  const identity = getThemeIdentity(activeScheme) ?? SIGNATURE_THEME_IDENTITIES.mandacaru
  const [smiling, setSmiling] = useState(false)
  const verseIdx = useRef(0)
  const originPlace = i18n.language.startsWith('en') ? identity.originEn : identity.origin
  const shape = mascot ?? identity.mascotShape

  const handleCelebrate = (): void => {
    const egg = identity.easterEggs[verseIdx.current % identity.easterEggs.length]
    verseIdx.current += 1
    setSmiling(true)
    window.setTimeout(() => setSmiling(false), 1400)
    toast({
      title: `${identity.title} · ${originPlace}`,
      description: formatThemeEasterEgg(egg, i18n.language),
      intent: 'info'
    })
  }

  return (
    <>
      {isSignatureTheme(activeScheme) && <SergipeHorizonBackdrop scheme={activeScheme} />}
      {!hideBadge && (
        <div className={styles.stageBadgeWrap} data-ui="sergipe-mode-stage" data-mode-stage={modeLabel}>
          <Button
            variant="ghost"
            size="sm"
            className={styles.stageBadge}
            onClick={handleCelebrate}
            onMouseEnter={() => setSmiling(true)}
            onMouseLeave={() => setSmiling(false)}
            title={`${identity.title} · ${originPlace}`}
          >
            <SergipeMascot face={{ shape }} size={20} state={smiling ? 'done' : 'idle'} decorative />
            <span className={styles.modeTag}>{modeLabel}</span>
            <span className={styles.sep} aria-hidden="true">·</span>
            <span className={styles.coords}>{identity.coordinates}</span>
            <span className={styles.sep} aria-hidden="true">·</span>
            <span className={styles.materiality}>{originPlace}</span>
          </Button>
        </div>
      )}
    </>
  )
}
