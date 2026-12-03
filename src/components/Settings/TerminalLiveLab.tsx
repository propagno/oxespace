import type { CSSProperties, ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { TerminalPrefs } from '../../store/terminal-prefs.store'
import { Button } from '../../ui'
import styles from './TerminalLiveLab.module.css'

interface Preset {
  id: 'compact' | 'balanced' | 'stage'
  patch: Partial<TerminalPrefs>
}

const PRESETS: readonly Preset[] = [
  { id: 'compact', patch: { fontSize: 12, lineHeight: 1.2, letterSpacing: 0, cursorStyle: 'bar' } },
  { id: 'balanced', patch: { fontSize: 14, lineHeight: 1.4, letterSpacing: 0, cursorStyle: 'block' } },
  { id: 'stage', patch: { fontSize: 17, lineHeight: 1.5, letterSpacing: 0.5, cursorStyle: 'underline' } }
]

/**
 * Interactive 6-line Terminal Lab reacting live to font, size, line-height,
 * letter-spacing, cursor style, blink, and translucency, plus 1-click presets.
 */
export function TerminalLiveLab({
  prefs,
  onApplyPreset
}: {
  prefs: TerminalPrefs
  onApplyPreset: (patch: Partial<TerminalPrefs>) => void
}): ReactElement {
  const { t } = useTranslation('settings')
  const bodyStyle: CSSProperties = {
    fontFamily: prefs.fontFamily,
    fontSize: `${prefs.fontSize}px`,
    lineHeight: prefs.lineHeight,
    letterSpacing: `${prefs.letterSpacing}px`,
    opacity: prefs.backgroundOpacity
  }

  return (
    <div className={styles.lab} data-testid="terminal-live-lab">
      <div className={styles.bar}>
        <div className={styles.barTitle}>
          <span className={styles.dot} aria-hidden="true" />
          <strong>{t('liveStudios.terminal.liveLab')}</strong>
          <span className={styles.meta}>{prefs.fontFamily.split(',')[0]} · {prefs.fontSize}px</span>
        </div>
        <div className={styles.presets}>
          {PRESETS.map(preset => (
            <Button
              key={preset.id}
              size="sm"
              variant="ghost"
              onClick={() => onApplyPreset(preset.patch)}
            >
              {t(`liveStudios.terminal.${preset.id}`)}
            </Button>
          ))}
        </div>
      </div>

      <div className={styles.screen} style={bodyStyle} aria-hidden="true">
        <div className={styles.line}>
          <span className={styles.prompt}>PS C:\oxespace&gt;</span>{' '}
          <span>{t('liveStudios.terminal.sampleCmd')}</span>
        </div>
        <div className={styles.line}>
          <span className={styles.added}> M</span> <span>{t('liveStudios.terminal.sampleFile')}</span>
        </div>
        <div className={styles.line}>
          <span className={styles.ok}>✓</span> <span>{t('liveStudios.terminal.samplePassed')}</span> <span className={styles.dim}>{t('liveStudios.terminal.sampleWarnings')}</span>
        </div>
        <div className={styles.line}>
          <span className={styles.prompt}>PS C:\oxespace&gt;</span>{' '}
          <span>{t('liveStudios.terminal.sampleDev')}</span>
          <span
            className={styles.cursor}
            data-cursor-style={prefs.cursorStyle}
            data-blink={prefs.cursorBlink ? 'true' : undefined}
          />
        </div>
      </div>
    </div>
  )
}
