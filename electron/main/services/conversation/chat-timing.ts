import type { ThreadProvider } from '../../../../shared/types/thread'
import { channel } from 'node:diagnostics_channel'
import { AsyncLocalStorage } from 'node:async_hooks'

// Process-local diagnostics only. No prompts, responses, paths or provider credentials.
const timing = channel('oxespace.chat.timing')
const launches = channel('oxespace.chat.launch')
let trace = 0
export type ChatStage = 'received' | 'saved' | 'prepared' | 'persisted' | 'ready' | 'connected' |
  'initializing' | 'initialized' | 'session' | 'turnRequest' | 'delta' | 'dispatch' |
  'checked' | 'briefed' | 'baseline' | 'reused' | 'gitStart' | 'gitRead'

export function markChat(stage: ChatStage): void {
  if (timing.hasSubscribers) timing.publish(stage)
  if (stage === 'initializing' || stage === 'initialized' || stage === 'session' || stage === 'reused') {
    markConnection(stage)
  }
}

type LaunchStage = Extract<ChatStage, 'prepared' | 'persisted' | 'checked' | 'briefed' | 'baseline' | 'ready' | 'connected'>
type Outcome = 'acknowledged' | 'failed' | 'cancelled'
type ConnectionStage = 'mcpPrepareStart' | 'mcpPrepareEnd' | 'managedStart' | 'managedEnd' | 'adapterStart' | 'adapterReady' |
  'factoryStart' | 'factoryEnd' | 'spawnStart' | 'spawnReturn' |
  'initializing' | 'initialized' | 'session' | 'reused' | 'sessionRequest' | 'catalogRequest' | 'catalogReply' |
  'accountStart' | 'accountResolved' | 'accountCached' | 'accountJoined' | 'accountProbe' |
  'accountSpawnStart' | 'accountSpawnReturn' | 'accountInitialized' | 'accountReply'
type Stage = LaunchStage | Outcome | ConnectionStage
type Observer = (stage: Stage, adapter?: object) => void

// A fresh adapter may launch on connect or on send. Only diagnostic sessions need
// async context to attribute overlapping startups. Retain no adapter or thread here.
let connection: AsyncLocalStorage<Observer> | undefined
export function traceConnection<T>(observe: Observer, run: () => T): T {
  if (!launches.hasSubscribers || observe === legacyMark) return run()
  connection ??= new AsyncLocalStorage<Observer>()
  return connection.run(observe, run)
}

// Keep a preflight CLI distinct from the actual adapter in traces, including
// when a second turn joins the same account check.
export function traceAccount<T>(observe: Observer, run: () => T): T {
  if (!launches.hasSubscribers || observe === legacyMark) return run()
  observe('accountStart')
  return traceConnection(stage => {
    if (stage === 'spawnStart') observe('accountSpawnStart')
    else if (stage === 'spawnReturn') observe('accountSpawnReturn')
    else if (stage.startsWith('account')) observe(stage)
  }, run)
}

export function markConnection(stage: ConnectionStage): void {
  connection?.getStore()?.(stage)
}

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

export function observeLaunch(provider?: ThreadProvider): Observer {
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

function isOutcome(stage: Stage): stage is Outcome {
  return stage === 'acknowledged' || stage === 'failed' || stage === 'cancelled'
}

function legacyMark(stage: Stage): void {
  if (timing.hasSubscribers && (stage === 'prepared' || stage === 'persisted' || stage === 'checked' ||
    stage === 'briefed' || stage === 'baseline' || stage === 'ready' || stage === 'connected')) timing.publish(stage)
}
