import { channel } from 'node:diagnostics_channel'

// Process-local diagnostics only. No prompts, responses, paths or provider credentials.
const timing = channel('oxespace.chat.timing')
export type ChatStage = 'received' | 'saved' | 'prepared' | 'persisted' | 'ready' | 'connected' |
  'initializing' | 'initialized' | 'session' | 'turnRequest' | 'delta' | 'dispatch' |
  'checked' | 'briefed' | 'baseline' | 'reused' | 'gitStart' | 'gitRead'

export function markChat(stage: ChatStage): void {
  if (timing.hasSubscribers) timing.publish(stage)
}
