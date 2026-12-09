import { describe, expect, it } from 'vitest'
import { hasDesktopCommand } from '../shared/threadDesktopCommands'

describe('Thread desktop commands', () => {
  it('offers integrated desktop commands consistently across claude, codex and antigravity', () => {
    for (const provider of ['claude', 'codex', 'antigravity'] as const) {
      for (const name of ['usage', 'cost', 'stats', 'mcp', 'plugins', 'hooks', 'memory', 'tasks', 'agents', 'worktree', 'doctor', 'fast', 'recap', 'init', 'side', 'btw', 'mention', 'theme', 'keybindings']) {
        expect(hasDesktopCommand(provider, name)).toBe(true)
      }
    }
  })

  it('keeps the commands OXESpace answers itself for all providers', () => {
    for (const name of ['spending', 'events', 'rules', 'checkpoint', 'rename', 'status']) {
      expect(hasDesktopCommand('claude', name)).toBe(true)
      expect(hasDesktopCommand('codex', name)).toBe(true)
      expect(hasDesktopCommand('antigravity', name)).toBe(true)
    }
  })
})
