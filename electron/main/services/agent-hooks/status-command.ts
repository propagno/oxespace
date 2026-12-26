export const STATUS_HOOK_FILE = 'oxespace-status-hook.cjs'

/** One command for Claude on Windows. Never interpolate a path with shell expansions. */
export function windowsClaudeCommand(script: string): string {
  if (/["$\x60%!\r\n]/.test(script)) throw new Error('Unsupported shell characters in the status hook path.')
  return `node "${script}" claude-code`
}

export function hasWindowsClaudeCommand(group: { hooks?: unknown } | null, script: string): boolean {
  return Array.isArray(group?.hooks) && group.hooks.some(h =>
    h?.type === 'command' && h.command === `node "${script}" claude-code` && h.args === undefined
  )
}
