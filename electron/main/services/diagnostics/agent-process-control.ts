import { constants, setPriority as nodeSetPriority } from 'node:os'
import type {
  AgentProcessActionResult,
  AgentProcessGovernancePolicy,
  AgentProcessPriority,
  AgentProcessPriorityResult
} from '../../../../shared/types/diagnostics'
import { killProcessTree } from '../../utils/process-tree'
import type { ManagedAgentProcessRecord, ManagedAgentProcessRegistry } from './agent-process-registry'
import type { OsProcessSample, OsProcessSampler } from './agent-processes'

/**
 * Optional OS-specific containment seam (Windows Job Object `KILL_ON_JOB_CLOSE` / EcoQoS or Linux cgroups v2).
 * Always degrades gracefully to standard `os.setPriority` + `killProcessTree` when native hooks are unavailable.
 */
export interface ProcessGovernanceBackend {
  applyEcoGovernance?(
    rootPid: number,
    pids: number[],
    priority: AgentProcessPriority
  ): Promise<{ governed: boolean; mechanism?: 'win32-job-object' | 'linux-cgroup-v2' | 'os-priority' }>
  closeGovernance?(rootPid: number): Promise<boolean>
}

export function createDefaultGovernanceBackend(): ProcessGovernanceBackend {
  return {
    async applyEcoGovernance() {
      return { governed: false, mechanism: 'os-priority' }
    },
    async closeGovernance() {
      return false
    }
  }
}

export function priorityToOsValue(priority: AgentProcessPriority): number {
  switch (priority) {
    case 'low':
      return constants.priority.PRIORITY_LOW
    case 'belowNormal':
      return constants.priority.PRIORITY_BELOW_NORMAL
    case 'normal':
    default:
      return constants.priority.PRIORITY_NORMAL
  }
}

export interface AgentProcessControllerDeps {
  registry: ManagedAgentProcessRegistry
  sampler: OsProcessSampler
  getPolicy: () => AgentProcessGovernancePolicy
  setOsPriority?: (pid: number, priority: number) => void
  killTree?: (pid: number) => Promise<void>
  governance?: ProcessGovernanceBackend
  selfPid?: number
  parentPid?: number
  hibernateManaged?: (entry: ManagedAgentProcessRecord) => Promise<boolean>
}

/**
 * Governs ONLY processes registered in `ManagedAgentProcessRegistry`.
 * External processes on the machine are strictly refused for every control operation.
 */
export class AgentProcessController {
  private readonly stopping = new WeakMap<ManagedAgentProcessRecord, Promise<AgentProcessActionResult>>()
  private readonly setOsPriority: (pid: number, priority: number) => void
  private readonly killTreeFn: (pid: number) => Promise<void>
  private readonly governance: ProcessGovernanceBackend
  private readonly selfPid: number
  private readonly parentPid: number

  constructor(private readonly deps: AgentProcessControllerDeps) {
    this.setOsPriority = deps.setOsPriority ?? ((pid, value) => { nodeSetPriority(pid, value) })
    this.killTreeFn = deps.killTree ?? ((pid) => killProcessTree(pid))
    this.governance = deps.governance ?? createDefaultGovernanceBackend()
    this.selfPid = deps.selfPid ?? process.pid
    this.parentPid = deps.parentPid ?? process.ppid
  }

  /**
   * Builds the target filter for one sampled tree. OXESpace's own process and its parent are always refused when the
   * sample is the live process table, which lists this process under its real parent. A sample that does not show this
   * process under its real parent (an empty or failed sample is treated as live) describes other processes, so a PID in
   * it that happens to equal ours is not this process and is governed like any other managed descendant.
   */
  private safeTargetFilter(samples: readonly OsProcessSample[]): (pid: number) => boolean {
    const describesThisProcess =
      samples.length === 0 || samples.some(sample => sample.pid === this.selfPid && sample.ppid === this.parentPid)
    return (pid: number): boolean => {
      if (!Number.isInteger(pid) || pid <= 1) return false
      if (describesThisProcess && (pid === this.selfPid || pid === this.parentPid)) return false
      if (process.platform === 'win32' && pid === 4) return false
      return true
    }
  }

