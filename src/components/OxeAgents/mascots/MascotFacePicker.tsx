import { useState, type ReactElement } from 'react'
import {
  MASCOT_EYE_STYLES,
  MASCOT_STATES,
  type AgentFaceConfig,
  type MascotEyeStyle,
  type MascotState,
  type SergipeMascotShape
} from '../../../../shared/types/oxe-agents'
import { currentLanguage } from '../../../i18n'
import { Button, SectionLabel, cx } from '../../../ui'
import { SergipeMascot } from './SergipeMascot'
import {
  MASCOT_PALETTE,
  SERGIPE_MASCOTS,
  getSergipeMascot,
  resolveAgentFace,
  type MascotLocale
} from './sergipeMascots'
import styles from './MascotFacePicker.module.css'

export interface MascotFacePickerLabels {
  shapeSection?: string
  colorSection?: string
  eyeSection?: string
  previewHint?: string
  previewAction?: string
  eyeStyles?: Partial<Record<MascotEyeStyle, string>>
  states?: Partial<Record<MascotState, string>>
}

export interface MascotFacePickerProps {
  value: AgentFaceConfig
  onChange: (next: AgentFaceConfig) => void
  /** Optional external preview state. When omitted, hovering/clicking the live preview lets the user try expressions. */
  previewState?: MascotState
  /** Optional agent name shown alongside the 64px preview. */
  agentName?: string
  /** Locale override (`'pt-BR'` or `'en'`). Defaults to the active interface language. */
  locale?: MascotLocale
  /** Optional custom copy overrides (for i18n callers passing `t(...)`). */
  labels?: MascotFacePickerLabels
  /** Compact layout for sidebars and creation split columns. */
  compact?: boolean
  disabled?: boolean
  className?: string
}

const DEFAULT_COPY: Record<
  MascotLocale,
  {
    shapeSection: string
    colorSection: string
    eyeSection: string
    previewHint: string
    previewAction: string
    eyeStyles: Record<MascotEyeStyle, string>
    states: Record<MascotState, string>
  }
> = {
  'pt-BR': {
    shapeSection: 'Silhueta',
    colorSection: 'Cor',
    eyeSection: 'Olhar',
    previewHint: 'Clique para testar expressões',
    previewAction: 'Alternar expressão da prévia',
    eyeStyles: {
      curious: 'Curioso',
      calm: 'Calmo',
      focused: 'Focado',
      cheerful: 'Animado'
    },
    states: {
      idle: 'Em repouso',
      thinking: 'Pensando',
      working: 'Trabalhando',
      'needs-you': 'Precisa de você',
      done: 'Concluído'
    }
  },
  en: {
    shapeSection: 'Shape',
    colorSection: 'Color',
    eyeSection: 'Eyes',
    previewHint: 'Click to preview expressions',
    previewAction: 'Cycle preview expression',
    eyeStyles: {
      curious: 'Curious',
      calm: 'Calm',
      focused: 'Focused',
      cheerful: 'Cheerful'
    },
    states: {
      idle: 'Idle',
      thinking: 'Thinking',
      working: 'Working',
      'needs-you': 'Needs you',
      done: 'Done'
    }
  }
}

/**
 * Tactile visual customizer for an OxePersonalAgent face:
 * live 64px interactive preview + 9 Sergipe silhouettes + 10 Nordeste swatches + 4 eye styles.
 */
