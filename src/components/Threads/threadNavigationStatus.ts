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
  switch (threadActivity(thread)) {
    case 'running': return status('running', 'running')
    case 'attention': return status('attention', 'attention')
    case 'failed': return status('failed', 'failed')
    // Stopped by someone: Stopped, beside its stop square.
    case 'interrupted': return status('interrupted', 'interrupted')
    // The turn is over but work the agent started in the background still runs: not done yet.
    case 'background': return status('running', 'running')
    case 'unconfirmed': return { kind: 'unconfirmed', label: i18n.t('thread:activity.state.unknown') }
    case 'idle':
      // No finished turn yet (a new conversation): nothing runs and nothing waits.
      return thread.lastTurnStatus === 'completed' ? status('completed', 'completed') : status('ready', 'idle')
  }
}

/** The row has one current state, but the accessible description also names a failed or stopped parent. */
export function threadActivityDescription(thread: ConversationThread, stateWord = threadRowStateWord(thread)): string {
  const outcome = thread.status === 'idle' ? thread.lastTurnStatus : thread.status
  if ((outcome === 'failed' || outcome === 'interrupted') && threadActivity(thread) === 'background') {
    return [status(outcome, outcome).label, stateWord].join(' · ')
  }
  return stateWord
}
