import {
  SCHEDULE_LIMITS,
  decideDue,
  localDayStart,
  nextRun,
  scheduleRefusal,
  type ReviewActionResult,
  type ReviewQueueSummary,
  type ReviewRunDiff,
  type Schedule,
  type ScheduleInput,
  type ScheduleRun,
  type ScheduleTokenUsage,
  type SchedulesState
} from '../../../../shared/schedule'
import type { WorktreeProvisionReport } from '../../../../shared/types/repo-config'
import type { AutomationNotifier } from './automation-notifier'
import {
  applyAutomationRunToCheckout,
  collectAutomationDiff,
  createPrForAutomationRun,
  discardAutomationWorktree,
  type AutomationWorktreeHost
} from './automation-worktree'
import type { ScheduleStore } from './schedule-store'

/** How often the clock is looked at. A run is "on time" within SCHEDULE_LATE_MS, far more than this. */
export const SCHEDULE_TICK_MS = 30_000

export interface StartRunContext {
  runId: string
  eventKey?: string | null
  signal?: AbortSignal
  onThread?: (threadId: string, worktreePath: string | null, branchName: string | null, baseSha: string | null) => void
  onWaitingApproval?: () => void
}

export interface RunCompletionResult {
  status?: 'completed' | 'failed' | 'waiting_approval'
  summaryMd?: string | null
  errorCode?: string | null
  detail?: string | null
  tokenUsage?: ScheduleTokenUsage | null
}

export interface StartRunResult {
  threadId: string
  worktreePath?: string | null
  branchName?: string | null
  baseSha?: string | null
  provisionReport?: WorktreeProvisionReport
  waitForCompletion?: Promise<RunCompletionResult>
}

export interface SchedulerDeps {
  lowHeadroom?: () => boolean
  store: ScheduleStore
  /** Opens a conversation for the schedule and sends its request; the conversation's id. Rejects with the reason. */
  start: (schedule: Schedule, context?: StartRunContext) => Promise<StartRunResult>
  /** Whether a conversation is still at work or waiting for the person: the next run of its schedule waits for it. */
  busy: (threadId: string) => Promise<boolean>
  /** Whether the project and its folder are still ones OxeChat knows; a schedule is never saved for another. */
  knownProject: (projectId: string, rootPath: string) => boolean
  /** Interrupts an actively running thread on timeout. */
  interrupt?: (threadId: string) => Promise<void>
  /** Optional worktree/PR host for Review Queue actions (`createPrFromRun`, `discardRun`). */
  worktrees?: AutomationWorktreeHost
  /** Optional native OS notification emitter for `needs_review`, `waiting_approval`, `failed`, `timed_out`. */
  notify?: AutomationNotifier
  /** When `'managed'`, enforces global `maxConcurrent` queueing and per-run timeouts even before `waitForCompletion`. */
  lifecycle?: 'legacy' | 'managed'
  /** Told after anything changed, with what happened when a run was decided. */
  changed?: (event?: { schedule: Schedule; run: ScheduleRun; reviewPendingCount?: number }) => void
  now?: () => number
}

export class ScheduleRefused extends Error {
  constructor(readonly code: string) {
    super(`Schedule refused: ${code}`)
  }
}

interface ActiveRunEntry {
  threadId?: string
  controller: AbortController
  close: () => void
}

/**
 * Decides, at each look at the clock or event trigger, which automations run, enforces global `maxConcurrent`
 * queueing and per-run timeouts, and manages the unified Review Queue lifecycle.
 */
export class Scheduler {
  private timer: ReturnType<typeof setInterval> | null = null
  private ticking: Promise<void> | null = null
  private draining = false
  private readonly activeRuns = new Map<string, ActiveRunEntry>()
  private readonly activePromises = new Set<Promise<unknown>>()
  private readonly reviewKeys = new Map<string, string>()
  private readonly deciding = new Set<string>()
  private stopped = false
  private readonly queue: ScheduleRun[] = []
  private readonly now: () => number

  constructor(private readonly deps: SchedulerDeps) {
    this.now = deps.now ?? Date.now
  }

