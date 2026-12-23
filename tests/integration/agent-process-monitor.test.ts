// @vitest-environment node
import { mkdtempSync } from 'node:fs'
import { constants, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentProcessController } from '../../electron/main/services/diagnostics/agent-process-control'
import { AgentProcessPolicyStore } from '../../electron/main/services/diagnostics/agent-process-policy'
import { ManagedAgentProcessRegistry } from '../../electron/main/services/diagnostics/agent-process-registry'
import {
  collectAgentProcesses,
  parsePosixPsOutput,
  parseWindowsProcessJson,
  sampleOsProcesses
} from '../../electron/main/services/diagnostics/agent-processes'
import { removeTempDir } from '../helpers/removeTempDir'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) removeTempDir(dir)
})

describe('Agent process monitor and governance integration (OXE-450 CA-1, CA-2, CA-4)', () => {
  it('parses both POSIX ps output and Windows CIM JSON safely', async () => {
    const posix = parsePosixPsOutput([
      ' 1200  500  12.5  102400 claude',
      ' 1201 1200   3.2   51200 node',
      ' invalid line',
      ' 9001    1  18.0  204800 agy'
    ].join('\n'))
    expect(posix).toEqual([
      { pid: 1200, ppid: 500, name: 'claude', cpuPercent: 12.5, memoryBytes: 102400 * 1024 },
      { pid: 1201, ppid: 1200, name: 'node', cpuPercent: 3.2, memoryBytes: 51200 * 1024 },
      { pid: 9001, ppid: 1, name: 'agy', cpuPercent: 18, memoryBytes: 204800 * 1024 }
    ])

    const win = parseWindowsProcessJson(JSON.stringify([
      { pid: 2200, ppid: 100, name: 'codex.exe', cpuPercent: 40, memoryBytes: 300_000_000 },
      { pid: 4444, ppid: 4, name: 'MsMpEng.exe', cpuPercent: 80, memoryBytes: 400_000_000 }
    ]), 4)
    expect(win).toEqual([
      { pid: 2200, ppid: 100, name: 'codex.exe', cpuPercent: 10, memoryBytes: 300_000_000 },
      { pid: 4444, ppid: 4, name: 'MsMpEng.exe', cpuPercent: 20, memoryBytes: 400_000_000 }
    ])

    // Malformed output degrades cleanly to []
    expect(parseWindowsProcessJson('not-json')).toEqual([])
    expect(await sampleOsProcesses({ platform: 'linux', exec: async () => '' })).toEqual([])
  })

  it('aggregates managed trees, enforces Eco priority, kills managed trees cleanly, and refuses external processes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe450-monitor-'))
    tempDirs.push(dir)
    const policyStore = new AgentProcessPolicyStore(join(dir, 'agent-process-policy.json'))
    const policy = await policyStore.load()
    const registry = new ManagedAgentProcessRegistry()

    const stopFn = vi.fn(async () => undefined)
    registry.register({
      rootPid: 3000,
      provider: 'claude',
      kind: 'chat',
      contextId: 'thread:int-1',
      label: 'Claude chat',
      state: 'active',
      stop: stopFn
    })

    const samples = [
      { pid: 3000, ppid: 500, name: 'claude.exe', cpuPercent: 10.5, memoryBytes: 300e6 },
      { pid: 3001, ppid: 3000, name: 'node.exe', cpuPercent: 4.5, memoryBytes: 120e6 },
      { pid: 9500, ppid: 1, name: 'codex.exe', cpuPercent: 7.0, memoryBytes: 250e6 }
    ]

    const snap = await collectAgentProcesses({ registry, sampler: async () => samples, policy, now: 1000 })
    expect(snap.managed).toHaveLength(1)
    expect(snap.managed[0]).toMatchObject({ rootPid: 3000, childCount: 1, cpuPercent: 15, memoryBytes: 420e6 })
    expect(snap.external).toHaveLength(1)
    expect(snap.external[0]).toMatchObject({ pid: 9500, managed: false, provider: 'codex' })

    const prioCalls: Array<[number, number]> = []
    const killFn = vi.fn(async () => undefined)
    const controller = new AgentProcessController({
      registry,
      sampler: async () => samples,
      getPolicy: () => policyStore.get(),
      setOsPriority: (pid, val) => { prioCalls.push([pid, val]) },
      killTree: killFn
    })

    const eco = await controller.setPriority(3000, 'belowNormal')
    expect(eco.ok).toBe(true)
    expect(prioCalls).toEqual([
      [3000, constants.priority.PRIORITY_BELOW_NORMAL],
      [3001, constants.priority.PRIORITY_BELOW_NORMAL]
    ])

    // External process cannot be altered or killed
    expect((await controller.setPriority(9500, 'low')).ok).toBe(false)
    expect((await controller.killTree(9500)).ok).toBe(false)
    expect(killFn).not.toHaveBeenCalled()

    // Managed tree kill terminates cleanly and unregisters root
    const killed = await controller.killTree(3000)
    expect(killed).toMatchObject({ ok: true, rootPid: 3000, terminatedPids: [3000, 3001] })
    expect(stopFn).toHaveBeenCalledTimes(1)
    expect(killFn).toHaveBeenCalledWith(3000)
    expect(registry.has(3000)).toBe(false)
  })

  it('governs a sampled PID that only equals this process by number, and never this process in the live table (OXE-450 CA-2)', async () => {
    const registry = new ManagedAgentProcessRegistry()
    registry.register({ rootPid: 5000, provider: 'claude', kind: 'chat', contextId: 'thread:pid-collision', label: 'Chat', state: 'active' })
    const policy = { autoEcoBackground: true, idleReaperEnabled: true, idleTtlMinutes: 15, maxConcurrentAgents: 8 }
    const controllerFor = (samples: Array<{ pid: number; ppid: number; name: string; cpuPercent: number; memoryBytes: number }>, calls: number[]) =>
      new AgentProcessController({
        registry,
        sampler: async () => samples,
        getPolicy: () => policy,
        setOsPriority: pid => { calls.push(pid) },
        killTree: async () => undefined,
        selfPid: 5001,
        parentPid: 4242
      })

    // A tree whose descendant PID equals this process's PID, but under another parent: it is not this process.
    const foreign: number[] = []
    const fixture = [
      { pid: 5000, ppid: 500, name: 'claude.exe', cpuPercent: 1, memoryBytes: 1 },
      { pid: 5001, ppid: 5000, name: 'node.exe', cpuPercent: 1, memoryBytes: 1 },
      { pid: 5002, ppid: 5001, name: 'esbuild.exe', cpuPercent: 1, memoryBytes: 1 }
    ]
    expect((await controllerFor(fixture, foreign).setPriority(5000, 'belowNormal')).appliedPids).toEqual([5000, 5001, 5002])
    expect(foreign).toEqual([5000, 5001, 5002])

    // The live table lists this process under its real parent: this process and its parent are refused.
    const live: number[] = []
    const table = [
      { pid: 5000, ppid: 500, name: 'claude.exe', cpuPercent: 1, memoryBytes: 1 },
      { pid: 4242, ppid: 5000, name: 'shell', cpuPercent: 1, memoryBytes: 1 },
      { pid: 5001, ppid: 4242, name: 'node', cpuPercent: 1, memoryBytes: 1 },
      { pid: 5003, ppid: 5001, name: 'child', cpuPercent: 1, memoryBytes: 1 }
    ]
    const res = await controllerFor(table, live).setPriority(5000, 'belowNormal')
    expect(res.appliedPids).toEqual([5000, 5003])
    expect(live).toEqual([5000, 5003])
    expect((await controllerFor(table, []).killTree(5000))).toMatchObject({ ok: true, terminatedPids: [5000, 5003] })
  })

  it('auto-adopts unclaimed agy/claude processes descending from OXESpace or live OxeCode shells into managed and prunes them on exit', async () => {
    const registry = new ManagedAgentProcessRegistry()
    const policy = { autoEcoBackground: true, idleReaperEnabled: true, idleTtlMinutes: 15, maxConcurrentAgents: 8 }
    const samples = [
      { pid: 100, ppid: 1, name: 'electron.exe', cpuPercent: 1, memoryBytes: 100e6 },
      { pid: 200, ppid: 100, name: 'pwsh.exe', cpuPercent: 0.5, memoryBytes: 50e6 },
      // User launched `agy` inside a plain OxeCode shell pane (pid 200) -> must be managed, never external.
      { pid: 201, ppid: 200, name: 'agy.exe', cpuPercent: 12.0, memoryBytes: 300e6 },
      { pid: 202, ppid: 201, name: 'node.exe', cpuPercent: 3.0, memoryBytes: 80e6 },
      // An unclaimed claude child spawned directly under OXESpace app root (pid 100) -> also managed.
      { pid: 301, ppid: 100, name: 'claude.exe', cpuPercent: 4.0, memoryBytes: 150e6 },
      // Truly external agent outside OXESpace tree -> stays external.
      { pid: 9900, ppid: 1, name: 'agy.exe', cpuPercent: 5.0, memoryBytes: 200e6 }
    ]

    const first = await collectAgentProcesses({
      registry,
      sampler: async () => samples,
      policy,
      appRootPids: [100],
      shellRoots: [{ pid: 200, contextId: 'pane:pane-shell-1', kind: 'terminal' }],
      now: 1000
    })

    expect(first.managed.map(m => m.rootPid).sort((a, b) => a - b)).toEqual([201, 301])
    const shellAgy = first.managed.find(m => m.rootPid === 201)!
    expect(shellAgy).toMatchObject({ provider: 'agy', kind: 'terminal', childPids: [202], cpuPercent: 15, memoryBytes: 380e6 })
    expect(first.managed.find(m => m.rootPid === 301)).toMatchObject({ provider: 'claude', kind: 'terminal' })
    expect(first.external.map(e => e.pid)).toEqual([9900])
    expect(registry.has(201)).toBe(true)
    expect(registry.has(301)).toBe(true)

    // Once adopted processes exit, the next poll prunes them cleanly from the registry.
    const afterExit = await collectAgentProcesses({
      registry,
      sampler: async () => [samples[0], samples[1], samples[5]],
      policy,
      appRootPids: [100],
      shellRoots: [{ pid: 200, contextId: 'pane:pane-shell-1', kind: 'terminal' }],
      now: 2000
    })
    expect(afterExit.managed).toEqual([])
    expect(registry.has(201)).toBe(false)
    expect(registry.has(301)).toBe(false)
  })
})