  async setPriority(rootPid: number, priority: AgentProcessPriority): Promise<AgentProcessPriorityResult> {
    const pid = Math.trunc(rootPid)
    const entry = this.deps.registry.get(pid)
    if (!entry) {
      return {
        ok: false,
        rootPid: pid,
        priority,
        appliedPids: [],
        failedPids: [],
        jobGoverned: false,
        error: 'Refused: process is not managed by OXESpace'
      }
    }

    const samples = await this.deps.sampler().catch(() => [])
    const descendants = (await import('./agent-processes')).walkDescendants(samples, pid)
    const targets = [pid, ...descendants].filter(this.safeTargetFilter(samples))
    if (this.deps.registry.get(pid) !== entry || !targets.includes(pid)) {
      return { ok: false, rootPid: pid, priority, appliedPids: [], failedPids: [], jobGoverned: false, error: 'Agent process changed during sampling' }
    }
    const osValue = priorityToOsValue(priority)

    const appliedPids: number[] = []
    const failedPids: number[] = []
    for (const targetPid of targets) {
      try {
        this.setOsPriority(targetPid, osValue)
        appliedPids.push(targetPid)
      } catch {
        failedPids.push(targetPid)
      }
    }

    let jobGoverned = entry.jobGoverned
    if (this.governance.applyEcoGovernance) {
      try {
        const res = await this.governance.applyEcoGovernance(pid, targets, priority)
        jobGoverned = Boolean(res?.governed)
      } catch {
        jobGoverned = false
      }
    }

    const ok = appliedPids.length > 0 || jobGoverned
    if (ok && this.deps.registry.get(pid) === entry) {
      this.deps.registry.setPriorityState(pid, priority, jobGoverned)
    }

    return {
      ok,
      rootPid: pid,
      priority,
      appliedPids,
      failedPids,
      jobGoverned,
      ...(ok ? {} : { error: 'Could not change OS priority for this process tree' })
    }
  }

  async hibernate(rootPid: number): Promise<AgentProcessActionResult> {
    const pid = Math.trunc(rootPid)
    const entry = this.deps.registry.get(pid)
    if (!entry) {
      return {
        ok: false,
        rootPid: pid,
        error: 'Refused: process is not managed by OXESpace'
      }
    }
    if (entry.state === 'active') {
      return {
        ok: false,
        rootPid: pid,
        error: 'Cannot hibernate an active agent process'
      }
    }
    if (entry.isHeld?.()) {
      return {
        ok: false,
        rootPid: pid,
        error: 'Agent session is held by a pending operation'
      }
    }

    try {
      const handled = entry.hibernate
        ? await entry.hibernate()
        : this.deps.hibernateManaged
          ? await this.deps.hibernateManaged(entry)
          : false
      if (!handled) {
        const current = this.deps.registry.get(pid)
        if (current !== entry || current.state === 'active' || current.isHeld?.() || this.stopping.has(entry)) {
          return { ok: false, rootPid: pid, error: 'Agent process is no longer available for hibernation' }
        }
        if (entry.stop) await entry.stop()
        else await this.killTreeFn(pid)
      }
      if (this.deps.registry.get(pid) === entry) this.deps.registry.unregister(pid)
      return { ok: true, rootPid: pid }
    } catch (error) {
      return {
        ok: false,
        rootPid: pid,
        error: error instanceof Error ? error.message : 'Failed to hibernate agent process'
      }
    }
  }

  async killTree(rootPid: number): Promise<AgentProcessActionResult> {
    const pid = Math.trunc(rootPid)
    const entry = this.deps.registry.get(pid)
    if (!entry) {
      return {
        ok: false,
        rootPid: pid,
        error: 'Refused: only OXESpace-managed agent processes can be terminated'
      }
    }

    const pending = this.stopping.get(entry)
    if (pending) return pending
    const task = this.stopManaged(entry).finally(() => this.stopping.delete(entry))
    this.stopping.set(entry, task)
    return task
  }

  private async stopManaged(entry: ManagedAgentProcessRecord): Promise<AgentProcessActionResult> {
    const pid = entry.rootPid
    const changed = { ok: false, rootPid: pid, error: 'Agent process changed during termination' }
    const samples = await this.deps.sampler().catch(() => [])
    const descendants = (await import('./agent-processes')).walkDescendants(samples, pid)
    const terminatedPids = [pid, ...descendants].filter(this.safeTargetFilter(samples))

    try {
      if (this.deps.registry.get(pid) !== entry || !terminatedPids.includes(pid)) return changed
      await this.governance.closeGovernance?.(pid).catch(() => false)
      if (this.deps.registry.get(pid) !== entry) return changed
      if (entry.stop) await entry.stop().catch(() => undefined)
      // A successful transport close can remove its own record. Never signal
      // that PID a second time once ownership is gone.
      if (this.deps.registry.get(pid) === entry) await this.killTreeFn(pid)
      if (this.deps.registry.get(pid) === entry) this.deps.registry.unregister(pid)
      return {
        ok: true,
        rootPid: pid,
        terminatedPids
      }
    } catch (error) {
      return {
        ok: false,
        rootPid: pid,
        error: error instanceof Error ? error.message : 'Failed to terminate managed process tree'
      }
    }
  }

  /**
   * Automatically applies Eco (`belowNormal`) priority to newly registered background trees
   * (`delegation`, `automation`) when `policy.autoEcoBackground` is enabled.
   */
  attachAutoEco(): () => void {
    return this.deps.registry.onRegister(record => {
      if (record.kind !== 'delegation' && record.kind !== 'automation') return
      if (!this.deps.getPolicy().autoEcoBackground) return
      void this.setPriority(record.rootPid, 'belowNormal').catch(() => undefined)
    })
  }
}