  state(): SchedulesState {
    return {
      paused: this.deps.store.paused(),
      maxConcurrent: this.deps.store.maxConcurrent(),
      reviewPendingCount: this.deps.store.pendingReviewCount(),
      schedules: this.deps.store.list()
    }
  }

  runs(scheduleId: string): ScheduleRun[] {
    return this.deps.store.runs(scheduleId)
  }

  save(input: ScheduleInput): Schedule {
    const now = this.now()
    const refusal = scheduleRefusal(input, now)
    if (refusal) throw new ScheduleRefused(refusal)
    const existing = input.id ? this.deps.store.get(input.id) : null
    if (input.id && !existing) throw new ScheduleRefused('unknown')
    if (!existing && this.deps.store.count() >= SCHEDULE_LIMITS.count) throw new ScheduleRefused('tooMany')
    if (!this.deps.knownProject(input.projectId, input.rootPath)) throw new ScheduleRefused('project')
    // "Every N hours" counts from when it was saved unless it already had a starting point.
    const rule =
      input.rule.kind === 'hours' && existing?.rule.kind === 'hours' && existing.rule.every === input.rule.every
        ? { ...input.rule, anchor: existing.rule.anchor }
        : input.rule
    const enabled = input.enabled !== false
    const saved = this.deps.store.save({ ...input, rule, enabled }, now, enabled ? nextRun(rule, now) : null)
    this.emitChanged()
    return saved
  }

  remove(id: string): void {
    if (this.deps.store.remove(id)) this.emitChanged()
  }

  setEnabled(id: string, enabled: boolean): void {
    const schedule = this.deps.store.get(id)
    if (!schedule) throw new ScheduleRefused('unknown')
    const now = this.now()
    const next = enabled ? nextRun(schedule.rule, now) : null
    // A single time already past has nothing left to wait for; event schedules naturally have `next === null`.
    if (enabled && schedule.rule.kind !== 'event' && next === null) throw new ScheduleRefused('past')
    this.deps.store.setEnabled(id, enabled, now, next)
    this.emitChanged()
  }

  setPaused(paused: boolean): void {
    this.deps.store.setPaused(paused)
    // Coming back from a pause is like coming back from the app being closed: each schedule decides once.
    this.emitChanged()
    if (!paused) {
      void this.tick()
      void this.drainQueue()
    }
  }

  setMaxConcurrent(value: number): number {
    if (!Number.isInteger(value) || value < 1 || value > SCHEDULE_LIMITS.maxConcurrentLimit) {
      throw new ScheduleRefused('maxConcurrent')
    }
    const updated = this.deps.store.setMaxConcurrent(value)
    this.emitChanged()
    void this.drainQueue()
    return updated
  }

  /** The person's "Run now": the same run as a due one, at this moment, without touching when it is next due. */
  async runNow(id: string): Promise<ScheduleRun> {
    const schedule = this.deps.store.get(id)
    if (!schedule) throw new ScheduleRefused('unknown')
    return this.run(schedule, this.now())
  }

  /** Triggers an automation run from an event dispatcher or local CLI trigger seam. */
  async triggerEventRun(
    scheduleId: string,
    options: { eventKey?: string | null; detail?: string | null; dueAt?: number } = {}
  ): Promise<ScheduleRun> {
    const schedule = this.deps.store.get(scheduleId)
    if (!schedule) throw new ScheduleRefused('unknown')
    const dueAt = options.dueAt ?? this.now()
    if (!schedule.enabled) throw new ScheduleRefused('disabled')
    if (options.eventKey && this.deps.store.hasEventKey(scheduleId, options.eventKey)) throw new ScheduleRefused('duplicate')
    return this.run(schedule, dueAt, undefined, {
      eventKey: options.eventKey ?? null,
      detail: options.detail ?? null
    })
  }

