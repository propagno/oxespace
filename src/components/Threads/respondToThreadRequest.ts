import type { ThreadRequest, ThreadRequestResponse } from '../../../shared/types/thread'
import { formatMainMessage } from '../../i18n/mainMessage'

/** Bind a decision to the request the user saw. A refusal stops a batch and never retries by bare ID. */
export async function respondToThreadRequest(threadId: string, request: Pick<ThreadRequest, 'id' | 'generation'>, response: ThreadRequestResponse): Promise<void> {
  const api = window.oxe?.thread
  // Older bridges lack the generation-aware endpoint.
  if (!api?.respondPending) {
    if (api?.respond) return api.respond(threadId, request.id, response)
    throw new Error('Thread response API unavailable')
  }
  const result = await api.respondPending({ threadId, requestId: request.id, generation: request.generation, response })
  if (!result.ok) throw new Error(formatMainMessage(result.message))
}
