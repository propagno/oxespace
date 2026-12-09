import type { ConversationThread, ThreadStatus } from '../../shared/types/thread'
import { i18n } from '../i18n'
import { withoutReservedName } from '../../shared/reserved-names'

/**
 * One decision for "should this thread demand attention", used for both the
 * unread marker and the OS notification so the two can never disagree.
 *
 * Only transitions notify. The first sighting of a thread, a status that did not
 * change, and a turn the user stopped themselves say nothing; an outcome the
 * app cannot establish (no `lastTurnStatus`) is never reported as success.
 */
export type ThreadAttentionKind = 'finished' | 'needs-approval' | 'failed'

export interface ThreadAttentionInput {
  previous: ThreadStatus | undefined
  current: Pick<ConversationThread, 'status' | 'lastTurnStatus'> & { queue?: readonly unknown[] }
  /** The thread is on screen in a focused window. */
  viewing: boolean
}

export interface ThreadAttentionDecision {
  kind: ThreadAttentionKind | null
  /** Mark the thread unread in the sidebar. */
  unread: boolean
  /** Raise an OS notification. */
  notify: boolean
}

const NONE: ThreadAttentionDecision = { kind: null, unread: false, notify: false }

export function decideThreadAttention({ previous, current, viewing }: ThreadAttentionInput): ThreadAttentionDecision {
  if (previous === undefined || previous === current.status) return NONE

  let kind: ThreadAttentionKind | null = null
  if (current.status === 'approval') kind = 'needs-approval'
  else if (current.status === 'failed') kind = 'failed'
  else if (current.status === 'idle' && (previous === 'running' || previous === 'approval') && current.lastTurnStatus === 'completed' && !(current.queue && current.queue.length > 0)) {
    kind = 'finished'
  }
  if (!kind) return NONE

  // A thread being watched needs no toast, and its own unread dot would only
  // flash. Everything else gets both.
  return { kind, unread: !viewing, notify: !viewing }
}

/**
 * The words of a notice (OXE-130). "Needs you" and "Finished": the conversation's name alone is the title, the state
 * and the place (its project, by name) the body. A failure keeps its words.
 */
export function threadAttentionText(kind: ThreadAttentionKind, title: string, place = ''): { title: string; body: string } {
  // B10: the title can come from the agent; a reserved app name in it is never shown as the sender.
  const untitled = i18n.t('notify.untitled', { ns: 'thread' })
  const name = withoutReservedName(title.trim(), untitled) || untitled
  const where = place.trim()
  switch (kind) {
    case 'needs-approval': return { title: name, body: where ? i18n.t('notify.needsYou', { ns: 'thread', place: where }) : i18n.t('notify.needsYouShort', { ns: 'thread' }) }
    case 'failed': return { title: i18n.t('notify.failed', { ns: 'thread', name }), body: i18n.t('notify.failedBody', { ns: 'thread' }) }
    case 'finished': return { title: name, body: where ? i18n.t('notify.finishedAt', { ns: 'thread', place: where }) : i18n.t('notify.finishedShort', { ns: 'thread' }) }
  }
}