export function MascotFacePicker({
  value,
  onChange,
  previewState,
  agentName,
  locale,
  labels,
  compact = false,
  disabled = false,
  className
}: MascotFacePickerProps): ReactElement {
  const activeLocale: MascotLocale = locale ?? currentLanguage()
  const copy = DEFAULT_COPY[activeLocale]
  const resolved = resolveAgentFace(value)
  const activeDef = getSergipeMascot(resolved.shape)

  const [demoStateIndex, setDemoStateIndex] = useState(0)
  const [isHoveringPreview, setIsHoveringPreview] = useState(false)

  const effectivePreviewState: MascotState =
    previewState ?? (isHoveringPreview && demoStateIndex === 0 ? 'done' : MASCOT_STATES[demoStateIndex])

  const shapeSectionLabel = labels?.shapeSection ?? copy.shapeSection
  const colorSectionLabel = labels?.colorSection ?? copy.colorSection
  const eyeSectionLabel = labels?.eyeSection ?? copy.eyeSection
  const previewHint = labels?.previewHint ?? copy.previewHint
  const previewActionLabel = labels?.previewAction ?? copy.previewAction

  const eyeLabel = (eyeStyle: MascotEyeStyle): string => labels?.eyeStyles?.[eyeStyle] ?? copy.eyeStyles[eyeStyle]
  const stateLabel = (state: MascotState): string => labels?.states?.[state] ?? copy.states[state]

  const handleSelectShape = (shape: SergipeMascotShape): void => {
    onChange({ ...resolved, shape })
  }

  const handleSelectColor = (hex: string): void => {
    onChange({ ...resolved, color: hex })
  }

  const handleSelectEyeStyle = (eyeStyle: MascotEyeStyle): void => {
    onChange({ ...resolved, eyeStyle })
  }

  const handleCyclePreviewState = (): void => {
    if (previewState) return
    setDemoStateIndex(current => (current + 1) % MASCOT_STATES.length)
  }

  return (
    <div className={cx(styles.picker, compact && styles.compact, className)} data-mascot-face-picker="">
      <div className={styles.previewCard} data-mascot-preview="">
        <Button
          variant="ghost"
          className={cx(styles.previewStage, 'oxe-press')}
          disabled={disabled}
          aria-label={previewActionLabel}
          onClick={handleCyclePreviewState}
          onMouseEnter={() => setIsHoveringPreview(true)}
          onMouseLeave={() => setIsHoveringPreview(false)}
          data-mascot-preview-trigger=""
        >
          <SergipeMascot
            face={resolved}
            size={compact ? 42 : 64}
            state={effectivePreviewState}
            locale={activeLocale}
            decorative
          />
        </Button>

        <div className={styles.previewMeta}>
          <span className={styles.previewTitle}>{agentName?.trim() || activeDef.name[activeLocale]}</span>
          <span className={styles.previewSubtitle}>
            {activeDef.name[activeLocale]} · {activeDef.tag[activeLocale]}
          </span>
          <div className={styles.previewStateRow}>
            <span className={styles.previewStateBadge} data-preview-state={effectivePreviewState}>
              {stateLabel(effectivePreviewState)}
            </span>
            {!previewState && <span className={styles.previewHint}>{previewHint}</span>}
          </div>
        </div>
      </div>

      <div className={styles.section} role="group" aria-label={shapeSectionLabel}>
        <SectionLabel as="span">{shapeSectionLabel}</SectionLabel>
        <div className={styles.shapeGrid}>
          {SERGIPE_MASCOTS.map(item => {
            const selected = resolved.shape === item.id
            const itemName = item.name[activeLocale]
            return (
              <Button
                key={item.id}
                variant="ghost"
                className={cx(styles.shapeCard, 'oxe-press')}
                disabled={disabled}
                aria-pressed={selected}
                aria-label={`${itemName} — ${item.tag[activeLocale]}`}
                data-shape-option={item.id}
                onClick={() => handleSelectShape(item.id)}
              >
                <SergipeMascot
                  face={{ shape: item.id, color: resolved.color, eyeStyle: resolved.eyeStyle }}
                  size={compact ? 22 : 28}
                  state="idle"
                  decorative
                />
                <span className={styles.shapeName}>{itemName}</span>
              </Button>
            )
          })}
        </div>
      </div>

      <div className={styles.section} role="group" aria-label={colorSectionLabel}>
        <SectionLabel as="span">{colorSectionLabel}</SectionLabel>
        <div className={styles.swatchRow}>
          {MASCOT_PALETTE.map(swatch => {
            const selected = resolved.color.toLowerCase() === swatch.hex.toLowerCase()
            const swatchName = swatch.name[activeLocale]
            return (
              <Button
                key={swatch.hex}
                variant="ghost"
                square
                size="sm"
                className={cx(styles.swatchButton, 'oxe-press')}
                disabled={disabled}
                aria-pressed={selected}
                aria-label={swatchName}
                title={swatchName}
                data-color-option={swatch.hex}
                onClick={() => handleSelectColor(swatch.hex)}
              >
                <span
                  className={styles.swatchDot}
                  style={{ backgroundColor: swatch.hex }}
                  aria-hidden="true"
                />
              </Button>
            )
          })}
        </div>
      </div>

      <div className={styles.section} role="group" aria-label={eyeSectionLabel}>
        <SectionLabel as="span">{eyeSectionLabel}</SectionLabel>
        <div className={styles.eyeRow}>
          {MASCOT_EYE_STYLES.map(styleId => {
            const selected = resolved.eyeStyle === styleId
            return (
              <Button
                key={styleId}
                variant="ghost"
                size="sm"
                className={cx(styles.eyePill, 'oxe-press')}
                disabled={disabled}
                aria-pressed={selected}
                data-eye-option={styleId}
                onClick={() => handleSelectEyeStyle(styleId)}
              >
                {eyeLabel(styleId)}
              </Button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
