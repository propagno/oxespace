import { useState, type ReactElement } from 'react'
import type { AgentFaceConfig, MascotEyeStyle, MascotState } from '../../../../shared/types/oxe-agents'
import { currentLanguage } from '../../../i18n'
import { cx } from '../../../ui'
import {
  MASCOT_VIEWBOX,
  getSergipeMascot,
  mascotEyeInk,
  resolveAgentFace,
  type MascotEyeAnchor,
  type MascotLocale
} from './sergipeMascots'
import styles from './SergipeMascot.module.css'

export interface SergipeMascotProps {
  /** Custom face configuration (shape, color, eyeStyle). Missing fields fall back to Mandacaru defaults. */
  face?: Partial<AgentFaceConfig> | null
  /** Square rendered size in CSS pixels (cleanly readable from 16px to 72px+). Defaults to 32. */
  size?: number
  /** Living expression state driving eye geometry and subtle organic motion. Defaults to `'idle'`. */
  state?: MascotState
  /** Enables a subtle hover wink micro-expression while idle. */
  interactive?: boolean
  /** Marks the mascot as purely decorative (`aria-hidden="true"`). */
  decorative?: boolean
  /** Accessible name when not decorative. Defaults to the localized mascot shape name. */
  label?: string
  /** Optional locale override for default accessible label. */
  locale?: MascotLocale
  className?: string
}

interface EyeGeometry {
  width: number
  height: number
  radius: number
  tilt?: number
}

const EYE_GEOMETRY: Record<MascotEyeStyle, EyeGeometry> = {
  curious: { width: 3.4, height: 5.8, radius: 1.7 },
  calm: { width: 3.6, height: 4.1, radius: 1.8 },
  focused: { width: 2.9, height: 5.2, radius: 1.45, tilt: 4 },
  cheerful: { width: 3.9, height: 5.2, radius: 1.95 }
}

function renderPillEye(
  anchor: MascotEyeAnchor,
  eyeStyle: MascotEyeStyle,
  scale: number,
  ink: string,
  side: 'left' | 'right'
): ReactElement {
  const geo = EYE_GEOMETRY[eyeStyle]
  const width = Number((geo.width * scale).toFixed(2))
  const height = Number((geo.height * scale).toFixed(2))
  const radius = Number((geo.radius * scale).toFixed(2))
  const x = Number((anchor.cx - width / 2).toFixed(2))
  const y = Number((anchor.cy - height / 2).toFixed(2))
  const angle = geo.tilt ? (side === 'left' ? geo.tilt : -geo.tilt) : undefined
  const transform = angle ? `rotate(${angle} ${anchor.cx} ${anchor.cy})` : undefined

  return (
    <rect
      key={side}
      x={x}
      y={y}
      width={width}
      height={height}
      rx={radius}
      ry={radius}
      fill={ink}
      transform={transform}
      data-eye={side}
    />
  )
}

function renderSmileEye(anchor: MascotEyeAnchor, scale: number, ink: string, side: 'left' | 'right'): ReactElement {
  const half = Number((2.3 * scale).toFixed(2))
  const drop = Number((1.05 * scale).toFixed(2))
  const peak = Number((2.35 * scale).toFixed(2))
  const d = `M ${(anchor.cx - half).toFixed(2)} ${(anchor.cy + drop).toFixed(2)} Q ${anchor.cx.toFixed(2)} ${(anchor.cy - peak).toFixed(2)} ${(anchor.cx + half).toFixed(2)} ${(anchor.cy + drop).toFixed(2)}`
  return (
    <path
      key={side}
      d={d}
      fill="none"
      stroke={ink}
      strokeWidth={Number((2.35 * scale).toFixed(2))}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-eye={side}
      data-eye-mode="smile"
    />
  )
}

