import { useState, type ReactElement } from 'react'
import { Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useColorScheme } from '../../design/useColorMode'
import { formatThemeEasterEgg, getThemeIdentity, SIGNATURE_THEME_IDENTITIES } from '../../design/themeIdentity'
import { APP_VERSION } from '../../lib/appVersion'
import { Badge, Button } from '../../ui'
import { ThemeSignatureGlyph } from '../Branding/ThemeSignatureGlyph'
import styles from './AboutColophonCard.module.css'

/**
 * Interactive Sergipe Colophon card for Settings › About.
 * Clicking the emblem cycles authentic cultural verses matching the active theme.
 */
export function AboutColophonCard(): ReactElement {
  const { i18n } = useTranslation('settings')
  const isPt = i18n.language.toLowerCase().startsWith('pt')
  const scheme = useColorScheme()
  const identity = getThemeIdentity(scheme) ?? SIGNATURE_THEME_IDENTITIES.mandacaru
  const [eggIdx, setEggIdx] = useState<number | null>(null)

  const cycleVerse = (): void => {
    setEggIdx(prev => (prev === null ? 0 : (prev + 1) % identity.easterEggs.length))
  }

  const verse = eggIdx !== null
    ? formatThemeEasterEgg(identity.easterEggs[eggIdx % identity.easterEggs.length], i18n.language)
    : null

  return (
    <div className={styles.card} data-testid="about-colophon-card">
      <div className={styles.row}>
        <Button
          variant="ghost"
          size="md"
          className={styles.markBtn}
          onClick={cycleVerse}
          aria-label={isPt ? 'Revelar verso de Sergipe' : 'Reveal Sergipe verse'}
        >
          <ThemeSignatureGlyph scheme={identity.id} size={22} blooming={eggIdx !== null} />
        </Button>
        <div className={styles.copy}>
          <div className={styles.head}>
            <strong>OXESpace v{APP_VERSION}</strong>
            <Badge intent="info">
              <Sparkles size={11} aria-hidden="true" />
              {isPt ? 'Feito em Sergipe' : 'Crafted in Sergipe'}
            </Badge>
          </div>
          <p className={styles.origin}>
            {identity.title} · {identity.origin} · {identity.coordinates}
          </p>
        </div>
      </div>
      {verse ? <blockquote className={styles.verse}>{verse}</blockquote> : null}
    </div>
  )
}
