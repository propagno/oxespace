import { AGENT_PROCESS_ROLES, type AgentProcessRole, type ResourceKind, type ResourceGroup,
  type ResourceTotals, type ResourceSnapshot } from '../../../../shared/types/resources'

export interface Sample {
  pid: number
  ppid: number
  started: number
  memoryBytes: number
  /** Omitted when any included process lacks the corresponding counter. */
  privateResidentBytes?: number
  privateCommitBytes?: number
  pssRequested?: boolean
  pssBytes?: number
  swapPssBytes?: number
  pssSampledAt?: number
  cpuPercent: number
  readBytes: number
  writtenBytes: number
  appInstance: boolean
  agentRole?: AgentProcessRole
}
export type Root = Pick<ResourceGroup, 'kind' | 'rootPid' | 'provider' | 'threadId' | 'workspaceId' | 'jobId' | 'paneId' | 'detachedTerminal'>
export const backgroundRoots = new Map<number, Root>()

function addMemory(target: ResourceTotals, s: Sample, at: number): void {
  const requested = s.pssRequested === true
  const time = s.pssSampledAt
  const fresh = requested && time !== undefined && Number.isSafeInteger(time) && time > 0
    && time <= at && at - time <= 30_000 && Number.isSafeInteger(s.pssBytes) && (s.pssBytes ?? -1) >= 0
  if (requested) {
    target.pssProcesses = (target.pssProcesses ?? 0) + (fresh ? 1 : 0)
    if (fresh) target.pssSampledAt = Math.min(target.pssSampledAt ?? time, time)
  }
  for (const key of ['privateResidentBytes', 'privateCommitBytes', 'pssBytes', 'swapPssBytes'] as const) {
    if (target.processes && target[key] === undefined) continue
    const bytes = s[key]
    const needsFresh = key === 'pssBytes' || key === 'swapPssBytes' || (requested && key === 'privateResidentBytes')
    const sum = (target[key] ?? 0) + (bytes ?? 0)
    if ((needsFresh && !fresh) || bytes === undefined || !Number.isSafeInteger(bytes) || bytes < 0 || !Number.isSafeInteger(sum)) {
      delete target[key]
    } else target[key] = sum
  }
}

function empty(): ResourceTotals {
  return { processes: 0, memoryBytes: 0, cpuPercent: 0, readBps: 0, writeBps: 0 }
}

export interface SampleFrame { at: number; samples: Map<number, Sample> }

// Attribute each PID to the nearest registered owner. A Job Object is also
// evidence for a detached descendant whose parent is no longer present.
export function accountResources(
  current: SampleFrame, previous: SampleFrame | undefined, roots: Map<number, Root>,
  detached: Map<number, Root>, systemMemory: number, availableMemory: number, partial: boolean
): ResourceSnapshot {
  const { at, samples } = current
  const seconds = previous ? (at - previous.at) / 1000 : 0
  const warming = seconds <= 0 || seconds > 60
  const groups = new Map<number, ResourceGroup>()
  const totals = empty()
  const owners = new Map<number, Root | null>()
  function owner(sample: Sample): Root | undefined {
    const path: Sample[] = []
    const seen = new Set<number>()
    let node: Sample | undefined = sample
    let root: Root | undefined
    while (node && !seen.has(node.pid)) {
      if (owners.has(node.pid)) { root = owners.get(node.pid) ?? undefined; break }
      seen.add(node.pid)
      path.push(node)
      root = roots.get(node.pid)
      if (root) break
      const parent: Sample | undefined = samples.get(node.ppid)
      if (!parent || parent.started > node.started) break
      node = parent
    }
    for (const entry of path.reverse()) {
      root ??= detached.get(entry.pid)
      if (root && !roots.has(entry.pid)) {
        if (entry.appInstance && root.kind !== 'instance') root = { kind: 'instance', rootPid: entry.pid }
        else if (root.kind === 'app') root = { kind: 'other', rootPid: entry.pid }
      }
      owners.set(entry.pid, root ?? null)
    }
    return root
  }

  for (const s of samples.values()) {
    const root = owner(s)
    if (!root) continue
    let group = groups.get(root.rootPid)
    if (!group) {
      group = { ...root, ...empty(), pids: [] }
      groups.set(root.rootPid, group)
    }
    group.pids.push(s.pid)
    const last = previous?.samples.get(s.pid)
    const targets: ResourceTotals[] = [group, totals]
    if (group.kind === 'agent' && s.agentRole !== undefined) {
      const role = AGENT_PROCESS_ROLES.includes(s.agentRole) ? s.agentRole : 'unknown'
      const roles = group.agentRoles ??= []
      let breakdown = roles.find(row => row.role === role)
      if (!breakdown) {
        breakdown = { ...empty(), role }
        roles.push(breakdown)
      }
      targets.push(breakdown)
    }
    for (const target of targets) {
      addMemory(target, s, at)
      target.processes++
      target.memoryBytes += s.memoryBytes
      target.cpuPercent += s.cpuPercent
      if (!warming && last && last.started === s.started) {
        target.readBps += Math.max(0, s.readBytes - last.readBytes) / seconds
        target.writeBps += Math.max(0, s.writtenBytes - last.writtenBytes) / seconds
      }
    }
  }
  // A detached descendant or an older daemon may have no hint. Do not report
  // a partial breakdown as though it covered every PID in the group.
  for (const group of groups.values()) {
    if (group.agentRoles && group.agentRoles.reduce((n, row) => n + row.processes, 0) !== group.processes) {
      delete group.agentRoles
    }
  }
  return { ...totals, at, partial, warming, ioAvailable: !warming, systemMemory, availableMemory, groups: [...groups.values()].sort((a, b) => b.memoryBytes - a.memoryBytes) }
}

export function trackedKind(kind: string): ResourceKind {
  return kind === 'terminal' || kind === 'agent' || kind === 'mcp' ? kind : 'other'
}
