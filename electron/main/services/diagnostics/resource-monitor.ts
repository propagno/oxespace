import { freemem, totalmem } from 'node:os'
import { app } from 'electron'
import type { ResourceSnapshot } from '../../../../shared/types/resources'
import { getActivePtyDaemonClient } from '../terminal/daemon-pty'
import { managedAgentProcessRegistry } from './agent-process-registry'
import { accountResources, backgroundRoots, trackedKind, type Root, type SampleFrame, type Sample } from './resource-accounting'

let previous: SampleFrame | undefined
let nativeLast: boolean | undefined
let cached: ResourceSnapshot | undefined
let pending: Promise<ResourceSnapshot> | undefined

async function sample(shells: readonly { pid: number; contextId: string }[]): Promise<ResourceSnapshot> {
  const daemon = getActivePtyDaemonClient()
  const usage = await daemon?.getResourceUsage().catch(() => undefined)
  const at = Date.now()
  const roots = new Map<number, Root>()
  const detached = new Map<number, Root>()
  const samples = new Map<number, Sample>()
  for (const s of usage?.samples ?? []) samples.set(s.pid, s)
  const native = samples.has(process.pid) && !!usage && samples.has(usage.daemonPid)
  let partial = !native
  if (!native) samples.clear()
  const appRoot: Root = { kind: 'app', rootPid: process.pid }
  roots.set(process.pid, appRoot)
  for (const metric of app.getAppMetrics()) {
    roots.set(metric.pid, appRoot)
    if (!samples.has(metric.pid)) {
      partial = true
      samples.set(metric.pid, {
        pid: metric.pid, ppid: 0, started: metric.creationTime, appInstance: true,
        memoryBytes: metric.memory.workingSetSize * 1024, cpuPercent: metric.cpu.percentCPUUsage,
        readBytes: 0, writtenBytes: 0
      })
    }
  }
  if (native && usage) {
    roots.set(usage.daemonPid, { kind: 'daemon', rootPid: usage.daemonPid })
    for (const shell of shells) {
      const paneId = shell.contextId.startsWith('pane:') ? shell.contextId.slice(5) : undefined
      roots.set(shell.pid, { kind: 'terminal', rootPid: shell.pid, paneId })
    }
    for (const [pid, root] of backgroundRoots) roots.set(pid, root)
    for (const agent of managedAgentProcessRegistry.listManaged()) {
      const threadId = agent.contextId.startsWith('thread:') ? agent.contextId.slice(7) : undefined
      roots.set(agent.rootPid, { kind: 'agent', rootPid: agent.rootPid, provider: agent.provider, threadId })
    }
    for (const g of [...usage.groups].sort((a, b) => a.processCount - b.processCount)) {
      const root = roots.get(g.rootPid) ?? { kind: trackedKind(g.kind), rootPid: g.rootPid }
      if (g.pids.includes(g.rootPid)) roots.set(g.rootPid, root)
      for (const pid of g.pids) if (!detached.has(pid)) detached.set(pid, root)
    }
    for (const pid of roots.keys()) if (!samples.has(pid)) partial = true
  }
  const frame = { at, samples }
  const result = accountResources(frame, nativeLast === native ? previous : undefined, roots, detached, totalmem(), freemem(), partial)
  previous = frame
  nativeLast = native
  if (!native) result.ioAvailable = false
  return result
}

// Share one interval between windows. No polling in main when nobody is watching.
export async function resourceSnapshot(shells: readonly { pid: number; contextId: string }[]): Promise<ResourceSnapshot> {
  if (cached && Date.now() - cached.at < 1500) return cached
  pending ??= sample(shells).then(value => (cached = value)).finally(() => { pending = undefined })
  return pending
}