  /** Transitions a running/started automation run to `needs_review`, `waiting_approval`, or `failed`. */
  async completeRun(runId: string, result: RunCompletionResult = {}): Promise<ScheduleRun> {
    const current = this.deps.store.getRun(runId)
    if (!current) throw new ScheduleRefused('unknown')
    const schedule = this.deps.store.get(current.scheduleId)
    if (!schedule) throw new ScheduleRefused('unknown')

    if (!['started', 'running', 'waiting_approval'].includes(current.outcome)) return current
    const status = result.status ?? 'completed'
    if (status === 'waiting_approval') {
      const updated = this.deps.store.updateRun(runId, {
        outcome: 'waiting_approval',
        detail: result.detail ?? current.detail
      })!
      this.deps.notify?.({
        kind: 'waiting_approval',
        scheduleId: schedule.id,
        runId,
        title: schedule.name,
        body: result.detail || 'Waiting for approval'
      })
      this.emitChanged(schedule, updated)
      return updated
    }

    const active = this.activeRuns.get(runId)
    if (active) {
      this.activeRuns.delete(runId)
    }

    const finishedAt = this.now()
    if (status === 'failed') {
      active?.close()
      const updated = this.deps.store.updateRun(runId, {
        outcome: 'failed',
        finishedAt,
        errorCode: result.errorCode ?? 'EXECUTION_FAILED',
        detail: result.detail ?? current.detail,
        summaryMd: result.summaryMd ?? current.summaryMd,
        tokenUsage: result.tokenUsage ?? current.tokenUsage
      })!
      this.deps.notify?.({
        kind: 'failed',
        scheduleId: schedule.id,
        runId,
        title: schedule.name,
        body: updated.detail || 'Automation failed'
      })
      this.emitChanged(schedule, updated)
      void this.drainQueue()
      return updated
    }

    let filesChanged = current.filesChanged ?? 0
    let additions = current.additions ?? 0
    let deletions = current.deletions ?? 0
    if (current.worktreePath) {
      try {
        const diff = await collectAutomationDiff(current.worktreePath, current.baseSha)
        if (diff.reviewKey) this.reviewKeys.set(runId, diff.reviewKey)
        filesChanged = diff.filesChanged
        additions = diff.additions
        deletions = diff.deletions
      } catch {
        // Keep previously recorded stats if diff collection fails.
      }
    }

    active?.close()
    if (this.stopped) return current
    const updated = this.deps.store.updateRun(runId, {
      outcome: 'needs_review',
      reviewStatus: 'pending',
      finishedAt,
      summaryMd: result.summaryMd ?? current.summaryMd,
      filesChanged,
      additions,
      deletions,
      tokenUsage: result.tokenUsage ?? current.tokenUsage
    })!

    this.deps.notify?.({
      kind: 'needs_review',
      scheduleId: schedule.id,
      runId,
      title: schedule.name,
      body: updated.summaryMd?.slice(0, 140) || `${filesChanged} file(s) changed (+${additions} / -${deletions})`
    })
    this.emitChanged(schedule, updated)
    void this.drainQueue()
    return updated
  }

  /** Lists all runs currently in `needs_review` state for the Review Queue. */
  reviewQueue(): ReviewQueueSummary {
    const items = this.deps.store.listReviewQueue()
    return { count: items.length, items }
  }

  /** Returns structured file list, stats, summary, and readable unified diff for a run. */
  async reviewDiff(runId: string): Promise<ReviewRunDiff> {
    const run = this.deps.store.getRun(runId)
    if (!run) throw new ScheduleRefused('unknown')
    const schedule = this.deps.store.get(run.scheduleId)
    if (!schedule) throw new ScheduleRefused('unknown')

    if (run.worktreePath) {
      try {
        const diff = await collectAutomationDiff(run.worktreePath, run.baseSha)
        if (diff.reviewKey) this.reviewKeys.set(runId, diff.reviewKey)
        else this.reviewKeys.delete(runId)
        return {
          runId: run.id,
          scheduleId: schedule.id,
          scheduleName: schedule.name,
          branchName: run.branchName ?? null,
          worktreePath: run.worktreePath,
          summaryMd: run.summaryMd ?? null,
          filesChanged: diff.filesChanged,
          additions: diff.additions,
          deletions: diff.deletions,
          files: diff.files,
          reviewKey: diff.reviewKey,
          unifiedDiff: diff.unifiedDiff,
          prUrl: run.prUrl ?? null
        }
      } catch {
        // Fall through to stored metadata when worktree was removed.
      }
    }

    return {
      runId: run.id,
      scheduleId: schedule.id,
      scheduleName: schedule.name,
      branchName: run.branchName ?? null,
      worktreePath: run.worktreePath ?? null,
      summaryMd: run.summaryMd ?? null,
      filesChanged: run.filesChanged ?? 0,
      additions: run.additions ?? 0,
      deletions: run.deletions ?? 0,
      files: [],
      reviewKey: null,
      unifiedDiff: '',
      prUrl: run.prUrl ?? null
    }
  }

