// @vitest-environment node
/**
 * OXE-500: the quit's one budget and the end of the PTY host. On 1.6.3 a quit right after creating workspaces waited
 * on its services up to 10 s, and nothing ended the PTY host, which outlived the app with a terminal it still held.
 * The budget and its trace are pure (electron/main/quit-shutdown.ts); the host's end is driven through
 * TerminalManager.stopAllAndDrain with fake PTYs and a fake host (no process is spawned, none is signalled: every fake
 * PTY has pid 0, so the tree kill only releases it). The built app is covered by e2e/quit-many-shells.spec.ts.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db/index'
import { WorkspaceService } from '../../electron/main/services/workspace.service'
import type { DaemonPtyModule } from '../../electron/main/services/terminal/daemon-pty-module'
import { TerminalManager } from '../../electron/main/services/terminal.service'
import { HOST_GONE_EXIT_CODE, type PtyHostEvent, type PtyHostRequest } from '../../electron/main/services/terminal/pty-host-protocol'
import { utilityPtyModule, type PtyHostProcess } from '../../electron/main/services/terminal/utility-pty'
import { QUIT_DRAIN_DEADLINE_MS, QUIT_DRAIN_GRACE_MS } from '../../electron/main/services/terminal/quit-drain'
import { formatQuitTrace, QUIT_BUDGET_MS, QUIT_EXIT_FALLBACK_MS, QuitShutdown, quitStepDetail, runQuitSequence, slowQuit } from '../../electron/main/quit-shutdown'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

function fakePty() {
  const exits: Array<(event: { exitCode: number }) => void> = []
  return {
    pid: 0,
    write: vi.fn(), resize: vi.fn(), kill: vi.fn(),
    onData: vi.fn(() => ({ dispose: vi.fn() })),
    onExit: vi.fn((handler: (event: { exitCode: number }) => void) => { exits.push(handler); return { dispose: vi.fn() } }),
    emitExit: (exitCode = 0) => { for (const handler of exits) handler({ exitCode }) }
  }
}

async function managerWith(count: number, options: ConstructorParameters<typeof TerminalManager>[1]) {
  const db = openInMemoryDatabase()
  const workspace = new WorkspaceService(db).create({ rootPath: process.cwd(), layout: '2x2', autoStart: false })
  const manager = new TerminalManager(db, { platform: 'linux', ...options })
  manager.setAgentsFullAccess(false)
  for (const pane of workspace.panes.slice(0, count)) await manager.start({ workspaceId: workspace.id, paneId: pane.id })
  return { db, manager }
}

describe('OXE-500 · the quit budget', () => {
  test('um passo que nunca termina não segura a saída além do orçamento', async () => {
    vi.useFakeTimers()
    const shutdown = new QuitShutdown(QUIT_BUDGET_MS)
    let finished = false
    const all = Promise.allSettled([
      shutdown.step('terminals', Promise.resolve({ exited: 16, pending: 0, ms: 40 }), quitStepDetail),
      shutdown.step('threads', new Promise(() => undefined)),
      shutdown.step('android', Promise.reject(new Error('adb gone')))
    ]).then(() => { finished = true })
    await vi.advanceTimersByTimeAsync(QUIT_BUDGET_MS - 1)
    expect(finished, 'still inside the budget').toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await all
    expect(finished).toBe(true)
    // A step asked for once the budget is over does not wait at all.
    await shutdown.step('mcp', new Promise(() => undefined))
    const trace = shutdown.done()
    expect(trace.ms).toBe(QUIT_BUDGET_MS)
    expect(trace.pending).toEqual(['threads', 'mcp'])
    expect(trace.steps.find(step => step.name === 'terminals')).toMatchObject({ ms: 0, detail: '16 exited, 0 pending' })
    expect(trace.steps.find(step => step.name === 'android')).toMatchObject({ ms: 0, detail: 'failed: adb gone' })
    expect(slowQuit(trace)).toBe(true)
    expect(formatQuitTrace(trace)).toBe(`[quit] ${QUIT_BUDGET_MS} ms | terminals 0 (16 exited, 0 pending) | threads pending | android 0 (failed: adb gone) | mcp pending (budget already expired) | pending: threads, mcp`)
  })

  test('a rejected final stop after timeout is handled without waiting or losing the pending steps', async () => {
    vi.useFakeTimers()
    const calls: string[] = []
    const log = vi.fn()
    runQuitSequence({
      terminalsDrained: new Promise(() => undefined),
      steps: [],
      last: ['mcp', () => {
        calls.push('mcp')
        return Promise.reject(new Error('late stop failure'))
      }],
      disposePtyHost: () => calls.push('dispose'),
      quitApp: () => calls.push('quit'),
      exitApp: () => calls.push('exit'),
      log, warn: () => undefined,
      onComplete: () => calls.push('complete')
    })
    await vi.advanceTimersByTimeAsync(QUIT_BUDGET_MS)
    expect(calls).toEqual(['mcp', 'complete', 'dispose', 'quit'])
    expect(log).toHaveBeenCalledWith(expect.stringContaining('terminals pending | mcp pending (budget already expired) | pending: terminals, mcp'))
    await vi.advanceTimersByTimeAsync(QUIT_EXIT_FALLBACK_MS)
    expect(calls).toEqual(['mcp', 'complete', 'dispose', 'quit', 'exit'])
  })

  test('the quit sequence runs its steps at once, the MCP after them, then quits once and backs app.quit up with exit', async () => {
    vi.useFakeTimers()
    const calls: string[] = []
    const logged: string[] = []
    runQuitSequence({
      terminalsDrained: new Promise(resolve => setTimeout(() => resolve({ exited: 3, pending: 0 }), 100)),
      steps: [['storage', new Promise(resolve => setTimeout(resolve, 50))], ['threads', undefined]],
      last: ['mcp', () => { calls.push('mcp'); return Promise.resolve() }],
      disposePtyHost: () => calls.push('dispose'),
      quitApp: () => calls.push('quit'),
      exitApp: code => calls.push(`exit ${code}`),
      log: line => logged.push(line),
      warn: () => calls.push('warn'),
      onComplete: () => calls.push('complete')
    })
    await vi.advanceTimersByTimeAsync(99)
    expect(calls, 'the MCP waits for the parallel steps').toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toEqual(['mcp', 'complete', 'quit'])
    expect(logged[0]).toMatch(/^\[quit\] 100 ms \| terminals 100 \(3 exited, 0 pending\) \| storage 50 \| threads 0 \| mcp 100 \| pending: none$/)
    await vi.advanceTimersByTimeAsync(QUIT_EXIT_FALLBACK_MS)
    expect(calls).toEqual(['mcp', 'complete', 'quit', 'exit 0'])
  })

  test('a quit sequence whose terminals never drain ends the PTY host and quits on the budget', async () => {
    vi.useFakeTimers()
    const calls: string[] = []
    runQuitSequence({
      terminalsDrained: new Promise(() => undefined),
      steps: [],
      last: ['mcp', () => undefined],
      disposePtyHost: () => calls.push('dispose'),
      quitApp: () => calls.push('quit'),
      exitApp: () => calls.push('exit'),
      log: () => undefined,
      warn: () => calls.push('warn'),
      onComplete: () => calls.push('complete')
    })
    await vi.advanceTimersByTimeAsync(QUIT_BUDGET_MS)
    expect(calls).toEqual(['complete', 'warn', 'dispose', 'quit'])
  })

  test('a quit whose steps all settle in time is not slow and leaves no timer behind', async () => {
    vi.useFakeTimers()
    const shutdown = new QuitShutdown(QUIT_BUDGET_MS)
    const all = Promise.allSettled([shutdown.step('storage', new Promise(resolve => setTimeout(resolve, 200))), shutdown.step('threads', undefined)])
    await vi.advanceTimersByTimeAsync(200)
    await all
    const trace = shutdown.done()
    expect(trace).toMatchObject({ ms: 200, pending: [] })
    expect(slowQuit(trace)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  test('the drain on quit SIGKILLs and gives up inside the budget', () => {
    expect(QUIT_DRAIN_GRACE_MS).toBeLessThan(QUIT_DRAIN_DEADLINE_MS)
    expect(QUIT_DRAIN_DEADLINE_MS).toBeLessThan(QUIT_BUDGET_MS)
    expect(QUIT_BUDGET_MS).toBeLessThanOrEqual(1_500)
  })
})

describe('OXE-500 · the PTY host ends with the quit', () => {
  test('a missing daemon reply leaves time for MCP under the default quit budget', async () => {
    const term = fakePty()
    const daemon = {
      shutdown: vi.fn(() => {
        term.emitExit()
        return new Promise<never>(() => {})
      }),
      owns: () => true, dispose: vi.fn()
    }
    const { db, manager } = await managerWith(1, {
      platform: 'win32', pty: { spawn: () => term }, daemon: daemon as unknown as DaemonPtyModule
    })
    vi.useFakeTimers()
    const calls: string[] = []
    const log = vi.fn()
    try {
      runQuitSequence({
        terminalsDrained: manager.stopAllAndDrain(), steps: [],
        last: ['mcp', async () => { calls.push('mcp') }],
        quitApp: () => calls.push('quit'), exitApp: vi.fn(),
        log, warn: vi.fn(), onComplete: vi.fn()
      })
      await vi.advanceTimersByTimeAsync(QUIT_DRAIN_DEADLINE_MS - 1)
      expect(calls).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(calls).toEqual(['mcp', 'quit'])
      expect(daemon.dispose).toHaveBeenCalledOnce()
      expect(log).toHaveBeenCalledWith(expect.stringContaining('daemon timeout'))
      expect(log).not.toHaveBeenCalledWith(expect.stringContaining('mcp pending'))
    } finally { db.close() }
  })

  test.each(['ok', 'unavailable', 'stalled'] as const)('daemon shutdown %s uses a single drain and falls back only for survivors', async mode => {
    const term = fakePty()
    const shutdown = vi.fn(async () => {
      if (mode === 'stalled') return new Promise<never>(() => {})
      if (mode === 'unavailable') throw Error('pipe closed')
      term.emitExit()
      return { terminated: 1 }
    })
    const daemon = { shutdown, owns: (pty: unknown) => pty === term, dispose: vi.fn() } as unknown as DaemonPtyModule
    const { db, manager } = await managerWith(1, { platform: 'win32', pty: { spawn: () => term }, daemon })
    vi.useFakeTimers()
    try {
      const forceKill = vi.fn(() => term.emitExit())
      const drain = manager.stopAllAndDrain({ forceKill, deadlineMs: 800 })
      expect(manager.stopAllAndDrain()).toBe(drain)
      expect(term.kill).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(800)
      expect(await drain).toMatchObject({ pending: 0 })
      expect(shutdown).toHaveBeenCalledOnce()
      expect(forceKill).toHaveBeenCalledTimes(mode === 'ok' ? 0 : 1)
    } finally { db.close() }
  })

  test.each([false, true])('host walk settles after grace, shell already exited: %s', async exited => {
    const term = fakePty()
    let finish!: () => void
    const walk = new Promise<void>(resolve => { finish = resolve })
    const host = { dispose: vi.fn(), stopOnQuit: () => walk }
    const { db, manager } = await managerWith(1, {
      platform: 'win32', pty: { spawn: () => term }, utilityPty: host
    })
    vi.useFakeTimers()
    try {
      const drained = manager.stopAllAndDrain()
      await vi.advanceTimersByTimeAsync(400)
      expect(term.kill).not.toHaveBeenCalled()
      if (exited) term.emitExit()
      finish()
      await vi.advanceTimersByTimeAsync(0)
      expect(term.kill).toHaveBeenCalledTimes(exited ? 0 : 1)
      if (!exited) term.emitExit()
      expect(await drained).toMatchObject({ pending: 0 })
      expect(host.dispose).not.toHaveBeenCalled()
    } finally { db.close() }
  })

  test('Windows avoids per-shell kills during a host walk but still enforces the deadline', async () => {
    const term = fakePty()
    const host = { dispose: vi.fn(), stopOnQuit: vi.fn(() => new Promise<void>(() => {})) }
    const { db, manager } = await managerWith(1, {
      platform: 'win32', pty: { spawn: () => term }, utilityPty: host
    })
    vi.useFakeTimers()
    try {
      const drained = manager.stopAllAndDrain({ warn: vi.fn() })
      await vi.advanceTimersByTimeAsync(QUIT_DRAIN_GRACE_MS)
      expect(host.stopOnQuit).toHaveBeenCalledWith(term)
      expect(term.kill).not.toHaveBeenCalled()
      expect(host.dispose).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(QUIT_DRAIN_DEADLINE_MS - QUIT_DRAIN_GRACE_MS)
      expect(await drained).toMatchObject({ pending: 1 })
      expect(host.dispose).toHaveBeenCalledOnce()
    } finally { db.close() }
  })

  test('o host de PTY é encerrado depois da drenagem, mesmo quando ela falha', async () => {
    // Every terminal exits: nothing is left in the host, which ends with the app as before (not cut mid-close).
    const ptys: Array<ReturnType<typeof fakePty>> = []
    const host = { dispose: vi.fn() }
    const ok = await managerWith(2, { pty: { spawn: vi.fn(() => { const pty = fakePty(); ptys.push(pty); return pty }) }, utilityPty: host })
    try {
      const drained = ok.manager.stopAllAndDrain({ forceKill: vi.fn() })
      await Promise.resolve(); await Promise.resolve()
      expect(host.dispose, 'not while the terminals are still exiting').not.toHaveBeenCalled()
      for (const pty of ptys) pty.emitExit()
      expect(await drained).toMatchObject({ exited: 2, pending: 0 })
      expect(host.dispose).not.toHaveBeenCalled()
    } finally { ok.db.close() }

    // A terminal is still running at the deadline: the host ends once, after the drain.
    const lateHost = { dispose: vi.fn() }
    const late = await managerWith(2, { pty: { spawn: vi.fn(() => fakePty()) }, utilityPty: lateHost })
    vi.useFakeTimers()
    try {
      const drained = late.manager.stopAllAndDrain({ forceKill: vi.fn(), warn: vi.fn() })
      await vi.advanceTimersByTimeAsync(QUIT_DRAIN_DEADLINE_MS - 1)
      expect(lateHost.dispose, 'not before the deadline').not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(await drained).toMatchObject({ exited: 0, pending: 2 })
      expect(lateHost.dispose).toHaveBeenCalledTimes(1)
    } finally { late.db.close(); vi.useRealTimers() }

    // A terminal never exits and the drain itself fails: the host still ends, once.
    const stuckHost = { dispose: vi.fn() }
    const stuck = await managerWith(1, { pty: { spawn: vi.fn(() => fakePty()) }, utilityPty: stuckHost })
    vi.useFakeTimers()
    try {
      const failing = stuck.manager.stopAllAndDrain({ forceKill: vi.fn(), warn: () => { throw new Error('log gone') } })
      const outcome = failing.then(() => 'resolved', (error: Error) => error.message)
      await vi.advanceTimersByTimeAsync(QUIT_DRAIN_DEADLINE_MS)
      expect(await outcome).toBe('log gone')
      expect(stuckHost.dispose).toHaveBeenCalledTimes(1)
    } finally { stuck.db.close() }
  })

  test('encerrar o host termina os terminais que ele ainda tinha', async () => {
    // A host that never answers a kill, and ends (as the utility process does) when it is killed.
    class SilentHost implements PtyHostProcess {
      readonly sent: PtyHostRequest[] = []
      kills = 0
      private exit: (code: number) => void = () => undefined
      postMessage(request: PtyHostRequest): void { this.sent.push(request) }
      onMessage(_listener: (event: PtyHostEvent) => void): void { /* never answers */ }
      onExit(listener: (code: number) => void): void { this.exit = listener }
      kill(): void { this.kills++; this.exit(0) }
    }
    const hosts: SilentHost[] = []
    const module = utilityPtyModule(() => { const created = new SilentHost(); hosts.push(created); return created })
    const exitCodes: number[] = []
    const spawn = module.spawn.bind(module)
    const pty = { spawn: (...args: Parameters<typeof spawn>) => { const term = spawn(...args); term.onExit(({ exitCode }) => exitCodes.push(exitCode)); return term } }
    const { db, manager } = await managerWith(3, { pty, utilityPty: module })
    vi.useFakeTimers()
    const warn = vi.fn()
    try {
      const drained = manager.stopAllAndDrain({ warn })
      await vi.advanceTimersByTimeAsync(QUIT_DRAIN_DEADLINE_MS)
      expect(await drained).toMatchObject({ exited: 0, pending: 3 })
      expect(hosts).toHaveLength(1)
      expect(hosts[0].sent.filter(request => request.t === 'kill').length, 'each terminal was asked to stop').toBeGreaterThanOrEqual(3)
      expect(hosts[0].kills, 'the host was ended once').toBe(1)
      expect(exitCodes).toEqual([HOST_GONE_EXIT_CODE, HOST_GONE_EXIT_CODE, HOST_GONE_EXIT_CODE])
      // Nothing is left to wait for, and nothing starts again (no new host).
      expect(await manager.stopAllAndDrain({ warn })).toEqual({ exited: 0, pending: 0, ms: 0 })
      expect(hosts).toHaveLength(1)
    } finally { db.close() }
  })
})
