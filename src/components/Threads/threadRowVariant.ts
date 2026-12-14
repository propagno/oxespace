import type { SignalState } from '../../ui/StatusSignal'
import type { ThreadNavigationStatus } from './threadNavigationStatus'

/**
 * OXE-552 (CR-S1, PO 29/11): the variants of a conversation row in the OxeChat list, each with one fixed height so the
 * list can be virtualized.
 *
 * calm    finished, idle or stopped, no worktree branch and no changes: one line, the age on the right
 * work    a worktree branch: two lines, line 2 says them in the quiet text colour
 * signal  needs you or failed: two lines, one state glyph on the right, line 2 says the state
 * child   a parallel or delegated chat under its parent: one line
 * resume  the same conversation outside the list (/resume): two lines with every fact
 */
export type ThreadRowVariant = 'calm' | 'work' | 'signal' | 'child' | 'resume'

/** The height token of each variant (the mini card of a waiting request and a search snippet sit below the row). */
export const ROW_VARIANT_HEIGHT: Readonly<Record<ThreadRowVariant, '--row-1' | '--row-2'>> = { calm: '--row-1', child: '--row-1', work: '--row-2', signal: '--row-2', resume: '--row-2' }

/** The states that ask for something: the only ones with a glyph and a colour on the row, one StatusSignal shape each. */
export const ROW_SIGNAL: Readonly<Partial<Record<ThreadNavigationStatus, SignalState>>> = { attention: 'needs-you', running: 'working', failed: 'failed', unconfirmed: 'unconfirmed' }

export function threadRowVariant(kind: ThreadNavigationStatus, facts: { child?: boolean; listed?: boolean; branch?: boolean; changes?: boolean }): ThreadRowVariant {
  if (facts.listed === false) return 'resume'
  if (facts.child) return 'child'
  if (kind !== 'running' && ROW_SIGNAL[kind]) return 'signal'
  return facts.branch ? 'work' : 'calm'
}
