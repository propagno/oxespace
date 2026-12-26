import type { ConversationThread } from './types/thread'

/** A batch is scoped to the conversation the person reviewed. No secrets cross the bridge. */
export function reviewRecipient(thread: ConversationThread): string {
  return JSON.stringify([thread.id, thread.workspaceId, thread.rootPath, thread.provider, thread.accountId,
    thread.nativeSessionId, thread.generation ?? 1, thread.configurationRevision ?? 0])
}

export interface ThreadReviewRequest { batchId: string; recipient: string; checkOnly: boolean }
export type ReviewReceipt = 'acknowledged' | 'unknown' | 'refused'
