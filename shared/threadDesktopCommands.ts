import type { ThreadProvider } from './types/thread'

export { THREAD_TEXT_TYPED } from './threadTextTyped'

/** Only names with a concrete integrated handler belong here. */
export const DESKTOP_COMMANDS = new Set([
  'model', 'effort', 'permissions', 'approvals', 'allowed-tools', 'plan', 'status', 'capabilities',
  'delegations', 'delegation', 'new', 'clear', 'reset', 'resume', 'fork', 'rename', 'name',
  'archive', 'delete', 'copy', 'export', 'help', 'skills', 'accounts', 'login', 'logout',
  'settings', 'config', 'pwd', 'cwd', 'stop', 'quit', 'exit', 'diff', 'review', 'compact',
  'checkpoint', 'instructions', 'rules', 'spending', 'work', 'events',
  'usage', 'cost', 'stats', 'side', 'btw', 'mention', 'tasks', 'todos', 'ps',
  'agent', 'agents', 'subagents', 'worktree', 'mcp', 'plugin', 'plugins', 'hooks',
  'memory', 'memories', 'fast', 'recap', 'init', 'approve', 'doctor', 'add-dir',
  'output-style', 'personality', 'import', 'theme', 'keybindings', 'keymap',
  'terminal-setup', 'privacy-settings'
])
export const CODEX_DESKTOP_COMMANDS = new Set(['apps', 'experimental', 'debug-config', 'goal'])
export function hasDesktopCommand(provider: ThreadProvider, name: string): boolean {
  return DESKTOP_COMMANDS.has(name) || provider === 'codex' && CODEX_DESKTOP_COMMANDS.has(name)
}