  private claimReview(run: ScheduleRun, key: string | undefined): string {
    if (run.outcome !== 'needs_review' || run.reviewStatus !== 'pending' || this.deciding.has(run.id)) {
      throw new ScheduleRefused('notReviewable')
    }
    const current = this.reviewKeys.get(run.id)
    if (!current || (key !== undefined && key !== current)) throw new ScheduleRefused('staleReview')
    this.deciding.add(run.id)
    return current
  }

  /** Pushes the automation branch and creates a Pull Request, marking the run `approved`. */
  async createPrFromRun(runId: string, key?: string): Promise<ReviewActionResult> {
    const run = this.deps.store.getRun(runId)
    if (!run) throw new ScheduleRefused('unknown')
    const schedule = this.deps.store.get(run.scheduleId)
    if (!schedule) throw new ScheduleRefused('unknown')
    if (!run.worktreePath || !run.branchName) throw new ScheduleRefused('notReviewable')
    if (!this.deps.worktrees) throw new ScheduleRefused('worktree')

    const reviewKey = this.claimReview(run, key)
    try {
      const { prUrl } = await createPrForAutomationRun(this.deps.worktrees, {
        reviewKey,
        projectRoot: schedule.rootPath,
        worktreePath: run.worktreePath,
        branchName: run.branchName,
        baseSha: run.baseSha,
        title: `chore(automation): ${schedule.name}`,
        body: run.summaryMd || `Automated run for "${schedule.name}" (${run.branchName}).`
      })
      const updated = this.deps.store.updateRun(runId, {
        outcome: 'approved',
        reviewStatus: 'approved',
        prUrl
      })!
      this.reviewKeys.delete(runId)
      this.emitChanged(schedule, updated)
      return { run: updated, prUrl }
    } catch (cause) {
      if ((cause as { code?: string } | null)?.code === 'STALE_REVIEW') throw new ScheduleRefused('staleReview')
      if (cause instanceof ScheduleRefused) throw cause
      throw new ScheduleRefused('prFailed')
    } finally {
      this.deciding.delete(runId)
    }
  }

  /** Applies automation worktree changes cleanly into the main checkout, marking the run `merged`. */
  async applyRunToCheckout(runId: string, key?: string): Promise<ReviewActionResult> {
    const run = this.deps.store.getRun(runId)
    if (!run) throw new ScheduleRefused('unknown')
    const schedule = this.deps.store.get(run.scheduleId)
    if (!schedule) throw new ScheduleRefused('unknown')
    if (!run.worktreePath || !run.branchName) throw new ScheduleRefused('notReviewable')

    const reviewKey = this.claimReview(run, key)
    try {
      await applyAutomationRunToCheckout({
        reviewKey,
        projectRoot: schedule.rootPath,
        worktreePath: run.worktreePath,
        branchName: run.branchName,
        baseSha: run.baseSha
      })
      const updated = this.deps.store.updateRun(runId, {
        outcome: 'merged',
        reviewStatus: 'merged'
      })!
      this.reviewKeys.delete(runId)
      this.emitChanged(schedule, updated)
      return { run: updated }
    } catch (cause) {
      if ((cause as { code?: string } | null)?.code === 'STALE_REVIEW') throw new ScheduleRefused('staleReview')
      const code = (cause as { code?: string } | null)?.code
      if (code === 'DIRTY_CHECKOUT') throw new ScheduleRefused('dirtyCheckout')
      if (cause instanceof ScheduleRefused) throw cause
      throw new ScheduleRefused('worktree')
    } finally {
      this.deciding.delete(runId)
    }
  }

