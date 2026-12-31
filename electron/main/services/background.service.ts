import { availableParallelism } from 'node:os'
import { batchKind, type BatchKind } from '../../../shared/batch-command'
import { assessBuild, buildBudget, observeBuildStart } from './build-admission'
import { recordRuntime } from './runtime-diagnostics'
import { BackgroundBuildQueue } from './background-build-queue'
import { backgroundRoots } from './diagnostics/resource-accounting'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { AppDatabase } from '../db/index'
import { killProcess } from '../utils/process-cleanup'
import { killProcessTree } from '../utils/process-tree'
import type {
  BackgroundJob,
  BackgroundJobOutputChunk,
  BackgroundJobOutputEvent,
  BackgroundJobStatus,
  BackgroundJobUpdateEvent,
  StartBackgroundJobInput
} from '../../../shared/types/background'

interface JobRow {
  id: string
  workspace_id: string
  label: string
  command: string
  cwd: string
  status: BackgroundJobStatus
  exit_code: number | null
  started_at: number
  finished_at: number | null
}

interface RuntimeJob {
  job: BackgroundJob
  batch?: BatchKind
  budget?: number
  persisted: boolean
  process: ChildProcessWithoutNullStreams | null
  /** Ring buffer of the last N lines of stdout/stderr. */
  ringBuffer: string[]
  ringBufferBytes: number
  /** Total lines emitted (monotonic), used for sequence numbers. */
  totalLines: number
  /** Total characters emitted across the job's lifetime (line + newline). */
  totalChars: number
  /** Characters evicted from the front of the ring buffer. */
  droppedChars: number
  stdoutPending: string
  stderrPending: string
  stdoutDecoder: StringDecoder
  stderrDecoder: StringDecoder
}

interface BackgroundManagerOptions {
  buildQueue?: BackgroundBuildQueue
  emitOutput?: (event: BackgroundJobOutputEvent) => void
  emitUpdate?: (event: BackgroundJobUpdateEvent) => void
}

const RING_BUFFER_LIMIT = 1000
const RING_BUFFER_BYTES_LIMIT = 1024 * 1024
const FINISHED_RUNTIME_LIMIT = 50
// Per-line cap: a single line (e.g. a base64/binary dump with no newline) could
// be megabytes, blowing up the ring buffer's memory and the IPC payload. Truncate
// at ingestion; the ring-buffer LINE COUNT cap doesn't bound per-line length.
const MAX_LINE_LENGTH = 8 * 1024

/**
 * Runs commands in the background, decoupled from any terminal pane.
 * Useful for builds, watchers, test runs, deploy scripts — anything the user
 * wants to start once and monitor passively. Output is buffered in memory
 * (last 1000 lines per job) and streamed to renderers via IPC events.
 */
export class BackgroundManager {
  private readonly builds?: BackgroundBuildQueue
  private initialized = false
  private readonly jobs = new Map<string, RuntimeJob>()
  private readonly emitOutput: (event: BackgroundJobOutputEvent) => void
  private readonly emitQueueChange?: BackgroundManagerOptions['emitUpdate']
  private readonly emitUpdate: (event: BackgroundJobUpdateEvent) => void
  private readonly jobListeners = new Set<(job: BackgroundJob) => void>()

  /** Observe lifecycle only. Output, process handles and launch parameters never enter the ledger. */
  onJobUpdate(listener: (job: BackgroundJob) => void): () => void {
    this.jobListeners.add(listener)
    return () => { this.jobListeners.delete(listener) }
  }

  constructor(private readonly db: AppDatabase, options: BackgroundManagerOptions = {}) {
    this.builds = options.buildQueue ?? (process.env.OXESPACE_SERIAL_BUILDS === '1' ? new BackgroundBuildQueue() : undefined)
    this.emitOutput = options.emitOutput ?? (() => undefined)
    // A wait reason is presentation metadata, not a second pending lifecycle event.
    this.emitQueueChange = options.emitUpdate
    this.emitUpdate = event => {
      for (const listener of this.jobListeners) {
        try { listener(event.job) } catch { /* observation must never interfere with the process */ }
      }
      options.emitUpdate?.(event)
    }
    // Orphan cleanup is deferred to init() so the UPDATE doesn't run on the
    // critical boot path. background:list shows the prior state for a beat —
    // cosmetic and acceptable.
  }

