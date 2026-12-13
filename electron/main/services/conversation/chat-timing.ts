import { channel } from 'node:diagnostics_channel'

// Process-local diagnostics only. No prompts, responses, paths or provider credentials.
const timing = channel('oxespace.chat.timing')
const launches = channel('oxespace.chat.launch')
let trace = 0
export type ChatStage = 'received' | 'saved' | 'prepared' | 'persisted' | 'ready' | 'connected' |
  'initializing' | 'initialized' | 'session' | 'turnRequest' | 'delta' | 'dispatch' |
  'checked' | 'briefed' | 'baseline' | 'reused' | 'gitStart' | 'gitRead'

export function markChat(stage: ChatStage): void {
  if (timing.hasSubscribers) timing.publish(stage)
}

type LaunchStage = Extract<ChatStage, 'prepared' | 'persisted' | 'checked' | 'briefed' | 'baseline' | 'ready' | 'connected'>
type Outcome = 'acknowledged' | 'failed' | 'cancelled'

/** One closure per observed launch, no retained thread map or provider identifiers. */
export function observeLaunch(): (stage: LaunchStage | Outcome) => void {
  if (!launches.hasSubscribers) return legacyMark
  const id = ++trace, started = performance.now()
  let sequence = 0, closed = false
  return stage => {
    legacyMark(stage)
    if (closed) return
    closed = isOutcome(stage)
    launches.publish({ id, sequence: ++sequence, stage, elapsedMs: performance.now() - started })
  }
}

function isOutcome(stage: LaunchStage | Outcome): stage is Outcome {
  return stage === 'acknowledged' || stage === 'failed' || stage === 'cancelled'
}

function legacyMark(stage: LaunchStage | Outcome): void {
  if (!isOutcome(stage)) markChat(stage)
}