function renderWinkEye(anchor: MascotEyeAnchor, scale: number, ink: string, side: 'left' | 'right'): ReactElement {
  const half = Number((2.2 * scale).toFixed(2))
  const bend = Number((0.8 * scale).toFixed(2))
  const d = `M ${(anchor.cx - half).toFixed(2)} ${anchor.cy.toFixed(2)} Q ${anchor.cx.toFixed(2)} ${(anchor.cy - bend).toFixed(2)} ${(anchor.cx + half).toFixed(2)} ${anchor.cy.toFixed(2)}`
  return (
    <path
      key={side}
      d={d}
      fill="none"
      stroke={ink}
      strokeWidth={Number((2.2 * scale).toFixed(2))}
      strokeLinecap="round"
      data-eye={side}
      data-eye-mode="wink"
    />
  )
}

/**
 * Pure accessible SVG living mascot for OXESpace Personal Agents.
 * Renders one of the 9 Sergipe / Nordeste geometric silhouettes paired with
 * high-contrast, state-driven expressive pill eyes and subtle living motion.
 */
export function SergipeMascot({
  face,
  size = 32,
  state = 'idle',
  interactive = false,
  decorative = false,
  label,
  locale,
  className
}: SergipeMascotProps): ReactElement {
  const [hovered, setHovered] = useState(false)
  const resolved = resolveAgentFace(face)
  const definition = getSergipeMascot(resolved.shape)
  const eyeInk = mascotEyeInk(resolved.color)
  const eyeScale = definition.eyes.scale ?? 1
  const activeLocale: MascotLocale = locale ?? currentLanguage()
  const accessibleName = label ?? definition.name[activeLocale]
  const isWinking = interactive && hovered && state === 'idle'
  const showThinkingDots = (state === 'thinking' || state === 'working') && size >= 24

  return (
    <span
      className={cx(styles.root, state === 'done' && 'oxe-confirm', className)}
      style={{ width: size, height: size }}
      data-mascot=""
      data-shape={resolved.shape}
      data-eye-style={resolved.eyeStyle}
      data-state={state}
      data-winking={isWinking ? 'true' : undefined}
      data-eye-ink={eyeInk}
      onMouseEnter={interactive ? () => setHovered(true) : undefined}
      onMouseLeave={interactive ? () => setHovered(false) : undefined}
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': accessibleName })}
    >
      <svg
        className={styles.svg}
        width={size}
        height={size}
        viewBox={MASCOT_VIEWBOX}
        fill="none"
        aria-hidden="true"
      >
        {showThinkingDots && (
          <g className={styles.thinkingDots} data-thinking-dots="true">
            <circle cx={19} cy={2.6} r={1.7} fill={resolved.color} />
            <circle cx={24} cy={1.8} r={1.7} fill={resolved.color} />
            <circle cx={29} cy={2.6} r={1.7} fill={resolved.color} />
          </g>
        )}
        <g className={styles.body} data-mascot-body="">
          <path d={definition.path} fill={resolved.color} fillRule="nonzero" data-mascot-silhouette="" />
          <g className={styles.eyes} data-mascot-eyes="">
            {state === 'done' ? (
              <>
                {renderSmileEye(definition.eyes.left, eyeScale, eyeInk, 'left')}
                {renderSmileEye(definition.eyes.right, eyeScale, eyeInk, 'right')}
              </>
            ) : isWinking ? (
              <>
                {renderPillEye(definition.eyes.left, resolved.eyeStyle, eyeScale, eyeInk, 'left')}
                {renderWinkEye(definition.eyes.right, eyeScale, eyeInk, 'right')}
              </>
            ) : (
              <>
                {renderPillEye(definition.eyes.left, resolved.eyeStyle, eyeScale, eyeInk, 'left')}
                {renderPillEye(definition.eyes.right, resolved.eyeStyle, eyeScale, eyeInk, 'right')}
              </>
            )}
          </g>
        </g>
        {state === 'needs-you' && (
          <circle
            className={styles.needsDot}
            cx={40.5}
            cy={8.5}
            r={4.5}
            data-needs-you-dot="true"
          />
        )}
      </svg>
    </span>
  )
}
