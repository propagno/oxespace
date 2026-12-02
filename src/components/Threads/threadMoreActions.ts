import { i18n } from '../../i18n'
import type { ThreadProvider } from '../../../shared/types/thread'

/** What a conversation's status actions ask of the view (NowLine's buttons; More actions' Open pull request). */
export type NowLineAction = 'deny' | 'allow' | 'see-impact' | 'answer' | 'stop' | 'retry' | 'open-pr'

export type ThreadMoreActionId =
  | 'rename'
  | 'pin'
  | 'delegate'
  | 'mcp'
  | 'text-size'
  | 'show-every-tool-call'
  | 'details'
  | 'fork'
  | 'export'
  | 'archive'
  | 'delete'

const ACTION_KEYS: ReadonlyArray<readonly [ThreadMoreActionId, string]> = [
  ['rename', 'thread:moreActions.rename'],
  ['pin', 'thread:moreActions.pin'],
  ['delegate', 'thread:moreActions.delegate'],
  ['mcp', 'thread:moreActions.mcp'],
  ['text-size', 'thread:header.textSize'],
  ['show-every-tool-call', 'thread:moreActions.showEveryToolCall'],
  ['details', 'thread:moreActions.details'],
  ['fork', 'thread:moreActions.fork'],
  ['export', 'thread:moreActions.export'],
  ['archive', 'thread:moreActions.archive'],
  ['delete', 'thread:moreActions.delete']
]

export const THREAD_MORE_ACTIONS: ReadonlyArray<{ id: string; label: string }> = ACTION_KEYS.map(([id, key]) => ({
  id,
  get label(): string {
    return i18n.t(key as never)
  }
}))

/**
 * The ⋯ menu in the four groups of BRD-21 (OXE-167): conversation, reading, elsewhere ("Abrir no OxeCode" first,
 * Archive reversible at the end), destructive (Delete alone).
 * Open pull request sits in the third group only when the conversation's pull request has a URL (OXE-388): the PR bar
 * shows an open one only, so a merged or closed one opens from here.
 */
export const THREAD_MORE_ACTION_GROUPS: ReadonlyArray<ReadonlyArray<ThreadMoreActionId | 'open-in-code' | 'open-pull-request'>> = [
  ['rename', 'pin', 'delegate', 'mcp'],
  ['text-size', 'show-every-tool-call', 'details'],
  ['open-in-code', 'fork', 'export', 'open-pull-request', 'archive'],
  ['delete']
]

const OPEN_IN_CODE_EVENT = 'oxe:thread-open-in-code'

/** Folder plus optional conversation session context to reopen directly in OxeCode. */
export interface OpenThreadInCodeRequest {
  path: string
  provider?: ThreadProvider
  nativeSessionId?: string | null
  title?: string | null
}

export type OpenThreadInCodeTarget = string | OpenThreadInCodeRequest

export function normalizeOpenThreadInCodeTarget(target: unknown): OpenThreadInCodeRequest | null {
  if (typeof target === 'string') {
    const trimmed = target.trim()
    return trimmed ? { path: trimmed } : null
  }
  if (!target || typeof target !== 'object') return null
  const candidate = target as Partial<OpenThreadInCodeRequest>
  if (typeof candidate.path !== 'string' || !candidate.path.trim()) return null
  return {
    path: candidate.path.trim(),
    provider: candidate.provider,
    nativeSessionId: candidate.nativeSessionId ?? null,
    title: candidate.title ?? null
  }
}

/** Asks the app shell to open a folder (and optionally resume a conversation session) in OxeCode. */
export function requestThreadOpenInCode(target: OpenThreadInCodeTarget): void {
  const normalized = normalizeOpenThreadInCodeTarget(target)
  if (!normalized) return
  window.dispatchEvent(new CustomEvent<OpenThreadInCodeRequest>(OPEN_IN_CODE_EVENT, { detail: normalized }))
}

/** The app shell's side of requestThreadOpenInCode; returns the unsubscribe. */
export function onThreadOpenInCode(handler: (target: OpenThreadInCodeRequest) => void): () => void {
  const listener = (event: Event): void => {
    const normalized = normalizeOpenThreadInCodeTarget((event as CustomEvent<unknown>).detail)
    if (normalized) handler(normalized)
  }
  window.addEventListener(OPEN_IN_CODE_EVENT, listener)
  return () => window.removeEventListener(OPEN_IN_CODE_EVENT, listener)
}
