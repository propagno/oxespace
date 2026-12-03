import type { ReactElement } from 'react'
import { MARK_ARM_LEFT, MARK_ARM_RIGHT, MARK_PATH, MARK_TRUNK, MARK_VIEWBOX } from '../design/brand'
import { i18n } from '../i18n'
import styles from './BrandLoader.module.css'

/**
 * Living Mandacaru Ramo loader for view-level waits (boot splash, reconnecting offline).
 * Uses the canonical `oxe-pulse` keyframe at `--duration-pulse` so it respects the brand motion contract
 * and stands calm under `data-motion="reduce"`.
 */
export function BrandLoader({ label = i18n.t('ui.loading'), size = 40, decorative = false }: { label?: string; size?: number; decorative?: boolean }): ReactElement {
  return <span className={styles.loader} {...(decorative ? { 'aria-hidden': true } : { role: 'status', 'aria-label': label })} data-brand-loader="">
    <svg className={styles.ramo} width={size} height={size} viewBox={MARK_VIEWBOX} fill="currentColor" aria-hidden="true">
      <path className={styles.trunk} d={MARK_TRUNK} />
      <path className={styles.armLeft} d={MARK_ARM_LEFT} />
      <path className={styles.armRight} d={MARK_ARM_RIGHT} />
    </svg>
  </span>
}

/** Static Mandacaru Ramo mark in quiet ink, for full-page empty, offline, and crash states. */
export function BrandMark({ size = 40 }: { size?: number }): ReactElement {
  return <svg className={styles.still} width={size} height={size} viewBox={MARK_VIEWBOX} fill="currentColor" aria-hidden="true">
    <path d={MARK_PATH} />
  </svg>
}
