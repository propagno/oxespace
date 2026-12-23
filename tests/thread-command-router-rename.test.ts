import { describe, expect, it, vi } from 'vitest'
import { runThreadCommand, type CommandHost } from '../electron/main/services/conversation/kernel/command-router'
import type { ThreadSnapshot } from '../shared/types/thread'

function host(provider: 'claude' | 'codex') {
  const snapshot = { thread: { id: 't1', title: 'Old', provider, nativeSessionId: 'native', rootPath: '/repo', workspaceId: 'w', projectId: 'p' }, events: [] } as unknown as ThreadSnapshot
  const command = vi.fn(async () => {})
  const fake = {
    read: vi.fn(() => structuredClone(snapshot)),
    save: vi.fn((next: ThreadSnapshot) => { snapshot.thread.title = next.thread.title }),
    isBusy: vi.fn(() => true),
    isConfiguring: vi.fn(() => false),
    connectAdapter: vi.fn(async () => ({ command }))
  } as unknown as CommandHost
  return { fake, snapshot, command }
}

describe('Thread commands during an active turn', () => {
  it('renames a conversation while its turn is running', async () => {
    const { fake, snapshot } = host('claude')
    await expect(runThreadCommand(fake, 't1', '/rename Auth follow-up')).resolves.toEqual({ kind: 'applied' })
    expect(snapshot.thread.title).toBe('Auth follow-up')
  })

  it('keeps the Codex native rename for an idle session only, and still saves the local name', async () => {
    const { fake, snapshot, command } = host('codex')
    await runThreadCommand(fake, 't1', '/rename Busy name')
    expect(command).not.toHaveBeenCalled()
    expect(snapshot.thread.title).toBe('Busy name')
  })

  it('still refuses commands that act on the session', async () => {
    const { fake } = host('claude')
    await expect(runThreadCommand(fake, 't1', '/new')).rejects.toThrow('Finish the active operation')
  })
})

describe('Integrated slash commands across providers', () => {
  function idleHost(provider: 'claude' | 'codex' | 'antigravity') {
    const snapshot = {
      thread: {
        id: 't1', title: 'Test', provider, nativeSessionId: 'native', rootPath: '/repo',
        workspaceId: 'w1', projectId: 'p1', status: 'idle', access: 'workspace-write',
        configurationRevision: 2, hooksEnabled: false
      },
      events: []
    } as unknown as ThreadSnapshot
    const configure = vi.fn(async () => ({}))
    const send = vi.fn(async () => {})
    const adapterCapabilities = vi.fn(() => undefined)
    const fake = {
      read: vi.fn(() => structuredClone(snapshot)),
      save: vi.fn(),
      configure,
      send,
      adapterCapabilities,
      isBusy: vi.fn(() => false),
      isConfiguring: vi.fn(() => false),
      withConfiguring: vi.fn(async (_id: string, fn: () => Promise<unknown>) => fn()),
      connectAdapter: vi.fn(async () => ({ command: vi.fn(async (name: string) => ({ kind: 'panel', title: `codex:${name}` })) }))
    } as unknown as CommandHost
    return { fake, configure, send }
  }

  it('routes /usage, /cost, /tasks, /agents, /mcp, /plugins, /theme, /keybindings, /doctor, /worktree and /memory across providers', async () => {
    for (const provider of ['claude', 'antigravity'] as const) {
      const { fake } = idleHost(provider)
      await expect(runThreadCommand(fake, 't1', '/usage')).resolves.toMatchObject({ kind: 'panel', surface: 'usage' })
      await expect(runThreadCommand(fake, 't1', '/cost')).resolves.toMatchObject({ kind: 'panel', surface: 'spending' })
      await expect(runThreadCommand(fake, 't1', '/stats')).resolves.toMatchObject({ kind: 'panel', surface: 'spending' })
      await expect(runThreadCommand(fake, 't1', '/tasks')).resolves.toMatchObject({ kind: 'panel', surface: 'background' })
      await expect(runThreadCommand(fake, 't1', '/todos')).resolves.toMatchObject({ kind: 'panel', surface: 'background' })
      await expect(runThreadCommand(fake, 't1', '/agents')).resolves.toMatchObject({ kind: 'panel', surface: 'work' })
      await expect(runThreadCommand(fake, 't1', '/mcp')).resolves.toMatchObject({ kind: 'panel', surface: 'settings', settingsPage: 'mcp' })
      await expect(runThreadCommand(fake, 't1', '/plugins')).resolves.toMatchObject({ kind: 'panel', surface: 'settings', settingsPage: 'mcp' })
      await expect(runThreadCommand(fake, 't1', '/theme')).resolves.toMatchObject({ kind: 'panel', surface: 'settings', settingsPage: 'appearance' })
      await expect(runThreadCommand(fake, 't1', '/keybindings')).resolves.toMatchObject({ kind: 'panel', surface: 'settings', settingsPage: 'keyboard' })
      await expect(runThreadCommand(fake, 't1', '/terminal-setup')).resolves.toMatchObject({ kind: 'panel', surface: 'settings', settingsPage: 'terminal' })
      await expect(runThreadCommand(fake, 't1', '/privacy-settings')).resolves.toMatchObject({ kind: 'panel', surface: 'settings', settingsPage: 'privacy' })
      await expect(runThreadCommand(fake, 't1', '/doctor')).resolves.toMatchObject({ kind: 'panel', title: 'Session diagnostics' })
      await expect(runThreadCommand(fake, 't1', '/worktree')).resolves.toMatchObject({ kind: 'panel', title: 'Worktree' })
      await expect(runThreadCommand(fake, 't1', '/memory')).resolves.toMatchObject({ kind: 'panel', title: 'Instruction files' })
    }
  })

  it('toggles /hooks on|off and /fast on|off via host.configure and dispatches /recap, /init, /output-style via host.send', async () => {
    const { fake, configure, send } = idleHost('claude')
    await expect(runThreadCommand(fake, 't1', '/hooks on')).resolves.toEqual({ kind: 'applied' })
    expect(configure).toHaveBeenCalledWith('t1', { hooksEnabled: true }, 2)
    await expect(runThreadCommand(fake, 't1', '/fast on')).resolves.toEqual({ kind: 'applied' })
    expect(configure).toHaveBeenCalledWith('t1', { reasoningEffort: 'low' }, 2)
    await expect(runThreadCommand(fake, 't1', '/fast off')).resolves.toEqual({ kind: 'applied' })
    expect(configure).toHaveBeenCalledWith('t1', { reasoningEffort: 'medium' }, 2)
    await expect(runThreadCommand(fake, 't1', '/recap')).resolves.toEqual({ kind: 'applied' })
    expect(send).toHaveBeenCalledWith('t1', expect.stringContaining('recap'))
    await expect(runThreadCommand(fake, 't1', '/init')).resolves.toEqual({ kind: 'applied' })
    expect(send).toHaveBeenCalledWith('t1', expect.stringContaining('CLAUDE.md'))
    await expect(runThreadCommand(fake, 't1', '/output-style bullet points')).resolves.toEqual({ kind: 'applied' })
    expect(send).toHaveBeenCalledWith('t1', expect.stringContaining('bullet points'))
  })
})
