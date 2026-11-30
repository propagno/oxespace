/**
 * OXE-505 · The agent CLI names a process or a command is recognised by. Kept apart from agent-processes.ts (the OS
 * process sampler, loaded on first use) because the terminal service needs them when a pane starts.
 */
export const EXTERNAL_AGENT_EXECUTABLES = ['agy', 'claude', 'codex', 'copilot', 'cursor'] as const

export function normalizeExecutableName(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.replace(/\.(exe|cmd|bat|ps1|sh)$/i, '')
    .trim()
    .toLowerCase() ?? ''
}

export function externalProviderForName(rawName: string): string | null {
  const norm = normalizeExecutableName(rawName)
  if (!norm) return null
  if (norm === 'antigravity') return 'antigravity'
  for (const exe of EXTERNAL_AGENT_EXECUTABLES) {
    if (norm === exe) return exe === 'agy' ? 'agy' : exe
  }
  return null
}
