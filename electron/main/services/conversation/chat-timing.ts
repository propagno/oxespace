import type { ThreadProvider } from '../../../../shared/types/thread'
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

// A transport callback may outlive send(). Keep just the current sample per adapter.
// No thread, workspace, model, account or message identifiers leave the process.
const turns = channel('oxespace.chat.provider')
const samples = new WeakMap<object, { id: number; provider: ThreadProvider; started: number; request?: number }>()

export function markProvider(adapter: object, stage: 'turnRequest' | 'delta'): void {
  markChat(stage)
  if (!turns.hasSubscribers) return
  const sample = samples.get(adapter)
  if (!sample) return
  if (stage === 'turnRequest') {
    sample.request ??= performance.now()
  } else if (sample.request !== undefined) {
    samples.delete(adapter)
    turns.publish({ id: sample.id, provider: sample.provider, localMs: sample.request - sample.started,
      firstDeltaMs: performance.now() - sample.request })
  }
}

export function observeLaunch(provider?: ThreadProvider): (stage: LaunchStage | Outcome, adapter?: object) => void {
  if (!launches.hasSubscribers && !turns.hasSubscribers) return legacyMark
  const id = ++trace, started = performance.now()
  let sequence = 0, closed = false
  return (stage, adapter) => {
    legacyMark(stage)
    if (closed) return
    closed = isOutcome(stage)
    if (stage === 'connected' && adapter && provider && turns.hasSubscribers) {
      samples.set(adapter, { id, provider, started })
    }
    if (launches.hasSubscribers) launches.publish({ id, ...(provider && { provider }), sequence: ++sequence, stage, elapsedMs: performance.now() - started })
  }
}

function isOutcome(stage: LaunchStage | Outcome): stage is Outcome {
  return stage === 'acknowledged' || stage === 'failed' || stage === 'cancelled'
}

function legacyMark(stage: LaunchStage | Outcome): void {
  if (!isOutcome(stage)) markChat(stage)
}