  /** Deferred from the constructor: mark jobs left 'pending'/'running' by a
   *  previous run as failed. Called from the deferred startup hook. */
  init(): void {
    if (this.initialized) return
    this.markOrphansAsFailed()
    this.initialized = true
  }

  private resolveWorkspaceScope(workspaceId: string): {
    rootPath: string | null
    persistedWorkspaceId: string | null
    workspaceIds: string[]
  } {
    const normalize = (value: string): string => canonicalPath(value)
    if (workspaceId.startsWith('thread:')) {
      const projectId = workspaceId.slice('thread:'.length)
      let primaryRoot: string | null = null
      const projectRoots = new Set<string>()
      try {
        const project = this.db.prepare('SELECT root_path FROM thread_projects WHERE id = ?').get(projectId) as { root_path: string } | undefined
        if (project?.root_path) {
          primaryRoot = project.root_path
          projectRoots.add(normalize(project.root_path))
        }
        const contexts = this.db.prepare('SELECT root_path FROM thread_project_contexts WHERE project_id = ?').all(projectId) as Array<{ root_path: string }>
        for (const ctx of contexts) {
          if (ctx.root_path) {
            if (!primaryRoot) primaryRoot = ctx.root_path
            projectRoots.add(normalize(ctx.root_path))
          }
        }
      } catch {
        /* thread_projects may not exist in minimal unit schemas */
      }
      const matchedWorkspaceIds: string[] = []
      if (projectRoots.size > 0) {
        try {
          const allWorkspaces = this.db.prepare('SELECT id, root_path FROM workspaces').all() as Array<{ id: string; root_path: string }>
          for (const ws of allWorkspaces) {
            if (ws.root_path && projectRoots.has(normalize(ws.root_path))) {
              matchedWorkspaceIds.push(ws.id)
            }
          }
        } catch {
          /* ignore */
        }
      }
      const workspaceIds = [...new Set([workspaceId, ...matchedWorkspaceIds])]
      return {
        rootPath: primaryRoot,
        persistedWorkspaceId: matchedWorkspaceIds[0] ?? null,
        workspaceIds
      }
    }

    const ws = this.db.prepare('SELECT root_path FROM workspaces WHERE id = ?').get(workspaceId) as { root_path: string } | undefined
    if (!ws) {
      return { rootPath: null, persistedWorkspaceId: null, workspaceIds: [workspaceId] }
    }
    const wsCanon = normalize(ws.root_path)
    const matchedThreadIds: string[] = []
    try {
      const projects = this.db.prepare('SELECT id, root_path FROM thread_projects').all() as Array<{ id: string; root_path: string }>
      for (const project of projects) {
        if (project.root_path && normalize(project.root_path) === wsCanon) {
          matchedThreadIds.push(`thread:${project.id}`)
        }
      }
      const contexts = this.db.prepare('SELECT project_id, root_path FROM thread_project_contexts').all() as Array<{ project_id: string; root_path: string }>
      for (const ctx of contexts) {
        if (ctx.root_path && normalize(ctx.root_path) === wsCanon) {
          matchedThreadIds.push(`thread:${ctx.project_id}`)
        }
      }
    } catch {
      /* thread_projects may not exist in minimal unit schemas */
    }
    return {
      rootPath: ws.root_path,
      persistedWorkspaceId: workspaceId,
      workspaceIds: [...new Set([workspaceId, ...matchedThreadIds])]
    }
  }

