import { app } from 'electron'
import type { PtyDaemonProcessGroupUsage, PtyDaemonResourceUsageResult } from '../terminal/pty-daemon-protocol'
import { getActivePtyDaemonClient } from '../terminal/daemon-pty'

export interface AggregatedResourceUsage {
  source: 'rust-daemon' | 'electron-only'
  appProcesses: number
  appMemoryBytes: number
  appCpuPercent: number
  daemonMemoryBytes: number
  totalProcesses: number
  totalMemoryBytes: number
  totalCpuPercent: number
  byKind: {
    app: { processes: number; memoryBytes: number; cpuPercent: number }
    terminal: { processes: number; memoryBytes: number; cpuPercent: number }
    agent: { processes: number; memoryBytes: number; cpuPercent: number }
    mcp: { processes: number; memoryBytes: number; cpuPercent: number }
  }
  groups: PtyDaemonProcessGroupUsage[]
}

export function aggregateAppAndDaemonUsage(
  appMetrics: ReadonlyArray<{ memory?: { workingSetSize?: number }; cpu?: { percentCPUUsage?: number } }>,
  daemonUsage: PtyDaemonResourceUsageResult | null
): AggregatedResourceUsage {
  const appProcesses = appMetrics.length
  const appMemoryBytes = appMetrics.reduce((sum, m) => sum + ((m.memory?.workingSetSize ?? 0) * 1024), 0)
  const appCpuPercent = Math.round(appMetrics.reduce((sum, m) => sum + (m.cpu?.percentCPUUsage ?? 0), 0) * 10) / 10

  const byKind = {
    app: { processes: appProcesses, memoryBytes: appMemoryBytes, cpuPercent: appCpuPercent },
    terminal: { processes: 0, memoryBytes: 0, cpuPercent: 0 },
    agent: { processes: 0, memoryBytes: 0, cpuPercent: 0 },
    mcp: { processes: 0, memoryBytes: 0, cpuPercent: 0 }
  }

  const groups = daemonUsage?.groups ?? []
  for (const g of groups) {
    const bucket = g.kind === 'terminal' ? byKind.terminal : g.kind === 'agent' ? byKind.agent : g.kind === 'mcp' ? byKind.mcp : null
    if (!bucket) continue
    bucket.processes += g.processCount
    bucket.memoryBytes += g.memoryBytes
    bucket.cpuPercent = Math.round((bucket.cpuPercent + g.cpuPercent) * 10) / 10
  }

  const daemonMemoryBytes = daemonUsage?.daemonMemoryBytes ?? 0
  return {
    source: daemonUsage ? 'rust-daemon' : 'electron-only',
    appProcesses,
    appMemoryBytes,
    appCpuPercent,
    daemonMemoryBytes,
    totalProcesses: appProcesses + (daemonUsage?.totalProcesses ?? 0),
    totalMemoryBytes: appMemoryBytes + (daemonUsage?.totalMemoryBytes ?? 0),
    totalCpuPercent: Math.round((appCpuPercent + (daemonUsage?.totalCpuPercent ?? 0)) * 10) / 10,
    byKind,
    groups
  }
}

export async function collectAggregatedResourceUsage(): Promise<AggregatedResourceUsage> {
  const appMetrics = typeof app?.getAppMetrics === 'function' ? app.getAppMetrics() : []
  const daemon = getActivePtyDaemonClient()
  let daemonUsage: PtyDaemonResourceUsageResult | null = null
  if (daemon) {
    try {
      daemonUsage = await daemon.getResourceUsage()
    } catch {
      daemonUsage = null
    }
  }
  return aggregateAppAndDaemonUsage(appMetrics, daemonUsage)
}

export async function killTrackedProcessGroup(groupId: string): Promise<{ terminated: boolean }> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return { terminated: false }
  return daemon.killGroup(groupId)
}
