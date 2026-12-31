import type { AdmissionV1, DelegationTask } from '../../../../shared/types/delegation'
import type { AppDatabase } from '../../db'
import type { DelegationRepository } from './delegation.repository'
import { GLOBAL_ACTIVE_DELEGATION_LIMIT, PROJECT_ACTIVE_DELEGATION_LIMIT } from './delegation-helpers'

export function prerequisites(task: DelegationTask): AdmissionV1 | undefined {
  if (!task.dependsOn?.length) return
  const deps = task.dependencies ?? []
  const pendingCount = task.dependsOn.length - deps.filter(dep => dep.state === 'approved').length
  if (!pendingCount) return
  const unavailable = deps.length !== task.dependsOn.length ||
    deps.some(dep => ['failed', 'cancelled', 'interrupted'].includes(dep.state))
  return { version: 1, revision: (task.admission?.revision ?? 0) + 1,
    phase: unavailable ? 'held' : 'waiting', reason: unavailable ? 'unavailable' : 'dependency', pendingCount }
}

/** A ticket is live only after requester binding. Never reconstruct authority from a saved payload.
 * SQLite serializes the claim and budget reservation. External work starts after commit. */
export class DelegationAdmission {
  private readonly tickets = new Set<string>()
  private readonly checks = new Map<string, Promise<void> | boolean>()
  private queued = false
  private timer?: ReturnType<typeof setTimeout>
  constructor(private db: AppDatabase, private repo: DelegationRepository,
    private reserve: (task: DelegationTask) => void,
    private start: (id: string) => void,
    private notify: (task: DelegationTask) => void,
    private includesCode: (task: DelegationTask) => Promise<boolean>) {}

  wait(id: string): void {
    this.checks.delete(id)
    this.tickets.add(id)
    this.changed()
  }

  changed(): void {
    if (this.queued || !this.tickets.size) return
    this.queued = true
    queueMicrotask(() => {
      this.queued = false
      let needsCapacity = false
      for (const id of this.tickets) {
        try {
          // Never run Git inside the SQLite transaction. Only immutable approvals are cached.
          const candidate = this.repo.get(id)
          if (candidate?.admission && candidate.codeDependencies?.length && !prerequisites(candidate)) {
            let check = this.checks.get(id)
            if (check === undefined) {
              check = this.includesCode(candidate).catch(() => false).then(ok => {
                if (this.checks.get(id) !== check) return
                this.checks.set(id, ok)
                this.changed()
              })
              this.checks.set(id, check)
            }
            if (typeof check !== 'boolean') continue
          }
          const result = this.db.transaction(() => this.claim(id)).immediate()
          if (!result?.admission || result.permanent || ['authorization', 'revision'].includes(result.admission.reason ?? '')) {
            this.tickets.delete(id)
            this.checks.delete(id)
          }
          if (result?.admission?.reason === 'capacity') needsCapacity = true
          if (result && !result.admission) this.start(id)
          if (result?.changed) this.notify(result.task)
        } catch (error) {
          // A failed transaction must not launch or spend the reservation a second time.
          console.error('Failed to reconcile delegation admission', id, error)
        }
      }
      // Channels share the capacity limit but do not emit delegation events.
      if (needsCapacity && !this.timer && this.tickets.size) {
        this.timer = setTimeout(() => { this.timer = undefined; this.changed() }, 2000)
        this.timer.unref()
      }
    })
  }

  private claim(id: string) {
    const task = this.repo.get(id)
    if (!task?.admission || task.state !== 'preparing') return
    const before = task.admission
    let next = prerequisites(task)
    const permanent = !!next && this.repo.hasCancelledAncestor(id)
    if (permanent && next) next = { ...next, phase: 'held', reason: 'unavailable' }
    if (!next) {
      if (task.codeDependencies?.length && this.checks.get(id) !== true) {
        next = { version: 1, phase: 'held', reason: 'revision', revision: before.revision + 1, pendingCount: 0 }
      } else if (this.repo.activeCount(task.project) >= PROJECT_ACTIVE_DELEGATION_LIMIT ||
        this.repo.activeCount() >= GLOBAL_ACTIVE_DELEGATION_LIMIT) {
        next = { version: 1, phase: 'waiting', reason: 'capacity', revision: before.revision + 1, pendingCount: 0 }
      } else {
        try { this.reserve(task) }
        catch {
          next = { version: 1, phase: 'held', reason: 'authorization', revision: before.revision + 1, pendingCount: 0 }
        }
      }
    }
    const changed = next?.reason !== before.reason || next?.pendingCount !== before.pendingCount
    if (changed) {
      task.admission = next
      this.repo.save(task)
    }
    return { task, admission: next, changed, permanent }
  }

  stop(): void {
    this.tickets.clear()
    this.checks.clear()
    clearTimeout(this.timer)
  }
}