  /** An unknown startup state must take the ordinary per-workspace lookup.
   * This includes active non-persisted jobs and jobs outside the history cap. */
  idleForClose(): boolean {
    if (!this.initialized) return false
    for (const runtime of this.jobs.values()) {
      if (runtime.job.status === 'running' || runtime.job.status === 'pending') return false
    }
    return true
  }

  list(workspaceId: string): BackgroundJob[] {
    const scope = this.resolveWorkspaceScope(workspaceId)
    const placeholders = scope.workspaceIds.map(() => '?').join(', ')
    const rows = this.db
      .prepare(`SELECT * FROM background_jobs WHERE workspace_id IN (${placeholders}) ORDER BY started_at DESC LIMIT 50`)
      .all(...scope.workspaceIds) as JobRow[]
    const mapped = rows.map(row => {
      const job = mapJobRow(row)
      const reason = this.jobs.get(row.id)?.job.queueReason
      if (job.status === 'pending' && reason) job.queueReason = reason
      return job
    })
    const seenIds = new Set(mapped.map(job => job.id))
    const scopeSet = new Set(scope.workspaceIds)
    for (const runtime of this.jobs.values()) {
      if (!runtime.persisted && scopeSet.has(runtime.job.workspaceId) && !seenIds.has(runtime.job.id)) {
        mapped.push(runtime.job)
      }
    }
    mapped.sort((a, b) => b.startedAtMs - a.startedAtMs)
    return mapped.slice(0, 50)
  }

  getOutput(jobId: string): BackgroundJobOutputChunk {
    const runtime = this.jobs.get(jobId)
    if (!runtime) return { jobId, startSequence: 0, lines: [], startCharOffset: 0, totalChars: 0 }
    return {
      jobId,
      startSequence: Math.max(0, runtime.totalLines - runtime.ringBuffer.length),
      lines: [...runtime.ringBuffer],
      startCharOffset: runtime.droppedChars,
      totalChars: runtime.totalChars
    }
  }

