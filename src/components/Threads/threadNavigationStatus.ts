import type { ConversationThread } from '../../../shared/types/thread'
import { threadActivity } from '../../../shared/threadBackground'
import { i18n } from '../../i18n'

export type ThreadNavigationStatus = 'ready' | 'completed' | 'running' | 'attention' | 'failed' | 'interrupted' | 'unconfirmed'

/** The state words a conversation row can say (docs/design/glossary.md § 5): Needs you · Working · Idle · Failed · Finished · Stopped. */
type StateWord = 'attention' | 'running' | 'idle' | 'failed' | 'completed' | 'interrupted'

const status = (kind: ThreadNavigationStatus, word: StateWord) => ({ kind, label: i18n.t(`thread:status.${word}`) })

/** The state word that ends line 2 of a conversation row (OXE-166): a stopped one says Interrupted, as the timeline does. */
export function threadRowStateWord(thread: ConversationThread): string {
  return thread.status === 'interrupted' && threadActivity(thread) === 'interrupted' ? i18n.t('thread:timeline.interrupted') : threadNavigationStatus(thread).label
}

/** Execution state alone determines the status color; unread and selection are separate signals. */
export function threadNavigationStatus(thread: ConversationThread): { kind: ThreadNavigationStatus; label: string } {
  const kind = threadNavigationKind(thread)
  if (kind === 'unconfirmed') return { kind, label: i18n.t('thread:activity.state.unknown') }
  return status(kind, kind === 'ready' ? 'idle' : kind)
}

/** Counting and grouping hundreds of rows must not translate labels that are never painted. */
export function threadNavigationKind(thread: ConversationThread): ThreadNavigationStatus {
  const activity = threadActivity(thread)
  if (activity === 'background') return 'running'
  if (activity === 'idle') return thread.lastTurnStatus === 'completed' ? 'completed' : 'ready'
  return activity
}

/** The row has one current state, but the accessible description also names a failed or stopped parent. */
export function threadActivityDescription(thread: ConversationThread, stateWord = threadRowStateWord(thread)): string {
  const outcome = thread.status === 'idle' ? thread.lastTurnStatus : thread.status
  if ((outcome === 'failed' || outcome === 'interrupted') && threadActivity(thread) === 'background') {
    return [status(outcome, outcome).label, stateWord].join(' · ')
  }
  return stateWord
}
