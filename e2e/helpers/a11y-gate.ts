import type { Violation } from './a11y'

/** Coverage is mandatory even when axe has no DOM to evaluate. */
export function blockingFindings(found: Violation[]): string[] {
  return found
    .filter(v => v.rule === 'scan-not-reached' || v.impact === 'critical' || v.impact === 'serious')
    .map(v => `${v.surface} ${v.rule} (${v.impact})`)
}
