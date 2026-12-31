import { perfJournal } from '../perf/perf-journal'
import { observeBuildMemory } from '../build-admission'
import { freemem, totalmem } from 'node:os'
import { app } from 'electron'
import type { ResourceSnapshot } from '../../../../shared/types/resources'
import { getActivePtyDaemonClient } from '../terminal/daemon-pty'
import { observeNative } from '../conversation/native-timing'
import { rustChatEnabled } from '../conversation/rust-chat'
import { externalProviderForName } from './agent-executables'
import { managedAgentProcessRegistry } from './agent-process-registry'
import { accountResources, backgroundRoots, trackedKind, type Root, type SampleFrame, type Sample } from './resource-accounting'

let previous: SampleFrame | undefined
let nativeLast: boolean | undefined
let cached: ResourceSnapshot | undefined
let pending: Promise<ResourceSnapshot> | undefined

async function sample(shells: readonly { pid: number; contextId: string }[]): Promise<ResourceSnapshot> {
  const journal = perfJournal()
  const start = performance.now()
  const daemon = getActivePtyDaemonClient()
  // Capture the same roots for filtering and attribution. Only numeric PIDs cross
  // the wire. Older daemons ignore rootPids and the TS path still filters samples.
  const scoped = daemon && rustChatEnabled('resources') ? {
    metrics: app.getAppMetrics(),
    agents: managedAgentProcessRegistry.listManaged(),
    jobs: new Map(backgroundRoots)
  } : undefined
  const rootPids = scoped ? [...new Set([
    process.pid, ...scoped.metrics.map(m => m.pid), ...shells.map(s => s.pid),
    ...scoped.jobs.keys(), ...scoped.agents.map(a => a.rootPid)
  ].filter(pid => Number.isInteger(pid) && pid > 0 && pid <= 0xffffffff))] : undefined
  const report = observeNative('resources', 'monitor')
  const request = performance.now()
  const usage = await daemon?.getResourceUsage(rootPids).catch(() => undefined)
  const received = performance.now()
  const at = Date.now()
  const roots = new Map<number, Root>()
  const detached = new Map<number, Root>()
  const samples = new Map<number, Sample>()
  for (const s of usage?.samples ?? []) samples.set(s.pid, s)
  const native = samples.has(process.pid) && !!usage && samples.has(usage.daemonPid)
  report?.(native ? 'returned' : usage ? 'invalid' : 'unavailable')
  let partial = !native
  if (!native) samples.clear()
  const appRoot: Root = { kind: 'app', rootPid: process.pid }
  roots.set(process.pid, appRoot)
  for (const metric of scoped?.metrics ?? app.getAppMetrics()) {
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
    // The daemon can finish after a job or adapter exited and the OS reused
    // its PID. Keep the measured bytes, but don't bind them to a stale owner.
    for (const [pid, root] of scoped?.jobs ?? backgroundRoots) {
      if (scoped && backgroundRoots.get(pid) !== root) {
        partial = true
        continue
      }
      roots.set(pid, root)
    }
    for (const agent of scoped?.agents ?? managedAgentProcessRegistry.listManaged()) {
      if (scoped && managedAgentProcessRegistry.get(agent.rootPid) !== agent) {
        partial = true
        continue
      }
      const threadId = agent.contextId.startsWith('thread:') ? agent.contextId.slice(7) : undefined
      roots.set(agent.rootPid, { kind: 'agent', rootPid: agent.rootPid, provider: agent.provider, threadId })
    }
    for (const g of [...usage.groups].sort((a, b) => a.processCount - b.processCount)) {
      const owner = roots.get(g.rootPid)
      const root: Root = owner ?? { kind: trackedKind(g.kind), rootPid: g.rootPid }
      const sample = samples.get(g.rootPid)
      // Only the daemon's own live PTY groups qualify. A missing pane does not
      // grant control of this process or imply that its work has finished.
      if (!owner && g.kind === 'terminal' && g.groupId?.startsWith('terminal:') && sample && g.pids.includes(g.rootPid)) {
        const provider = externalProviderForName(g.label ?? '')
        if (provider) root.provider = provider
        // sysinfo reports seconds since epoch. Never forward raw command paths or daemon IDs.
        const startedAt = sample.started * 1000
        root.detachedTerminal = startedAt > 0 && startedAt <= at ? { startedAt } : {}
      }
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
  observeBuildMemory(result)
  // One observation per actual sample, even when several callers share it.
  // RPC includes time waiting to resume on the main loop, not just Rust CPU.
  if (journal) {
    const end = performance.now()
    journal.add('resources:prepare', request - start)
    if (daemon) journal.add(usage ? 'resources:rpc' : 'resources:rpc-failed', received - request)
    const timing = usage?.timings
    if (timing) {
      const intervals = [timing.queueUs, timing.prepareUs, timing.collectUs, timing.enrichUs]
      const rpc = received - request
      const total = intervals.every(us => Number.isSafeInteger(us) && us >= 0)
        ? intervals.reduce((sum, us) => sum + us, 0) / 1000 : Infinity
      if (total <= rpc + 1) {
        journal.add('resources:daemon-queue', timing.queueUs / 1000)
        journal.add('resources:daemon-prepare', timing.prepareUs / 1000)
        journal.add('resources:daemon-collect', timing.collectUs / 1000)
        journal.add('resources:daemon-enrich', timing.enrichUs / 1000)
        // Includes framing, transport and scheduling on both sides.
        journal.add('resources:rpc-other', Math.max(0, rpc - total))
      }
    }
    journal.add('resources:account', end - received)
  }
  return result
}

// Share one interval between windows. No polling in main when nobody is watching.
export async function resourceSnapshot(shells: readonly { pid: number; contextId: string }[]): Promise<ResourceSnapshot> {
  if (cached && Date.now() - cached.at < 1500) return cached
  pending ??= sample(shells).then(value => (cached = value)).finally(() => { pending = undefined })
  return pending
}