  /** Safely discards an automation run's worktree (`removeSharedLinks`) and local branch without touching main checkout. */
  async discardRun(runId: string): Promise<ReviewActionResult> {
    const run = this.deps.store.getRun(runId)
    if (!run) throw new ScheduleRefused('unknown')
    const schedule = this.deps.store.get(run.scheduleId)
    if (!schedule) throw new ScheduleRefused('unknown')

    if (this.deciding.has(runId) || run.outcome !== 'needs_review') throw new ScheduleRefused('notReviewable')
    this.deciding.add(runId)
    try {
      if (run.worktreePath && this.deps.worktrees) {
        await discardAutomationWorktree(this.deps.worktrees, {
          projectRoot: schedule.rootPath,
          worktreePath: run.worktreePath,
          branchName: run.branchName ?? ''
        })
      }

      const updated = this.deps.store.updateRun(runId, {
        outcome: 'discarded',
        reviewStatus: 'discarded'
      })!
      this.reviewKeys.delete(runId)
      this.emitChanged(schedule, updated)
      return { run: updated }
    } finally {
      this.deciding.delete(runId)
    }
  }

  /** Waits until all tracked active runs and queued runs settle (used for deterministic testing & shutdown). */
  async waitForIdle(): Promise<void> {
    while (this.activePromises.size > 0 || this.queue.length > 0 || this.draining) {
      await Promise.allSettled([...this.activePromises])
      if (this.queue.length > 0) {
        await this.drainQueue()
      }
      if (this.activePromises.size === 0 && this.queue.length === 0 && !this.draining) break
      if (this.stopped || (this.deps.store.paused() && !this.activePromises.size)) break
      await new Promise(resolve => setImmediate(resolve))
    }
  }

  start(): void {
    if (this.timer) return
    this.stopped = false
    if (!this.activeRuns.size && !this.queue.length && this.deps.store.interruptOutstanding(this.now())) this.emitChanged()
    this.timer = setInterval(() => {
      void this.tick()
    }, SCHEDULE_TICK_MS)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.stopped = true
    for (const active of this.activeRuns.values()) {
      active.close()
      active.controller.abort()
    }
    this.reviewKeys.clear()
    this.activeRuns.clear()
    this.queue.length = 0
  }

  /** One look at the clock. Looks never overlap: a second one asked for while the first runs is the first. */
  tick(): Promise<void> {
    this.ticking ??= this.look().finally(() => {
      this.ticking = null
    })
    return this.ticking
  }

  private emitChanged(schedule?: Schedule, run?: ScheduleRun): void {
    if (!this.deps.changed) return
    if (schedule && run) {
      this.deps.changed({
        schedule: this.deps.store.get(schedule.id) ?? schedule,
        run,
        reviewPendingCount: this.deps.store.pendingReviewCount()
      })
    } else {
      this.deps.changed()
    }
  }

  private capacity(): number {
    const cap = this.deps.store.maxConcurrent()
    return cap > 1 && this.deps.lowHeadroom?.() ? 1 : cap
  }