  start(input: StartBackgroundJobInput, reviewed?: { root: string; cwd: string }): BackgroundJob {
    if (this.closing) throw new Error('Background jobs are shutting down')
    if (input.confirmed !== true) {
      throw new Error('Background jobs require explicit user confirmation.')
    }
    const id = randomUUID()
    const scope = this.resolveWorkspaceScope(input.workspaceId)
    if (!scope.rootPath) throw new Error(`Workspace ${input.workspaceId} not found`)
    const workspaceRoot = resolve(scope.rootPath)
    const requestedPaneRoot = input.paneRootPath ? resolve(input.paneRootPath) : null
    const cwd = requestedPaneRoot && existsSync(requestedPaneRoot) && isInsideOrEqual(requestedPaneRoot, workspaceRoot)
      ? requestedPaneRoot
      : workspaceRoot
    // A chat worktree can be outside the project. Never substitute another
    // directory for the one displayed next to the Run button.
    if (input.workspaceId.startsWith('thread:') && requestedPaneRoot && requestedPaneRoot !== cwd) {
      throw new Error('The selected conversation directory is unavailable for this background job.')
    }
    // A reviewed command must never silently fall back to a different working directory.
    if (reviewed && (realpathSync.native(workspaceRoot) !== reviewed.root || realpathSync.native(cwd) !== reviewed.cwd)) {
      throw new Error('The approved workspace or working directory has changed.')
    }
    const label = input.label?.trim() || deriveLabel(input.command)
    const startedAt = Date.now()
    const persisted = scope.persistedWorkspaceId !== null
    const storedWorkspaceId = scope.persistedWorkspaceId ?? input.workspaceId

    // An early /bg may beat the deferred init hook. Reconcile before inserting
    // this session's first job so the hook cannot fail a live reservation.
    this.init()
    const batch = !reviewed && input.allowQueue === true && !input.workspaceId.startsWith('thread:')
      ? batchKind(input.command) : undefined
    const queue = batch ? this.builds : undefined
    const mode = process.env.OXESPACE_BUILD_ADMISSION
    const pilot = mode === 'pilot' || mode === 'adaptive'
    const budget = batch && ((queue && pilot) || mode === 'observe') ? buildBudget(batch) : undefined
    if (queue && (resolve(input.workspaceRootPath) !== workspaceRoot || (requestedPaneRoot && requestedPaneRoot !== cwd))) {
      throw new Error('Workspace or working directory changed before queueing.')
    }
    const checkLocation = queue ? this.buildLocation(storedWorkspaceId, workspaceRoot, cwd) : undefined
    queue?.checkCapacity()
    if (persisted) {
      this.db
        .prepare('INSERT INTO background_jobs (id, workspace_id, label, command, cwd, status, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, storedWorkspaceId, label, input.command, cwd, 'pending', startedAt)
    }

    const job: BackgroundJob = {
      id,
      workspaceId: storedWorkspaceId,
      label,
      command: input.command,
      cwd,
      status: 'pending',
      exitCode: null,
      startedAtMs: startedAt,
      finishedAtMs: null
    }

    const runtime: RuntimeJob = {
      job,
      batch,
      budget,
      persisted,
      process: null,
      ringBuffer: [],
      ringBufferBytes: 0,
      totalLines: 0,
      totalChars: 0,
      droppedChars: 0,
      stdoutPending: '',
      stderrPending: '',
      stdoutDecoder: new StringDecoder('utf8'),
      stderrDecoder: new StringDecoder('utf8')
    }
    this.jobs.set(id, runtime)
    if (queue && checkLocation) {
      const fail = (): void => {
        this.transitionJob(id, 'failed', null)
        this.pruneFinishedRuntimes()
      }
      queue.enqueue({
        id, workspaceId: storedWorkspaceId, expire: fail,
        parallelRoot: mode === 'adaptive' && budget && availableParallelism() >= 4 ? checkLocation.root : undefined,
        fits: budget ? () => assessBuild(budget) === 'fit' : undefined,
        waiting: !pilot ? undefined : reason => {
          if (runtime.job.status !== 'pending' || runtime.job.queueReason === reason) return
          runtime.job = { ...runtime.job, queueReason: reason }
          this.emitQueueChange?.({ job: runtime.job })
        },
        launch: () => {
          try {
            if (this.closing || !checkLocation.valid()) throw new Error('Build context changed')
            this.launch(runtime)
          } catch {
            queue.release(id)
            fail()
          }
        }
      })
      this.emitUpdate({ job })
    } else {
      try {
        this.launch(runtime)
      } catch (err) {
        this.transitionJob(id, 'failed', null)
        this.pruneFinishedRuntimes()
        throw new Error(`Could not start background job: ${err instanceof Error ? err.message : String(err)}`, { cause: err })
      }
    }
    return runtime.job
  }

  private buildLocation(workspaceId: string, root: string, cwd: string) {
    const originalRoot = realpathSync(root)
    const originalCwd = realpathSync(cwd)
    const path = relative(originalRoot, originalCwd)
    if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) {
      throw new Error('Queued build directory is outside the workspace.')
    }
    const valid = (): boolean => {
      const row = this.db.prepare('SELECT root_path, access_ceiling FROM workspaces WHERE id = ?')
        .get(workspaceId) as { root_path: string; access_ceiling: string | null } | undefined
      return !!row && (row.access_ceiling ?? 'full-access') === 'full-access' &&
        resolve(row.root_path) === root && realpathSync(root) === originalRoot && realpathSync(cwd) === originalCwd
    }
    if (!valid()) throw new Error('Workspace unavailable for queued builds.')
    return { root: originalRoot, valid }
  }

