import { useState, type CSSProperties, type ReactElement } from 'react'
import { Check, Pencil, Shuffle } from 'lucide-react'
import { MASCOT_EYE_STYLES, type AgentFaceConfig, type MascotEyeStyle, type MascotState, type SergipeMascotShape } from '../../../shared/types/oxe-agents'
import { useOxeAgentsStore, type OxePersonalAgentView } from '../../store/oxe-agents.store'
import { Button, IconButton, Popover } from '../../ui'
import { MASCOT_PALETTE, SERGIPE_MASCOTS, SergipeMascot, resolveAgentFace, type MascotLocale } from './mascots'
import styles from './AgentAvatarPopover.module.css'

const EYE_LABELS: Record<MascotEyeStyle, Record<MascotLocale, string>> = {
  curious: { 'pt-BR': 'Curioso', en: 'Curious' },
  calm: { 'pt-BR': 'Calmo', en: 'Calm' },
  focused: { 'pt-BR': 'Focado', en: 'Focused' },
  cheerful: { 'pt-BR': 'Alegre', en: 'Cheerful' }
}

export interface AgentAvatarPopoverProps {
  agent: OxePersonalAgentView
  liveState: MascotState
  locale: MascotLocale
}

/**
 * Quick identity customization popover anchored directly on the agent's mascot medallion
 * in AgentStudioCanvas: 9 Sergipe shapes + shuffle, 4 live eye styles, and 10 WCAG-safe color swatches.
 */
export function AgentAvatarPopover({ agent, liveState, locale }: AgentAvatarPopoverProps): ReactElement {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const updateAgent = useOxeAgentsStore(state => state.update)
  const face = resolveAgentFace(agent.face)

  const commitFace = (patch: Partial<AgentFaceConfig>): void => {
    const next: AgentFaceConfig = { ...face, ...patch }
    setSaving(true)
    void updateAgent(agent.id, { face: next }).finally(() => setSaving(false))
  }

  const randomize = (): void => {
    const shapes = SERGIPE_MASCOTS.map(item => item.id)
    const nextShape: SergipeMascotShape = shapes[Math.floor(Math.random() * shapes.length)] ?? face.shape
    const nextColor = MASCOT_PALETTE[Math.floor(Math.random() * MASCOT_PALETTE.length)]?.hex ?? face.color
    const nextEye: MascotEyeStyle = MASCOT_EYE_STYLES[Math.floor(Math.random() * MASCOT_EYE_STYLES.length)] ?? face.eyeStyle
    commitFace({ shape: nextShape, color: nextColor, eyeStyle: nextEye })
  }

  const label = locale === 'pt-BR' ? 'Personalizar avatar' : 'Customize avatar'

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="bottom"
      align="start"
      sideOffset={8}
      label={label}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          className={styles.trigger}
          style={{ '--agent-halo-tint': face.color } as CSSProperties}
          aria-label={label}
          title={label}
          data-testid="agent-avatar-popover-trigger"
          data-saving={saving ? 'true' : undefined}
        >
          <SergipeMascot
            face={face}
            size={48}
            state={liveState}
            interactive
            label={agent.name}
            locale={locale}
          />
          <span className={styles.editBadge} aria-hidden="true">
            <Pencil size={10} />
          </span>
        </Button>
      }
    >
      <div className={styles.panel} data-testid="agent-avatar-popover">
        <div className={styles.section}>
          <div className={styles.sectionHead}>
            <span className={styles.sectionLabel}>{locale === 'pt-BR' ? 'Forma' : 'Shape'}</span>
            <IconButton
              size="sm"
              label={locale === 'pt-BR' ? 'Aleatorizar aparência' : 'Randomize appearance'}
              title={locale === 'pt-BR' ? 'Aleatorizar' : 'Randomize'}
              icon={<Shuffle size={13} aria-hidden="true" />}
              onClick={randomize}
              data-testid="avatar-popover-shuffle"
            />
          </div>
          <div className={styles.shapeGrid} role="radiogroup" aria-label={locale === 'pt-BR' ? 'Mascote Sergipe' : 'Sergipe mascot'}>
            {SERGIPE_MASCOTS.map(item => {
              const selected = face.shape === item.id
              return (
                <Button
                  key={item.id}
                  variant="ghost"
                  size="sm"
                  role="radio"
                  aria-checked={selected}
                  className={styles.shapeCell}
                  title={`${item.name[locale]} · ${item.tag[locale]}`}
                  onClick={() => commitFace({ shape: item.id })}
                >
                  <SergipeMascot
                    face={{ ...face, shape: item.id }}
                    size={28}
                    state="idle"
                    decorative
                  />
                  <span className={styles.shapeName}>{item.name[locale]}</span>
                </Button>
              )
            })}
          </div>
        </div>

        <div className={styles.section}>
          <span className={styles.sectionLabel}>{locale === 'pt-BR' ? 'Olhos' : 'Eyes'}</span>
          <div className={styles.eyeGrid} role="radiogroup" aria-label={locale === 'pt-BR' ? 'Expressão dos olhos' : 'Eye expression'}>
            {MASCOT_EYE_STYLES.map(eyeStyle => {
              const selected = face.eyeStyle === eyeStyle
              return (
                <Button
                  key={eyeStyle}
                  variant="ghost"
                  size="sm"
                  role="radio"
                  aria-checked={selected}
                  className={styles.eyeCell}
                  onClick={() => commitFace({ eyeStyle })}
                >
                  <SergipeMascot
                    face={{ ...face, eyeStyle }}
                    size={24}
                    state="idle"
                    decorative
                  />
                  <span>{EYE_LABELS[eyeStyle][locale]}</span>
                </Button>
              )
            })}
          </div>
        </div>

        <div className={styles.section}>
          <span className={styles.sectionLabel}>{locale === 'pt-BR' ? 'Cor de assinatura' : 'Signature color'}</span>
          <div className={styles.colorRow} role="radiogroup" aria-label={locale === 'pt-BR' ? 'Cor do mascote e do chat' : 'Mascot and chat color'}>
            {MASCOT_PALETTE.map(swatch => {
              const selected = face.color.toLowerCase() === swatch.hex.toLowerCase()
              return (
                <Button
                  key={swatch.hex}
                  variant="ghost"
                  size="sm"
                  role="radio"
                  aria-checked={selected}
                  aria-label={swatch.name[locale]}
                  title={swatch.name[locale]}
                  className={styles.colorSwatch}
                  style={{ '--swatch': swatch.hex } as CSSProperties}
                  onClick={() => commitFace({ color: swatch.hex })}
                >
                  {selected && <Check size={12} strokeWidth={2.6} aria-hidden="true" />}
                </Button>
              )
            })}
          </div>
        </div>
      </div>
    </Popover>
  )
}
