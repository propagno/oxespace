import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useColorScheme } from '../../design/useColorMode'
import {
  formatThemeEasterEgg,
  getThemeIdentity,
  isSignatureTheme,
  type SignatureThemeId
} from '../../design/themeIdentity'
import { i18n } from '../../i18n'
import { useSettingsStore } from '../../store/settings.store'
import { Button, cx, dismissToast, toast } from '../../ui'
import { ThemeSignatureGlyph } from './ThemeSignatureGlyph'
import styles from './ThemeEasterEggBadge.module.css'

const CELEBRATION_MS = 1_800
let activeThemeEasterEggToastId: number | null = null

/**
 * Resolves the active scheme from the DOM (`data-scheme`) first when non-default,
 * falling back to `settings.store` so standalone tests without ThemeProvider stay in sync.
 */
function useActiveScheme(): string {
  const domScheme = useColorScheme()
  const storeScheme = useSettingsStore(state => state.colorScheme)
  return domScheme !== 'default' ? domScheme : storeScheme
}

/**
 * Quiet status-bar pill rendered only for the 5 OXESpace signature themes.
 * Clicking cycles through curated Sergipe/Nordeste Easter Eggs & Cordel sextilhas,
 * showing a toast and briefly blooming the signature glyph and status bar hairline.
 */
export function ThemeEasterEggBadge(): ReactElement | null {
  const scheme = useActiveScheme()
  const identity = getThemeIdentity(scheme)
  const [celebrating, setCelebrating] = useState(false)
  const indexByTheme = useRef<Partial<Record<SignatureThemeId, number>>>({})
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      if (typeof document !== 'undefined') {
        delete document.documentElement.dataset.themeEasterEgg
      }
    }
  }, [])

  // Clear celebration immediately if the person switches to another theme.
  useEffect(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setCelebrating(false)
    if (typeof document !== 'undefined') {
      delete document.documentElement.dataset.themeEasterEgg
    }
  }, [scheme])

  if (!identity || !isSignatureTheme(scheme)) return null

  const handleClick = (): void => {
    const currentIndex = indexByTheme.current[identity.id] ?? 0
    const egg = identity.easterEggs[currentIndex % identity.easterEggs.length]
    indexByTheme.current[identity.id] = (currentIndex + 1) % identity.easterEggs.length

    const verse = formatThemeEasterEgg(egg, i18n.language)
    if (activeThemeEasterEggToastId !== null) {
      dismissToast(activeThemeEasterEggToastId)
    }
    activeThemeEasterEggToastId = toast({
      title: identity.title,
      description: verse,
      intent: 'info'
    })

    setCelebrating(true)
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.themeEasterEgg = 'active'
    }
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      setCelebrating(false)
      if (typeof document !== 'undefined') {
        delete document.documentElement.dataset.themeEasterEgg
      }
    }, CELEBRATION_MS)
  }

  return (
    <Button
      variant="ghost"
      size="sm"
      data-ui="theme-easter-egg"
      data-theme-scheme={identity.id}
      data-celebrating={celebrating ? 'true' : undefined}
      className={cx(styles.pill, celebrating && styles.celebrating)}
      onClick={handleClick}
      title={`${identity.title} · ${identity.subtitle}`}
      aria-label={`${identity.title}: ${identity.subtitle}`}
    >
      <ThemeSignatureGlyph
        scheme={identity.id}
        size={12}
        blooming={celebrating}
        className={styles.glyph}
      />
      <span className={styles.label}>{identity.badgeLabel}</span>
    </Button>
  )
}