  private launch(runtime: RuntimeJob): void {
    const { job } = runtime
    const { id, cwd } = job
    const observe = runtime.batch && process.env.OXESPACE_BUILD_ADMISSION === 'observe'
    const { budget } = runtime
    if (observe) {
      try {
        recordRuntime('build-admission', { task: id, kind: runtime.batch, state: assessBuild(budget) })
      } catch { /* A diagnostic failure must not change execution. */ }
    }
    const child = spawn(job.command, [], { cwd, shell: true, windowsHide: true })
    runtime.process = child
    const queueMs = Math.max(0, Date.now() - job.startedAtMs)
    const releaseObservation = budget ? observeBuildStart(id, budget) : undefined
    child.once('close', () => {
      const metrics = releaseObservation?.()
      runtime.process = null
      this.builds?.release(id)
      if (metrics) {
        try {
          recordRuntime('build-admission', { task: id, kind: runtime.batch, state: 'closed', queueMs, ...metrics })
        } catch { /* Diagnostics never affect the lifecycle. */ }
      }
    })
    const pid = child.pid
    if (pid) {
      backgroundRoots.set(pid, { kind: 'job', rootPid: pid, jobId: id, workspaceId: job.workspaceId })
      const release = (): void => {
        if (backgroundRoots.get(pid)?.jobId === id) backgroundRoots.delete(pid)
      }
      child.once('exit', release)
      child.once('close', release)
    }

    this.transitionJob(id, 'running', null)

    const emitLine = (rawLine: string): void => {
      if (!rawLine) return
      const line = rawLine.length > MAX_LINE_LENGTH
        ? rawLine.slice(0, MAX_LINE_LENGTH) + ' … (linha truncada)'
        : rawLine
      runtime.totalLines += 1
      runtime.totalChars += line.length + 1
      runtime.ringBuffer.push(line)
      runtime.ringBufferBytes += Buffer.byteLength(line, 'utf8')
      while (runtime.ringBuffer.length > RING_BUFFER_LIMIT || runtime.ringBufferBytes > RING_BUFFER_BYTES_LIMIT) {
        const evicted = runtime.ringBuffer.shift()!
        runtime.ringBufferBytes -= Buffer.byteLength(evicted, 'utf8')
        runtime.droppedChars += evicted.length + 1
      }
      this.emitOutput({ jobId: id, data: line, sequence: runtime.totalLines })
    }
    const handleText = (stream: 'stdoutPending' | 'stderrPending', text: string): void => {
      const parts = (runtime[stream] + text).split('\n')
      runtime[stream] = parts.pop()!.slice(0, MAX_LINE_LENGTH + 1)
      for (const part of parts) emitLine(part.endsWith('\r') ? part.slice(0, -1) : part)
    }

    child.stdout.on('data', (chunk: Buffer) => handleText('stdoutPending', runtime.stdoutDecoder.write(chunk)))
    child.stderr.on('data', (chunk: Buffer) => handleText('stderrPending', runtime.stderrDecoder.write(chunk)))
    child.on('error', (err) => {
      if (runtime.job.status === 'killed') return
      const errLine = `[error] ${err.message}`
      emitLine(errLine)
      this.transitionJob(id, 'failed', null)
    })
    child.on('close', (code) => {
      handleText('stdoutPending', runtime.stdoutDecoder.end())
      handleText('stderrPending', runtime.stderrDecoder.end())
      emitLine(runtime.stdoutPending)
      emitLine(runtime.stderrPending)
      runtime.stdoutPending = ''
      runtime.stderrPending = ''
      if (runtime.job.status === 'killed' || runtime.job.status === 'failed') {
        this.pruneFinishedRuntimes()
        return
      }
      const status: BackgroundJobStatus = code === 0 ? 'exited' : code === null ? 'killed' : 'failed'
      this.transitionJob(id, status, code)
      this.pruneFinishedRuntimes()
    })
  }

  stop(jobId: string): void {
    const runtime = this.jobs.get(jobId)
    if (runtime?.job.status === 'pending') {
      this.builds?.cancel(jobId)
      this.transitionJob(jobId, 'killed', null)
      this.pruneFinishedRuntimes()
      return
    }
    if (!runtime?.process || runtime.job.status !== 'running') return
    // A job runs through a shell (`npm run dev`): end what it started too, then the shell itself (BE-M-08).
    // Only a live child: a pid that already exited may belong to someone else by now.
    const child = runtime.process
    if (child.exitCode === null && child.signalCode === null) void killProcessTree(child.pid).finally(() => killProcess(child))
    this.transitionJob(jobId, 'killed', null)
  }

