import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { basename } from 'node:path'
import { noteCliVersion } from './diagnostics/facts'
import { checkpointFailures } from './conversation/checkpoint-failure'
import { JsonlRing } from './diagnostics/jsonl-ring'

const FILE_BYTES = 512 * 1024
const RETENTION_MS = 7 * 86400_000
const WINDOW_MS = 60_000
// Only these scalar fields can reach disk. Never pass arguments, output or error messages.
export interface RuntimeDetail {
  queueMs?: number; budgetMiB?: number; frames?: number; privateFrames?: number
  peakPrivateMiB?: number; peakBatchMiB?: number; minFreeMiB?: number
  exitToCloseMs?: number; stopToExitMs?: number
  pid?: number; parentPid?: number; exitCode?: number; durationMs?: number; generation?: number
  thread?: string; turn?: string; task?: string; pane?: string; executable?: string
  state?: string; kind?: string; phase?: string; loopIdleMs?: number
  version?: string
}
const states = new Set([...checkpointFailures, 'fit', 'wait', 'quiet', 'running', 'started', 'completed', 'failed', 'interrupted', 'closed', 'unknown', 'cancelled', 'pending', 'approval', 'crashed', 'killed', 'oom', 'launch-failed', 'clean-exit', 'abnormal-exit', 'integrity-failure'])
const kinds = new Set(['build', 'typecheck', 'test', 'checkpoint-begin', 'checkpoint-finalize', 'code', 'thread', 'agent', 'GPU', 'Utility', 'Renderer', 'Browser'])
/** Startup phases timed by startup-timing.ts; anything else is dropped rather than written. */
const workspacePhases = [
  'workspace-imports', 'workspace-source-control', 'workspace-background', 'workspace-pod',
  'workspace-query', 'workspace-thread-import', 'workspace-thread-register', 'workspace-skills-mcp',
  'workspace-panes', 'workspace-schedules', 'workspace-remote', 'workspace-tools',
  'workspace-delegation', 'workspace-channels'
] as const
export type WorkspacePhase = typeof workspacePhases[number]
export const STARTUP_PHASES = [
  'main-entry', 'main-setup', 'instance-lock', 'diagnostics-setup', 'ready-wait',
  'app-ready', 'ipc-handlers', 'database', 'core-imports', 'service-imports', 'core-services', 'pty-host', 'workspace-services', 'media-imports',
  'thread-runtime-import', 'thread-manager-create',
  ...workspacePhases, 'mcp-audit', 'window-visible', 'window-create', 'ready-to-show', 'interactive', 'deferred-init',
  'user-skills', 'mcp-prime', 'mcp-start'
] as const
const phases = new Set<string>(STARTUP_PHASES)
export function diagnosticId(value: string): string { return createHash('sha256').update(value).digest('hex').slice(0, 16) }
function safeDetail(input: RuntimeDetail, event: RuntimeEvent): Record<string, string | number> {
  const result: Record<string, string | number> = {}
  if (event === 'build-admission') {
    for (const key of ['queueMs', 'budgetMiB', 'frames', 'privateFrames', 'peakPrivateMiB', 'peakBatchMiB', 'minFreeMiB'] as const) {
      const n = input[key]
      if (n !== undefined && Number.isSafeInteger(n) && n >= 0) result[key] = n
    }
  }
  for (const key of ['pid', 'parentPid', 'exitCode', 'durationMs', 'generation'] as const) {
    const value = input[key]
    if (typeof value === 'number' && Number.isFinite(value)) result[key] = Math.trunc(value)
  }
  if (event === 'process-exit') {
    for (const key of ['exitToCloseMs', 'stopToExitMs'] as const) {
      const ms = input[key]
      if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) result[key] = Math.round(ms)
    }
  }
  for (const key of ['thread', 'turn', 'task', 'pane'] as const) if (input[key]) result[key] = diagnosticId(input[key]!)
  if (input.executable) {
    let executable = input.executable
    try { executable = fs.realpathSync(executable) } catch { /* failed launches may not resolve */ }
    const normalized = executable.replace(/\\/g, '/')
    let name = basename(normalized).toLowerCase().replace(/\.(exe|cmd|ps1)$/, '')
    if (/\/claude\/versions\/\d+\.\d+\.\d+$/.test(normalized)) { result.executableVersion = name; name = 'claude'; noteCliVersion('claude', String(result.executableVersion)) }
    result.executable = ['claude', 'claude-desktop', 'codex', 'node', 'electron', 'oxespace', 'bash', 'zsh', 'sh', 'pwsh', 'powershell', 'cmd'].includes(name) ? name : 'custom'
    result.executableId = diagnosticId(executable)
  }
  if (input.state) result.state = states.has(input.state) ? input.state : 'unknown'
  if (input.kind) result.kind = kinds.has(input.kind) ? input.kind : 'agent'
  if (input.phase && phases.has(input.phase)) {
    result.phase = input.phase
    const idle = input.loopIdleMs
    if (input.phase.startsWith('workspace-') && typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) &&
      typeof idle === 'number' && Number.isFinite(idle) && idle >= 0 && idle <= input.durationMs) {
      result.loopIdleMs = Math.trunc(idle)
    }
  }
  if (input.version && /^\d[\da-zA-Z.+-]{0,40}$/.test(input.version)) result.version = input.version
  return result
}

