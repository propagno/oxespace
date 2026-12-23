import { beforeEach, describe, expect, test, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db/index'
import { AgentService } from '../../electron/main/services/agent.service'
import { ShellProfileService } from '../../electron/main/services/shell-profile.service'

const mockExec = vi.fn()

// `resolveCommand()` in agent.service.ts returns the bare command immediately
// when the host is not Windows — there is no `where.exe`, no PATHEXT and no
// .cmd shim to resolve. Tests that assert that resolution are Windows-only.
const testWindows = process.platform === 'win32' ? test : test.skip

describe('AgentService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.ANTHROPIC_API_KEY
  })

  test('list returns official built-in profiles in a new database', () => {
    const db = openInMemoryDatabase()
    const service = new AgentService(db, { exec: mockExec })

    expect(service.list()).toEqual([
      expect.objectContaining({ name: 'Claude',  provider: 'claude',  command: 'claude',        isBuiltin: true }),
      expect.objectContaining({ name: 'Copilot', provider: 'copilot', command: 'copilot',       isBuiltin: true }),
      expect.objectContaining({ name: 'Codex',   provider: 'codex',   command: 'codex',         isBuiltin: true }),
      expect.objectContaining({ name: 'Antigravity', provider: 'antigravity', command: 'agy', isBuiltin: true }),
      expect.objectContaining({ name: 'Cursor',  provider: 'cursor',  command: 'cursor-agent',  isBuiltin: true }),
      expect.objectContaining({ name: 'Grok CLI', provider: 'grok',   command: 'grok',          isBuiltin: true })
    ])

    db.close()
  })

  test('list ignores non-builtin rows even when their provider is official', () => {
    const db = openInMemoryDatabase()
    const service = new AgentService(db, { exec: mockExec })

    service.create({
      name: 'Extra Codex',
      provider: 'codex',
      command: 'codex',
      commandTemplate: '{{task}}'
    })

    expect(service.list().map((profile) => profile.provider)).toEqual([
      'claude', 'copilot', 'codex', 'antigravity', 'cursor', 'grok'
    ])
    expect(db.prepare("SELECT COUNT(*) AS count FROM agent_profiles WHERE provider = 'codex'").get()).toEqual({ count: 2 })

    db.close()
  })

  test('update syncs official agent command to shell profile', () => {
    const db = openInMemoryDatabase()
    const service = new AgentService(db, { exec: mockExec })
    const shellProfiles = new ShellProfileService(db)
    const claude = service.list().find((profile) => profile.provider === 'claude')

    expect(claude).toBeTruthy()
    const updated = service.update(claude!.agentProfileId, { command: 'claude-custom' })

    expect(updated.command).toBe('claude-custom')
    expect(shellProfiles.get('builtin-claude')).toEqual(
      expect.objectContaining({ executable: 'claude-custom', args: [] })
    )

    db.close()
  })

  test('copilot command changes do not replace the interactive shell profile', () => {
    const db = openInMemoryDatabase()
    const service = new AgentService(db, { exec: mockExec })
    const shellProfiles = new ShellProfileService(db)
    const copilot = service.list().find((profile) => profile.provider === 'copilot')

    expect(copilot).toBeTruthy()
    const updated = service.update(copilot!.agentProfileId, { command: 'gh' })

    expect(updated.command).toBe('gh')
    // The copilot profile wraps a shell, which migration 046 makes bash on POSIX.
    expect(shellProfiles.get('builtin-copilot')).toEqual(
      expect.objectContaining(
        process.platform === 'win32'
          ? { executable: 'powershell.exe', args: ['-NoLogo'] }
          : { executable: '/bin/bash', args: [] }
      )
    )

    db.close()
  })

  test('delete rejects built-in profiles', () => {
    const db = openInMemoryDatabase()
    const service = new AgentService(db, { exec: mockExec })
    const claude = service.list().find((profile) => profile.provider === 'claude')

    expect(() => service.delete(claude!.agentProfileId)).toThrow(/built-in/i)
    expect(service.list()).toHaveLength(6)

    db.close()
  })

  test('first run checks only visible providers and never seeds a partial health check', async () => {
    const db = openInMemoryDatabase()
    try {
      const service = new AgentService(db, { exec: mockExec })
      mockExec.mockImplementation((file: string, args: string[]) => file === 'where.exe' ? args[0] : 'v1')
      const visible = await service.discoverFirstRun()
      expect(visible.map(entry => entry.provider)).toEqual(['claude', 'codex'])
      expect(mockExec.mock.calls.filter(([file]) => file !== 'where.exe')).toHaveLength(2)
      expect(service.getCachedReadiness()).toEqual([])
      const full = await service.discover()
      expect(full).toHaveLength(6)
      mockExec.mockClear()
      expect(await service.discoverFirstRun()).toEqual(visible)
      expect(mockExec).not.toHaveBeenCalled()
      expect(service.getCachedReadiness()).toEqual(full)
    } finally { db.close() }
  })

  test('discover returns ready and version when command succeeds', async () => {
    mockExec.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === 'where.exe') throw new Error(`${args[0]} not found`)
      return `${cmd} 1.0.0\n`
    })

    const db = openInMemoryDatabase()
    const service = new AgentService(db, { exec: mockExec })
    const results = await service.discover(true)

    expect(results).toEqual([
      expect.objectContaining({ provider: 'claude',  status: 'ready' }),
      expect.objectContaining({ provider: 'copilot', status: 'ready' }),
      expect.objectContaining({ provider: 'codex',   status: 'ready' }),
      expect.objectContaining({ provider: 'antigravity', status: 'ready' }),
      expect.objectContaining({ provider: 'cursor',  status: 'ready' }),
      expect.objectContaining({ provider: 'grok',    status: 'ready' })
    ])

    db.close()
  })

  testWindows('discover resolves Windows command shims before running readiness checks', async () => {
    mockExec.mockImplementation((cmd: string, args: string[], options?: { shell?: boolean }) => {
      if (cmd === 'where.exe' && args[0] === 'claude') return 'C:\\Users\\dudu-\\.local\\bin\\claude.exe\r\n'
      if (cmd === 'where.exe' && args[0] === 'copilot') return 'C:\\Users\\dudu-\\AppData\\Roaming\\npm\\copilot.cmd\r\n'
      if (cmd === 'where.exe') throw new Error(`${args[0]} not found`)
      if (cmd === 'C:\\Users\\dudu-\\.local\\bin\\claude.exe') return '2.1.133 (Claude Code)\n'
      // A .cmd shim runs through cmd.exe as one escaped line with no argument array (no DEP0190, a spaced path stays whole).
      if (cmd === 'C:\\Users\\dudu-\\AppData\\Roaming\\npm\\copilot.cmd ^"--version^"' && args.length === 0 && options?.shell === true) return 'GitHub Copilot v1.0.43\n'
      // Codex/Antigravity/Cursor/Grok fall back to PATH resolution after `where.exe` failure.
      // On developer machines the command may resolve to a real .cmd shim already
      // present on PATH, so assert by executable basename rather than exact path.
      if (/[\\/]?codex(?:\.cmd|\.exe)?(?: \^"--version\^")?$/i.test(cmd)) return 'codex 1.0.0\n'
      if (/[\\/]?agy(?:\.cmd|\.exe)?(?: \^"--version\^")?$/i.test(cmd)) return 'antigravity 1.0.0\n'
      if (/[\\/]?cursor-agent(?:\.cmd|\.exe)?(?: \^"--version\^")?$/i.test(cmd)) return 'cursor-agent 1.0.0\n'
      if (/[\\/]?grok(?:\.cmd|\.exe)?(?: \^"--version\^")?$/i.test(cmd)) return 'grok 1.0.0\n'
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    const db = openInMemoryDatabase()
    const service = new AgentService(db, { exec: mockExec })
    const results = await service.discover(true)

    expect(results).toEqual([
      expect.objectContaining({ provider: 'claude',  status: 'ready', version: '2.1.133 (Claude Code)' }),
      expect.objectContaining({ provider: 'copilot', status: 'ready', version: 'GitHub Copilot v1.0.43' }),
      expect.objectContaining({ provider: 'codex',   status: 'ready', version: 'codex 1.0.0' }),
      expect.objectContaining({ provider: 'antigravity', status: 'ready', version: 'antigravity 1.0.0' }),
      expect.objectContaining({ provider: 'cursor',  status: 'ready', version: 'cursor-agent 1.0.0' }),
      expect.objectContaining({ provider: 'grok',    status: 'ready', version: 'grok 1.0.0' })
    ])

    db.close()
  })

  test('discover returns missing when command throws', async () => {
    mockExec.mockImplementation(() => { throw new Error('not found') })

    const db = openInMemoryDatabase()
    const service = new AgentService(db, { exec: mockExec })
    const results = await service.discover(true)

    expect(results).toEqual([
      expect.objectContaining({ provider: 'claude',  status: 'missing' }),
      expect.objectContaining({ provider: 'copilot', status: 'missing' }),
      expect.objectContaining({ provider: 'codex',   status: 'missing' }),
      expect.objectContaining({ provider: 'antigravity', status: 'missing' }),
      expect.objectContaining({ provider: 'cursor',  status: 'missing' }),
      expect.objectContaining({ provider: 'grok',    status: 'missing' })
    ])

    db.close()
  })

  test('discover never returns partial for missing API keys', async () => {
    mockExec.mockImplementation((cmd: string) => `${cmd} 1.0.0\n`)

    const db = openInMemoryDatabase()
    const service = new AgentService(db, { exec: mockExec })
    const results = await service.discover(true)

    expect(results.some((result) => result.status === 'partial')).toBe(false)
    expect(results.every((result) => result.status === 'ready')).toBe(true)

    db.close()
  })

  test('getCachedReadiness returns official results after discover', async () => {
    mockExec.mockImplementation((cmd: string) => `${cmd} 1.0.0\n`)

    const db = openInMemoryDatabase()
    const service = new AgentService(db, { exec: mockExec })
    await service.discover(true)

    const cached = service.getCachedReadiness()
    expect(cached).toHaveLength(6)
    expect(cached.map((result) => result.provider)).toEqual(['claude', 'copilot', 'codex', 'antigravity', 'cursor', 'grok'])

    db.close()
  })
})
