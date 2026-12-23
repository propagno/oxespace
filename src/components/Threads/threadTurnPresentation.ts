import type { ThreadEvent } from '../../../shared/types/thread'

/** An action that failed: the provider said so, or its command exited non-zero (OXE-529, the VS Code rule). */
export function failedTool(event: Extract<ThreadEvent, { type: 'tool' }>): boolean {
  return event.state === 'failed' || (typeof event.exitCode === 'number' && event.exitCode !== 0 && event.state !== 'running')
}

/** A provider's explicit final answer takes priority over legacy, unclassified text. */
export function answerCandidate(events: ThreadEvent[]) {
  let fallback: Extract<ThreadEvent, { type: 'message' }> | undefined
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event.type !== 'message') continue
    if (event.role === 'user' && event.phase !== 'steer') break
    if (event.role !== 'assistant') continue
    if (event.phase === 'final') return event
    if (event.phase === undefined) fallback ??= event
  }
  return fallback
}

/** Presentation facts derived from a turn, without guessing what the provider did. */
export function threadTurnPresentation(events: ThreadEvent[]) {
  const completed = [...events].reverse().find((event): event is Extract<ThreadEvent, { type: 'completed' }> => event.type === 'completed')
  const tools = events.filter((event): event is Extract<ThreadEvent, { type: 'tool' }> => event.type === 'tool')
  // A matching name, path or command is insufficient evidence of recovery.
  // Only explicit retries within the same native call and turn qualify.
  const successes = new Map<string, number>()
  const identity = (tool: typeof tools[number]) => JSON.stringify([tool.turnId, tool.agentId, tool.id, tool.name])
  let recoveredActions = 0
  for (let i = tools.length - 1; i >= 0; i--) {
    const tool = tools[i]
    if (!tool.turnId || !tool.id || !tool.attempt) continue
    const key = identity(tool)
    if (tool.state === 'completed' && !failedTool(tool)) successes.set(key, Math.max(successes.get(key) ?? 0, tool.attempt))
    else if (failedTool(tool) && (successes.get(key) ?? 0) > tool.attempt) recoveredActions++
  }
  let lastAction = -1
  for (let index = events.length - 1; index >= 0; index--) {
    if (['tool', 'subagent', 'request', 'approval'].includes(events[index].type)) { lastAction = index; break }
  }
  const finalMessage = completed?.status === 'completed'
    ? answerCandidate(events.slice(lastAction + 1))
    : undefined
  return {
    finalMessageId: finalMessage?.id,
    actionCount: tools.length,
    // Lane Q: a background task that failed is a failed action of its turn too.
    recoveredActions,
    failedActions: tools.filter(failedTool).length - recoveredActions + events.filter(event => event.type === 'subagent' && event.state === 'failed').length,
    unconfirmedActions: tools.filter(event => event.state === 'unknown').length,
    awaitingInput: events.some(event => event.type === 'request' && event.request.state === 'pending')
  }
}
