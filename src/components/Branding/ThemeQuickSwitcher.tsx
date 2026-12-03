import { Check, Moon, Palette, Sparkles, Sun } from 'lucide-react'
import { useRef, useState, type MouseEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  formatThemeEasterEgg,
  getThemeIdentity,
  isSignatureTheme,
  SIGNATURE_THEME_IDENTITIES,
  SIGNATURE_THEME_IDS,
  type SignatureThemeId
} from '../../design/themeIdentity'
import { runThemeTransition } from '../../design/themeTransition'
import { useColorMode, useColorScheme } from '../../design/useColorMode'
import { useSettingsStore } from '../../store/settings.store'
import { Button, cx, Popover, toast } from '../../ui'
import { SergipeMascot } from '../OxeAgents/mascots/SergipeMascot'
import { ThemeSignatureGlyph } from './ThemeSignatureGlyph'
import styles from './ThemeQuickSwitcher.module.css'

/**
 * Compact TitleBar Sergipe Atelier Quick-Switcher:
 * Lets the user sweep across all 5 Sergipe material worlds and Light/Dark mode in 1 click
 * with a liquid radial View Transition expanding straight from the cursor.
 */
export function ThemeQuickSwitcher(): ReactElement {
  const { i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  const verseIdx = useRef(0)
  const mode = useColorMode()
  const domScheme = useColorScheme()
  const colorScheme = useSettingsStore(state => state.colorScheme)
  const setColorScheme = useSettingsStore(state => state.setColorScheme)
  const setAppearance = useSettingsStore(state => state.setAppearance)
  const surfaceStyle = useSettingsStore(state => state.surfaceStyle)

  const activeScheme = isSignatureTheme(domScheme) ? domScheme : colorScheme
  const activeIdentity = getThemeIdentity(activeScheme)
  const isEnglish = i18n.language.toLowerCase().startsWith('en')

  const pickScheme = (id: SignatureThemeId, event: MouseEvent<HTMLButtonElement>): void => {
    runThemeTransition(() => setColorScheme(id), event)
  }

  const toggleMode = (event: MouseEvent<HTMLButtonElement>): void => {
    const next = mode === 'dark' ? 'light' : 'dark'
    runThemeTransition(() => setAppearance(next), event)
  }

  const inspire = (): void => {
    const target = activeIdentity ?? SIGNATURE_THEME_IDENTITIES.mandacaru
    const egg = target.easterEggs[verseIdx.current % target.easterEggs.length]
    verseIdx.current += 1
    toast({
      title: `${target.title} · ${target.origin}`,
      description: formatThemeEasterEgg(egg, i18n.language),
      intent: 'info'
    })
  }

  const triggerLabel = activeIdentity ? activeIdentity.title : (isEnglish ? 'Themes' : 'Temas')

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      side="bottom"
      label={isEnglish ? 'Sergipe themes' : 'Temas de Sergipe'}
      className={styles.popover}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          className={cx(styles.trigger, activeIdentity && styles.triggerSignature)}
          data-ui="theme-quick-switcher"
          title={activeIdentity ? `${activeIdentity.title} · ${activeIdentity.origin}` : triggerLabel}
          aria-label={isEnglish ? `Theme: ${triggerLabel}` : `Tema: ${triggerLabel}`}
        >
          {activeIdentity ? (
            <ThemeSignatureGlyph scheme={activeIdentity.id} size={13} blooming className={styles.triggerGlyph} />
          ) : (
            <Palette size={13} aria-hidden="true" />
          )}
          <span className={styles.triggerLabel}>{triggerLabel}</span>
        </Button>
      }
    >
      <div className={styles.header}>
        <div>
          <strong className={styles.heading}>{isEnglish ? 'Sergipe Atelier' : 'Atelier Sergipe'}</strong>
          <span className={styles.subheading}>
            {activeIdentity ? `${activeIdentity.coordinates} · ${activeIdentity.origin}` : (isEnglish ? 'OXESpace Signature' : 'Assinatura OXESpace')}
          </span>
        </div>
        <Button
          variant="secondary"
          size="sm"
          className={styles.modeBtn}
          onClick={toggleMode}
          aria-label={mode === 'dark' ? (isEnglish ? 'Switch to light' : 'Mudar para claro') : (isEnglish ? 'Switch to dark' : 'Mudar para escuro')}
        >
          {mode === 'dark' ? <Sun size={13} aria-hidden="true" /> : <Moon size={13} aria-hidden="true" />}
          <span>{mode === 'dark' ? (isEnglish ? 'Light' : 'Claro') : (isEnglish ? 'Dark' : 'Escuro')}</span>
        </Button>
      </div>

      <div className={styles.list} role="radiogroup" aria-label={isEnglish ? 'Sergipe signature themes' : 'Temas assinatura de Sergipe'}>
        {SIGNATURE_THEME_IDS.map(id => {
          const identity = SIGNATURE_THEME_IDENTITIES[id]
          const selected = activeScheme === id
          return (
            <Button
              key={id}
              variant="ghost"
              size="sm"
              role="radio"
              aria-checked={selected}
              data-quick-theme={id}
              className={cx(styles.item, selected && styles.itemSelected)}
              onClick={event => pickScheme(id, event)}
            >
              <span className={styles.swatch} data-mode={mode} data-surface={surfaceStyle} data-scheme={id} aria-hidden="true">
                <span className={styles.swatchRail} />
                <SergipeMascot face={{ shape: identity.mascotShape }} size={16} state={selected ? 'done' : 'idle'} decorative className={styles.swatchMascot} />
              </span>
              <span className={styles.itemMeta}>
                <span className={styles.itemTitleRow}>
                  <ThemeSignatureGlyph scheme={id} size={13} blooming={selected} className={styles.itemGlyph} />
                  <span className={styles.itemTitle}>{identity.title}</span>
                </span>
                <span className={styles.itemOrigin}>{isEnglish ? identity.materialityEn : identity.materiality}</span>
              </span>
              {selected && <Check size={14} className={cx(styles.check, 'oxe-confirm')} aria-hidden="true" />}
            </Button>
          )
        })}
      </div>

      <div className={styles.footer}>
        <Button variant="ghost" size="sm" className={styles.verseBtn} onClick={inspire}>
          <Sparkles size={12} aria-hidden="true" />
          <span>{isEnglish ? 'Drop Sergipe verse' : 'Verso de Sergipe'}</span>
        </Button>
      </div>
    </Popover>
  )
}
