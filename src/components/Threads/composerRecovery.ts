import type { ThreadAttachment } from '../../../shared/types/thread'
import { useThreadStore } from '../../store/thread.store'

/**
 * OXE-535: what "Try again" of the conversations' error boundary (App.tsx) runs before the area draws again. It lives
 * in the OxeChat chunk, not the renderer entry: the boundary only raises CONVERSATIONS_RESET, synchronously, and this
 * module (loaded with the conversation view, the only place such a crash comes from) clears the composer state.
 */
export const CONVERSATIONS_RESET = 'oxe:conversations-reset'

/** An attachment main handed back: an object with a non-empty id. */
export function validAttachment(value: unknown): value is ThreadAttachment {
  return Boolean(value && typeof value === 'object' && typeof (value as ThreadAttachment).id === 'string' && (value as ThreadAttachment).id)
}

/**
 * The open conversations' attachments, element chips and context chips go, and a draft that is not text; the
 * person's text drafts stay (a failed attachment never takes them). Other conversations keep their valid attachments.
 */
export function recoverComposer(): void {
  useThreadStore.setState(state => {
    const open = new Set([state.snapshot?.thread.id, state.selectedId, state.secondaryId].filter((id): id is string => Boolean(id)))
    const keep = <T>(record: Record<string, T[]>, valid: (value: T) => boolean): Record<string, T[]> =>
      Object.fromEntries(Object.entries(record).map(([id, values]) => [id, open.has(id) || !Array.isArray(values) ? [] : values.filter(valid)]))
    return {
      attachments: keep(state.attachments, validAttachment),
      previewElements: keep(state.previewElements, value => Boolean(value && typeof value === 'object')),
      contextItems: keep(state.contextItems, value => Boolean(value && typeof value === 'object')),
      drafts: Object.fromEntries(Object.entries(state.drafts).filter(([, text]) => typeof text === 'string'))
    }
  })
}

if (typeof window !== 'undefined') window.addEventListener(CONVERSATIONS_RESET, recoverComposer)
