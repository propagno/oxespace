// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { aggregateAppAndDaemonUsage } from '../../../electron/main/services/diagnostics/daemon-resources'
import { resolveRustDaemonExecutable } from '../../../electron/main/services/terminal/daemon-pty-transport'

describe('daemon-resources aggregation', () => {
  it('aggregates Electron app metrics with Rust daemon terminal, agent, and MCP process trees', () => {
    const result = aggregateAppAndDaemonUsage(
      [
        { memory: { workingSetSize: 200_000 }, cpu: { percentCPUUsage: 4.5 } },
        { memory: { workingSetSize: 100_000 }, cpu: { percentCPUUsage: 1.5 } }
      ],
      {
        daemonPid: 9001,
        daemonMemoryBytes: 12 * 1024 * 1024,
        totalMemoryBytes: (12 + 250 + 60 + 40) * 1024 * 1024,
        totalCpuPercent: 8.2,
        totalProcesses: 6,
        groups: [
          {
            groupId: 'agent:101',
            kind: 'agent',
            label: 'agy',
            rootPid: 101,
            processCount: 3,
            pids: [101, 102, 103],
            memoryBytes: 250 * 1024 * 1024,
            cpuPercent: 5.0
          },
          {
            groupId: 'terminal:pane-1',
            kind: 'terminal',
            label: 'pwsh.exe',
            rootPid: 201,
            processCount: 1,
            pids: [201],
            memoryBytes: 60 * 1024 * 1024,
            cpuPercent: 2.0
          },
          {
            groupId: 'mcp:301',
            kind: 'mcp',
            label: 'oxespace-mcp',
            rootPid: 301,
            processCount: 1,
            pids: [301],
            memoryBytes: 40 * 1024 * 1024,
            cpuPercent: 1.2
          }
        ]
      }
    )

    expect(result.source).toBe('rust-daemon')
    expect(result.byKind.app.processes).toBe(2)
    expect(result.byKind.agent.processes).toBe(3)
    expect(result.byKind.terminal.processes).toBe(1)
    expect(result.byKind.mcp.processes).toBe(1)
    expect(result.totalProcesses).toBe(8)
    expect(result.totalCpuPercent).toBe(14.2)
  })

  it('falls back cleanly to electron-only when Rust daemon is absent', () => {
    const result = aggregateAppAndDaemonUsage(
      [{ memory: { workingSetSize: 50_000 }, cpu: { percentCPUUsage: 2.0 } }],
      null
    )
    expect(result.source).toBe('electron-only')
    expect(result.totalProcesses).toBe(1)
    expect(result.groups).toEqual([])
  })

  it('returns null from resolveRustDaemonExecutable when explicit override points to missing binary', () => {
    expect(resolveRustDaemonExecutable({ OXESPACE_RUST_PTY_DAEMON: 'Z:/does/not/exist/oxe-pty-daemon.exe' })).toBeNull()
  })
})