  /**
   * Removes a non-running job from history. Refuses to remove a job that is
   * still running — the caller must `stop()` it first. Deletes the DB row and
   * the in-memory runtime. The renderer drops the row by re-reading list().
   */
  remove(jobId: string): void {
    const runtime = this.jobs.get(jobId)
    const status = runtime?.job.status
    if (status === 'running' || status === 'pending') {
      throw new Error('Stop the job before removing it.')
    }
    this.jobs.delete(jobId)
    this.db.prepare('DELETE FROM background_jobs WHERE id = ?').run(jobId)
  }

  private closing = false

  shutdown(): void {
    if (this.closing) return
    this.closing = true
    this.stopAll()
  }

  stopAll(): void {
    for (const id of this.jobs.keys()) this.stop(id)
  }

  stopWorkspace(workspaceId: string): void {
    const scope = new Set(this.resolveWorkspaceScope(workspaceId).workspaceIds)
    for (const [id, runtime] of this.jobs) {
      if (scope.has(runtime.job.workspaceId)) this.stop(id)
    }
  }

  private transitionJob(id: string, status: BackgroundJobStatus, exitCode: number | null): void {
    const finishedAt = status === 'running' ? null : Date.now()
    const runtime = this.jobs.get(id)
    if (!runtime || runtime.persisted) {
      this.db
        .prepare('UPDATE background_jobs SET status = ?, exit_code = ?, finished_at = ? WHERE id = ?')
        .run(status, exitCode, finishedAt, id)
    }
    if (runtime) {
      runtime.job = { ...runtime.job, status, exitCode, finishedAtMs: finishedAt }
      delete runtime.job.queueReason
      this.emitUpdate({ job: runtime.job })
    } else {
      // Fetch fresh from DB to emit
      const row = this.db.prepare('SELECT * FROM background_jobs WHERE id = ?').get(id) as JobRow | undefined
      if (row) this.emitUpdate({ job: mapJobRow(row) })
    }
  }

  private pruneFinishedRuntimes(): void {
    const finished = [...this.jobs.entries()]
      .filter(([, runtime]) => runtime.job.status !== 'running' && runtime.job.status !== 'pending')
      .sort(([, a], [, b]) => (b.job.finishedAtMs ?? 0) - (a.job.finishedAtMs ?? 0))
    for (const [id] of finished.slice(FINISHED_RUNTIME_LIMIT)) this.jobs.delete(id)
  }

  /** On startup, mark any jobs left in 'running'/'pending' from a previous session as failed. */
  private markOrphansAsFailed(): void {
    this.db
      .prepare("UPDATE background_jobs SET status = 'failed', finished_at = ? WHERE status IN ('pending', 'running')")
      .run(Date.now())
  }
}

function canonicalPath(value: string): string {
  let resolved = resolve(value)
  try {
    if (existsSync(resolved)) resolved = realpathSync.native(resolved)
  } catch {
    /* keep resolved path when filesystem lookup fails */
  }
  const unified = resolved.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

function isInsideOrEqual(candidate: string, root: string): boolean {
  const normalizedCandidate = candidate.toLowerCase()
  const normalizedRoot = root.toLowerCase()
  return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(`${normalizedRoot}\\`) || normalizedCandidate.startsWith(`${normalizedRoot}/`)
}

function mapJobRow(row: JobRow): BackgroundJob {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    label: row.label,
    command: row.command,
    cwd: row.cwd,
    status: row.status,
    exitCode: row.exit_code,
    startedAtMs: row.started_at,
    finishedAtMs: row.finished_at
  }
}

function deriveLabel(command: string): string {
  const trimmed = command.trim()
  if (trimmed.length <= 40) return trimmed
  return `${trimmed.slice(0, 37)}…`
}
