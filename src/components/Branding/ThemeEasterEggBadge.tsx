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
 * Tiny Sergipe cultural actor that briefly comes alive above the status-bar pill
 * during an Easter Egg celebration (Passarela crab scuttling sideways, Velho Chico
 * canoe gliding, Carrapicho pottery wheel spin, Mandacaru night-bloom, Cordel stamp).
 */
function SergipeCelebrationActor({ scheme }: { scheme: SignatureThemeId }): ReactElement {
  const actorRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    const el = actorRef.current
    if (!el || typeof el.animate !== 'function') return
    if (typeof document !== 'undefined' && document.documentElement.dataset.motion === 'reduce') return

    const framesByScheme: Record<SignatureThemeId, Keyframe[]> = {
      atalaia: [
        { transform: 'translate(14px, 2px) scale(0.8)', opacity: 0 },
        { transform: 'translate(2px, -1px) rotate(-6deg) scale(1)', opacity: 1, offset: 0.16 },
        { transform: 'translate(-22px, 1px) rotate(6deg) scale(1)', opacity: 1, offset: 0.45 },
        { transform: 'translate(-48px, -1px) rotate(-6deg) scale(1)', opacity: 1, offset: 0.78 },
        { transform: 'translate(-66px, 2px) scale(0.85)', opacity: 0 }
      ],
      xingo: [
        { transform: 'translate(18px, 1px) scale(0.85)', opacity: 0 },
        { transform: 'translate(0px, 0px) scale(1)', opacity: 1, offset: 0.18 },
        { transform: 'translate(-36px, -1px) scale(1)', opacity: 1, offset: 0.8 },
        { transform: 'translate(-56px, 1px) scale(0.9)', opacity: 0 }
      ],
      terracota: [
        { transform: 'translateY(4px) scale(0.75) rotate(0deg)', opacity: 0 },
        { transform: 'translateY(-3px) scale(1.06) rotate(180deg)', opacity: 1, offset: 0.35 },
        { transform: 'translateY(-3px) scale(1) rotate(360deg)', opacity: 1, offset: 0.78 },
        { transform: 'translateY(0px) scale(0.85) rotate(405deg)', opacity: 0 }
      ],
      mandacaru: [
        { transform: 'translateY(4px) scale(0.55) rotate(-20deg)', opacity: 0 },
        { transform: 'translateY(-5px) scale(1.12) rotate(0deg)', opacity: 1, offset: 0.28 },
        { transform: 'translateY(-6px) scale(1.04) rotate(8deg)', opacity: 1, offset: 0.75 },
        { transform: 'translateY(-10px) scale(0.85) rotate(16deg)', opacity: 0 }
      ],
      xilogravura: [
        { transform: 'translateY(-8px) scale(1.18)', opacity: 0 },
        { transform: 'translateY(0px) scale(0.94)', opacity: 1, offset: 0.16 },
        { transform: 'translateY(-2px) scale(1)', opacity: 1, offset: 0.76 },
        { transform: 'translateY(-2px) scale(0.96)', opacity: 0 }
      ]
    }

    const anim = el.animate(framesByScheme[scheme], {
      duration: CELEBRATION_MS - 120,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'forwards'
    })
    return () => {
      anim.cancel()
    }
  }, [scheme])

  return (
    <span
      ref={actorRef}
      className={styles.actor}
      data-ui="theme-easter-egg-actor"
      data-actor-scheme={scheme}
      aria-hidden="true"
    >
      <svg width="18" height="14" viewBox="0 0 18 14" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">
        {scheme === 'atalaia' && (
          <>
            <ellipse cx="9" cy="8.5" rx="4.2" ry="2.7" />
            <path d="M5.5 6.4 C3.2 4.2 3.8 2.2 5.6 3.2" />
            <path d="M12.5 6.4 C14.8 4.2 14.2 2.2 12.4 3.2" />
            <path d="M4.8 9.2 L2.5 11.4 M6 10.6 L4.5 12.6 M13.2 9.2 L15.5 11.4 M12 10.6 L13.5 12.6" strokeWidth="1.15" />
          </>
        )}
        {scheme === 'xingo' && (
          <>
            <path d="M2 8.5 Q9 12.2 16 8.5 L14.2 10.5 H3.8 Z" />
            <path d="M16 8.5 L17 5.5" />
            <path d="M9 5.5 L7.5 11.2" strokeWidth="1.1" />
          </>
        )}
        {scheme === 'terracota' && (
          <>
            <path d="M6.4 12 C4.2 10 4.4 6.8 6.8 5.4 V3 H11.2 V5.4 C13.6 6.8 13.8 10 11.6 12 Z" />
            <line x1="5.8" y1="3" x2="12.2" y2="3" />
          </>
        )}
        {scheme === 'mandacaru' && (
          <>
            <path d="M9 2 V12 M4 7 H14 M5.5 3.5 L12.5 10.5 M12.5 3.5 L5.5 10.5" />
            <circle cx="9" cy="7" r="1.6" fill="currentColor" stroke="none" />
          </>
        )}
        {scheme === 'xilogravura' && (
          <>
            <rect x="3" y="2" width="12" height="10" strokeLinecap="square" />
            <line x1="5.5" y1="5.2" x2="12.5" y2="5.2" />
            <line x1="5.5" y1="8.2" x2="10.8" y2="8.2" />
          </>
        )}
      </svg>
    </span>
  )
}

/**
 * Quiet status-bar pill rendered only for the 5 OXESpace signature themes.
 * Clicking cycles through curated Sergipe/Nordeste Easter Eggs & Cordel sextilhas,
 * showing a toast and briefly blooming the signature glyph, horizon landmarks, and
 * a lightweight Sergipe celebration actor.
 */
export function ThemeEasterEggBadge(): ReactElement | null {
  const scheme = useActiveScheme()
  const identity = getThemeIdentity(scheme)
  const [celebrating, setCelebrating] = useState(false)
  const [burstKey, setBurstKey] = useState(0)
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

  // Clear celebration and dismiss any previous theme's Easter Egg toast immediately when switching themes.
  useEffect(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (activeThemeEasterEggToastId !== null) {
      dismissToast(activeThemeEasterEggToastId)
      activeThemeEasterEggToastId = null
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
    setBurstKey(k => k + 1)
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
    <span className={styles.wrap}>
      {celebrating && <SergipeCelebrationActor key={burstKey} scheme={identity.id} />}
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
    </span>
  )
}