  private async look(): Promise<void> {
    if (this.stopped || this.deps.store.paused()) return
    // Recheck capacity after pressure subsides, even for event-only schedules.
    if (this.queue.length) await this.drainQueue()
    for (const listed of this.deps.store.list()) {
      // Read again: an earlier run in this look, or the person, may have changed it meanwhile.
      const schedule = this.deps.store.get(listed.id)
      if (!schedule?.enabled || this.deps.store.paused()) continue
      if (schedule.rule.kind === 'event') continue
      const now = this.now()
      if (schedule.nextRunAt === null || schedule.nextRunAt > now) continue
      const lastThread = this.deps.store.lastThread(schedule.id)
      const busy = lastThread ? await this.deps.busy(lastThread).catch(() => false) : false
      const current = this.deps.store.get(schedule.id)
      if (this.stopped || this.deps.store.paused()) return
      if (!current?.enabled || current.nextRunAt !== schedule.nextRunAt || current.updatedAt !== schedule.updatedAt) continue
      const decision = decideDue(schedule, now, { busy, startedToday: this.deps.store.startedToday(schedule.id, now) })
      if (!decision) continue
      // Whatever is decided, the next time is counted from now: what was due while the app was away is not queued.
      const next = nextRun(schedule.rule, now)
      if (decision.act === 'skip') {
        const run = this.deps.store.record({
          scheduleId: schedule.id,
          dueAt: decision.dueAt,
          at: now,
          outcome: decision.outcome,
          threadId: null,
          detail: null
        })
        this.deps.store.settle(schedule.id, next === null ? { nextRunAt: null, off: 'done' } : { nextRunAt: next })
        this.emitChanged(schedule, run)
        continue
      }
      await this.run(schedule, decision.dueAt, next)
    }
  }

  private async run(
    schedule: Schedule,
    dueAt: number,
    advanceTo?: number | null,
    options?: { eventKey?: string | null; detail?: string | null }
  ): Promise<ScheduleRun> {
    const at = this.now()
    const { store } = this.deps
    if (this.stopped || store.paused()) throw new ScheduleRefused('paused')
    if (store.startedToday(schedule.id, at) >= SCHEDULE_LIMITS.runsPerDay) throw new ScheduleRefused('limit')
    const queued = this.queue.length > 0 || this.activeRuns.size >= this.capacity()
    // Claim the event key, budget and clock slot synchronously, before any external work.
    const reservation = store.record({
      scheduleId: schedule.id,
      dueAt,
      at,
      outcome: queued ? 'queued' : 'running',
      threadId: null,
      eventKey: options?.eventKey ?? null,
      detail: options?.detail ?? null
    }, advanceTo)
    if (!queued) return this.launchRun(reservation, schedule)
    this.queue.push(reservation)
    this.emitChanged(schedule, reservation)
    void this.drainQueue()
    return reservation
  }