export type RuntimeEvent = 'browser-mcp-reload' | 'build-admission' | 'turn-progress' | 'app-start' | 'app-stop' | 'process-start' | 'process-exit' | 'process-error' | 'process-stop' | 'child-gone' | 'renderer-gone' | 'turn-submit' | 'event-rejected' | 'turn-accepted' | 'completed' | 'continuation-started' | 'connection-closed' | 'tool' | 'subagent' | 'approval' | 'request' | 'request-resolved' | 'approval-resolved' | 'turn-interrupt' | 'thread-suspend' | 'checkpoint-failed' | 'startup-phase' | 'first-answer' | 'model-switch'

/** Small local flight recorder: bounded files, rate, deduplication and memory; no console output. */
export class RuntimeDiagnostics {
  private readonly run = randomUUID()
  private windowStart: number
  private readonly repeated = new Map<string, { count: number; lastAt: number }>()
  private dropped = 0
  private readonly ring: JsonlRing
  /** `async` (the app): lines are queued and written off the main loop (OXE-548); `sync`: each line at once. */
  constructor(directory: string, private readonly now = Date.now, fileBytes = FILE_BYTES, mode: 'async' | 'sync' = 'sync') {
    this.windowStart = now()
    this.ring = new JsonlRing({ directory, prefix: 'runtime', fileBytes, retentionMs: RETENTION_MS, now, fs, mode })
  }
  private get disabled(): boolean { return this.ring.disabled }
  record(event: RuntimeEvent, detail: RuntimeDetail = {}): void {
    if (this.disabled) return
    if (this.now() - this.windowStart >= WINDOW_MS) this.flush()
    const fields = safeDetail(detail, event), key = JSON.stringify([event, fields])
    const prior = this.repeated.get(key)
    if (prior) { prior.count++; prior.lastAt = this.now(); return }
    if (this.repeated.size >= 120) { this.dropped++; return }
    this.repeated.set(key, { count: 1, lastAt: this.now() })
    this.write({ at: this.now(), run: this.run, event, ...fields })
  }
  flush(prune = true): void {
    for (const [key, item] of this.repeated) if (item.count > 1) {
      const [event, fields] = JSON.parse(key)
      this.write({ at: this.now(), run: this.run, event, ...fields, repeats: item.count - 1, lastAt: item.lastAt })
    }
    if (this.dropped) this.write({ at: this.now(), run: this.run, event: 'rate-limited', count: this.dropped })
    this.repeated.clear(); this.dropped = 0; this.windowStart = this.now()
    if (prune) this.ring.maintain()
  }
  private write(value: object): void {
    if (this.disabled) return
    this.ring.append(JSON.stringify(value) + '\n') // ENOSPC never causes a logging loop or fails agent work (the ring disables itself).
  }
  export(): string {
    this.flush()
    const text = this.ring.read()
    return text === null ? '(runtime diagnostics unavailable)' : text || '(no runtime events)'
  }
  /** On quit: the last window, then what is still queued, written now. */
  close(): void { this.flush(false); this.ring.close() }
  /** Resolves when every queued line is on disk. */
  idle(): Promise<void> { return this.ring.idle() }
  get available(): boolean { return !this.disabled }
}

let recorder: RuntimeDiagnostics | undefined
let timer: ReturnType<typeof setInterval> | undefined
export function startRuntimeDiagnostics(directory: string, version?: string): void {
  if (recorder) return
  recorder = new RuntimeDiagnostics(directory, Date.now, FILE_BYTES, 'async')
  recorder.record('app-start', { pid: process.pid, parentPid: process.ppid, version })
  timer = setInterval(() => recorder?.flush(), WINDOW_MS); timer.unref()
}
export function recordRuntime(event: RuntimeEvent, detail: RuntimeDetail = {}): void { recorder?.record(event, detail) }
/**
 * The renderer's local "time to first answer": only a whole duration (capped at 30 days) and where the answer came
 * from reach the log. Anything else in the input is ignored. Nothing leaves this computer.
 */
export function firstAnswerDetail(input: unknown): RuntimeDetail | null {
  const value = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const durationMs = value.durationMs
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0 || durationMs > 30 * 86400_000) return null
  if (value.kind !== 'thread' && value.kind !== 'code') return null
  return { durationMs: Math.trunc(durationMs), kind: value.kind }
}
export function recordFirstAnswer(input: unknown): void {
  const detail = firstAnswerDetail(input)
  if (detail) recordRuntime('first-answer', detail)
}
export function exportRuntimeDiagnostics(): string { return recorder?.export() ?? '(runtime diagnostics unavailable)' }
export function runtimeDiagnosticsAvailable(): boolean { return recorder?.available ?? false }
export function stopRuntimeDiagnostics(): void { clearInterval(timer); recorder?.record('app-stop'); recorder?.close() }
