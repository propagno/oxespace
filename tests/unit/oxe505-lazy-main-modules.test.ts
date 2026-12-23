// OXE-505 · Modules the 1.6.3 start pulled into the main entry now load on first use. Behavioural: the providers and
// helpers keep their answers; what changes is only when their code is loaded.
import { describe, expect, test, vi } from 'vitest'

vi.mock('../../electron/main/services/usage/antigravity-sessions', () => ({
  listAntigravitySessionsSync: vi.fn(() => [{ sessionId: 'sync-1' }]),
  listAntigravitySessions: vi.fn(async () => [{ sessionId: 'async-1' }])
}))

describe('OXE-505 · main modules that load on first use', () => {
  test('the Antigravity provider lists nothing synchronously before its reader arrives, then lists it', async () => {
    const { AntigravityUsageProvider } = await import('../../electron/main/services/usage/antigravityProvider')
    const provider = new AntigravityUsageProvider('/agy-home')
    expect(provider.listSessions('/repo')).toEqual([])
    await expect(provider.listSessionsAsync('/repo')).resolves.toEqual([{ sessionId: 'async-1' }])
    expect(provider.listSessions('/repo')).toEqual([{ sessionId: 'sync-1' }])
  })

  test('agent executable names are read the same from the small module and from the process sampler', async () => {
    const small = await import('../../electron/main/services/diagnostics/agent-executables')
    const sampler = await import('../../electron/main/services/diagnostics/agent-processes')
    for (const name of ['agy', 'C:\\\\Tools\\\\claude.exe', '/usr/bin/codex', 'antigravity', 'bash', '']) {
      expect(small.externalProviderForName(name)).toBe(sampler.externalProviderForName(name))
    }
    expect(small.externalProviderForName('C:\\\\Tools\\\\claude.exe')).toBe('claude')
    expect(small.externalProviderForName('bash')).toBeNull()
  })

  test('the command-line readers answer the same from pane-command-line and from the discovery module', async () => {
    const line = await import('../../electron/main/services/agent-state/pane-command-line')
    const discovery = await import('../../electron/main/services/agent-state/pane-session-resolver')
    const id = '0d7a3c1e-5b2f-4c8a-9e61-2f4b7c9d1a3e'
    expect(line.extractSessionFromCommandLine(`claude --resume ${id}`)).toEqual(discovery.extractSessionFromCommandLine(`claude --resume ${id}`))
    expect(discovery.TerminalTypedCommandTracker).toBe(line.TerminalTypedCommandTracker)
    const tracker = new line.TerminalTypedCommandTracker()
    expect(tracker.push('codex\r')).toEqual([{ agent: 'codex' }])
  })

  test('without the discovery worker, an agent pane starts once the in-loop discovery has loaded; a read before that finds nothing', async () => {
    vi.resetModules()
    const resolver = '../../electron/main/services/agent-state/pane-session-resolver'
    const discover = vi.fn(() => ({ agent: 'claude', sessionId: 's-1' }))
    vi.doMock(resolver, () => ({ discoverPaneProviderSession: discover }))
    try {
      const loader = await import('../../electron/main/services/agent-state/pane-discovery-loader')
      const input = { paneId: 'p-1', agent: 'claude' as const, cwd: 'w' }
      // Before it arrives: no answer, and the read starts the load.
      expect(loader.discoverPaneSessionInLoop(input)).toBeNull()
      expect(discover).not.toHaveBeenCalled()
      const seen: boolean[] = []
      await loader.afterPaneDiscovery(true, async () => { seen.push(loader.loadedPaneDiscovery() !== null) })
      expect(seen).toEqual([true])
      expect(loader.discoverPaneSessionInLoop(input)).toEqual({ agent: 'claude', sessionId: 's-1' })
      // With the worker (OXE-548) the start does not wait: it runs in the same call.
      let ran = false
      const started = loader.afterPaneDiscovery(false, async () => { ran = true })
      expect(ran).toBe(true)
      await started
    } finally {
      vi.doUnmock(resolver)
      vi.resetModules()
    }
  })
})