  private async launchRun(reservation: ScheduleRun, schedule: Schedule): Promise<ScheduleRun> {
    const at = this.now()
    const runId = reservation.id
    const { store } = this.deps
    if (reservation.outcome === 'queued') {
      // A queued reservation crossing midnight must also fit today's budget.
      if (reservation.at < localDayStart(at) && store.startedToday(schedule.id, at) >= SCHEDULE_LIMITS.runsPerDay) {
        const skipped = store.updateRun(runId, { outcome: 'skipped-limit', finishedAt: at })!
        this.emitChanged(schedule, skipped)
        return skipped
      }
      store.updateRun(runId, { at, outcome: 'running' })
    }
    const controller = new AbortController()
    let finish!: () => void
    const closed = new Promise<void>(resolve => { finish = resolve })
    const entry: ActiveRunEntry = { controller, close: () => { clearTimeout(timer); finish() } }
    this.activeRuns.set(runId, entry)
    const timer = setTimeout(() => {
      if (this.activeRuns.get(runId) !== entry) return
      this.activeRuns.delete(runId)
      controller.abort()
      const timedOut = store.updateRun(runId, {
        outcome: 'timed_out', errorCode: 'TIMEOUT', finishedAt: this.now(),
        detail: 'Automation deadline reached. Interruption requested.'
      })
      if (entry.threadId) void this.deps.interrupt?.(entry.threadId).catch(() => undefined)
      entry.close()
      if (timedOut) {
        this.deps.notify?.({ kind: 'timed_out', scheduleId: schedule.id, runId, title: schedule.name, body: timedOut.detail! })
        this.emitChanged(schedule, timedOut)
      }
      if (!entry.threadId) this.settleStart(schedule, at, false)
      void this.drainQueue()
    }, schedule.timeoutMs ?? SCHEDULE_LIMITS.defaultTimeoutMs)
    timer.unref?.()
    this.activePromises.add(closed)
    void closed.then(() => this.activePromises.delete(closed))

    let run: ScheduleRun
    try {
      const pending = this.deps.start(schedule, {
        runId,
        signal: controller.signal,
        eventKey: reservation.eventKey,
        onThread: (threadId, worktreePath, branchName, baseSha) => {
          if (controller.signal.aborted) return
          entry.threadId = threadId
          store.updateRun(runId, { threadId, worktreePath, branchName, baseSha })
        },
        onWaitingApproval: () => {
          if (!controller.signal.aborted) void this.completeRun(runId, { status: 'waiting_approval' }).catch(() => undefined)
        }
      }).then(started => {
        if (controller.signal.aborted) {
          void started.waitForCompletion?.catch(() => undefined)
          if (!entry.threadId && !this.stopped) void this.deps.interrupt?.(started.threadId).catch(() => undefined)
        }
        return started
      })
      const started = await Promise.race([pending, closed])
      if (!started || controller.signal.aborted) return this.stopped ? reservation : store.getRun(runId) ?? reservation
      entry.threadId = started.threadId
      const tracked = this.deps.lifecycle === 'managed' || Boolean(started.waitForCompletion)
      run = store.updateRun(runId, {
        outcome: store.getRun(runId)?.outcome === 'waiting_approval' ? 'waiting_approval' : tracked ? 'running' : 'started',
        threadId: started.threadId,
        worktreePath: started.worktreePath ?? null,
        branchName: started.branchName ?? null,
        baseSha: started.baseSha ?? null
      })!
      this.settleStart(schedule, at, true)
      if (!tracked) {
        entry.close()
        this.activeRuns.delete(runId)
        void this.drainQueue()
      } else if (started.waitForCompletion) {
        const completion = started.waitForCompletion
          .then(async result => {
            if (this.activeRuns.get(runId) === entry) await this.completeRun(runId, result)
          })
          .catch(async cause => {
            if (this.activeRuns.get(runId) === entry) {
              await this.completeRun(runId, { status: 'failed', detail: cause instanceof Error ? cause.message : String(cause) })
            }
          })
        void completion.catch(() => undefined)
      }
    } catch (cause) {
      if (controller.signal.aborted) return this.stopped ? reservation : store.getRun(runId) ?? reservation
      entry.close()
      this.activeRuns.delete(runId)
      const detail = cause instanceof Error ? cause.message : String(cause)
      run = store.updateRun(runId, { outcome: 'failed', finishedAt: this.now(), errorCode: 'START_FAILED', detail })!
      this.settleStart(schedule, at, false)
      this.deps.notify?.({ kind: 'failed', scheduleId: schedule.id, runId, title: schedule.name, body: detail })
      void this.drainQueue()
    }
    this.emitChanged(schedule, run)
    return run
  }

  private settleStart(schedule: Schedule, at: number, succeeded: boolean): void {
    const current = this.deps.store.get(schedule.id)
    if (!current || current.updatedAt !== schedule.updatedAt) return
    const failures = succeeded ? 0 : current.failures + 1
    this.deps.store.settle(schedule.id, {
      nextRunAt: current.nextRunAt,
      lastRunAt: Math.max(current.lastRunAt ?? 0, at),
      failures,
      off: failures >= SCHEDULE_LIMITS.failuresBeforePause ? 'failures'
        : current.nextRunAt === null && current.rule.kind === 'once' ? 'done' : undefined
    })
  }

  private async drainQueue(): Promise<void> {
    if (this.draining || this.stopped || this.deps.store.paused()) return
    this.draining = true
    try {
      while (!this.stopped && this.queue.length && !this.deps.store.paused() && this.activeRuns.size < this.capacity()) {
        const nextItem = this.queue.shift()!
        const schedule = this.deps.store.get(nextItem.scheduleId)
        if (!schedule || !schedule.enabled) {
          this.deps.store.updateRun(nextItem.id, {
            outcome: 'failed',
            finishedAt: this.now(),
            errorCode: 'CANCELLED',
            detail: 'Automation disabled or removed while queued.'
          })
          continue
        }
        await this.launchRun(nextItem, schedule)
      }
    } finally {
      this.draining = false
    }
  }
}
