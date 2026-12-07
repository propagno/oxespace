import type { ReactElement } from 'react'
import type { AgentCreditsSnapshot } from '../../../shared/types/agentCredits'
import { i18n } from '../../i18n'
import styles from './ThreadModelPopover.module.css'

export interface ProviderQuotaSummary {
  usedPct: number | null
  tone: 'ok' | 'warn' | 'danger' | 'none'
  label: string
}

export function summarizeProviderQuota(snapshot?: AgentCreditsSnapshot | null, _isPt = true): ProviderQuotaSummary {
  if (!snapshot || !snapshot.installed || !snapshot.windows.length) {
    return { usedPct: null, tone: 'none', label: '' }
  }
  const peak = Math.max(...snapshot.windows.map(item => Math.round(item.usedPct)))
  const clamped = Math.max(0, Math.min(100, peak))
  const remaining = 100 - clamped
  const tone = clamped >= 90 ? 'danger' : clamped >= 72 ? 'warn' : 'ok'
  return { usedPct: clamped, tone, label: i18n.t('common:quota.remaining', { remaining, defaultValue: `${remaining}% left` }) }
}

/**
 * Compact SVG radial quota ring (OpenBot-inspired peripheral signal):
 * shows remaining allowance in green/amber/red using semantic tokens only.
 */
export function ProviderQuotaRing({
  usedPct,
  tone,
  size = 28
}: {
  usedPct: number | null
  tone: ProviderQuotaSummary['tone']
  size?: number
}): ReactElement | null {
  if (usedPct === null || tone === 'none') return null
  const stroke = 2
  const r = (size - stroke) / 2
  const circ = 2 * Math.PI * r
  const remainingFraction = Math.max(0.04, (100 - usedPct) / 100)
  const dashOffset = circ * (1 - remainingFraction)

  return (
    <svg
      className={styles.quotaRing}
      data-tone={tone}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
    >
      <circle
        className={styles.quotaTrack}
        cx={size / 2}
        cy={size / 2}
        r={r}
        strokeWidth={stroke}
        fill="none"
      />
      <circle
        className={styles.quotaArc}
        cx={size / 2}
        cy={size / 2}
        r={r}
        strokeWidth={stroke}
        fill="none"
        strokeDasharray={circ}
        strokeDashoffset={dashOffset}
        strokeLinecap="round"
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  )
}
