import type { ThreadEvent } from './types/thread'

type Tool = Extract<ThreadEvent, { type: 'tool' }>

export const RECOVERY_PREFIX = 'occ:'

/** One command argument, even when provider identifiers contain spaces or delimiters. */
export function recoveryReference(tool: Tool, generation = 1): string {
  return RECOVERY_PREFIX + encodeURIComponent(JSON.stringify([
    generation, tool.turnId, tool.agentId, tool.id, tool.attempt ?? 1
  ]))
}
