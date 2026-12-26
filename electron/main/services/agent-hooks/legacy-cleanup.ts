import { lstat, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writePrivateJson } from '../private-json'
import { hasWindowsClaudeCommand, STATUS_HOOK_FILE, windowsClaudeCommand } from './status-command'

const LEGACY_MEMORY_HOOK_SCRIPT = 'oxespace-memory-hook.cjs'

export interface LegacyAgentHookPaths {
  claudeSettings: string
  codexHooks: string
  memoryAdapters?: string
  windowsClaude?: { home: string; directory: string }
}

export interface LegacyAgentHookCleanupResult {
  changed: string[]
  skipped: Array<{ path: string; reason: string }>
  missingLaunchers: number
}

type HookGroup = {
  matcher?: string
  hooks?: unknown[]
  [key: string]: unknown
}

function isLegacyMemoryHook(value: unknown): boolean {
  return JSON.stringify(value ?? null).includes(LEGACY_MEMORY_HOOK_SCRIPT)
}

/** Only rewrite the two formats emitted by earlier Windows installers. Never run a configured command. */
async function migrateWindowsClaude(
  hooks: Record<string, unknown>,
  { home, directory }: NonNullable<LegacyAgentHookPaths['windowsClaude']>
): Promise<{ changed: boolean; missingLaunchers: number }> {
  const script = join(directory, STATUS_HOOK_FILE)
  const prefix = home.replaceAll('\\', '/') + '/'
  const candidates = new Set<string>()
  let changed = false
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue
    const seen = new Set<string>()
    // Prefer an existing current entry even when the older entry came first.
    for (const group of groups) {
      if (hasWindowsClaudeCommand(group, script)) seen.add(group.matcher ?? '')
    }
    hooks[event] = groups.filter(group => {
      if (!Array.isArray(group?.hooks) || !group.hooks.length) return true
      group.hooks = group.hooks.filter((h: Record<string, unknown> | null) => {
        if (h?.type !== 'command' || typeof h.command !== 'string') return true
        // Diagnose only conventional local launchers inside the user's profile.
        // Do not inspect arbitrary paths, network shares or shell expressions.
        const cmd = h.command.replaceAll('\\', '/')
        if (!prefix.startsWith('//') && cmd.startsWith(prefix) && candidates.size < 16) {
          const match = /^\.(\w[\w-]{0,63})\/agent-hooks\/\1-agent-hook\.exe claude$/.exec(cmd.slice(prefix.length))
          if (match) candidates.add(join(home, `.${match[1]}`, 'agent-hooks', `${match[1]}-agent-hook.exe`))
        }
        const split = h.command === 'node' && Array.isArray(h.args) && h.args.length === 2 &&
          h.args[0] === script && h.args[1] === 'claude-code'
        const quoted = h.command === `"node" "${script}" claude-code` && h.args === undefined
        if (!split && !quoted) return true
        const matcher = group.matcher ?? ''
        changed = true
        if (seen.has(matcher)) return false
        seen.add(matcher)
        h.command = windowsClaudeCommand(script)
        delete h.args
        return true
      })
      return group.hooks.length > 0
    })
  }
  let missingLaunchers = 0
  for (const file of candidates) {
    try { await lstat(file) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') missingLaunchers++
    }
  }
  if (changed && !(await lstat(script)).isFile()) throw new Error('Missing installed status hook')
  return { changed, missingLaunchers }
}

/**
 * G4 (1.5.0): removes retired AI Memory hook entries from the user's Claude and
 * Codex configuration files and deletes the legacy `<userData>/memory/adapters`
 * directory. On Windows also upgrade previously installed Claude status commands.
 * User hooks and unrelated settings are preserved in order.
 */
export async function removeLegacyAgentHooks(paths: LegacyAgentHookPaths): Promise<LegacyAgentHookCleanupResult> {
  const changed: string[] = []
  let missingLaunchers = 0
  const skipped: Array<{ path: string; reason: string }> = []

  for (const filePath of [paths.claudeSettings, paths.codexHooks]) {
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') continue
      skipped.push({ path: filePath, reason: error instanceof Error ? error.message : String(error) })
      continue
    }

    let doc: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        skipped.push({ path: filePath, reason: 'Config root is not a JSON object' })
        continue
      }
      doc = parsed as Record<string, unknown>
    } catch (error) {
      skipped.push({ path: filePath, reason: error instanceof Error ? error.message : String(error) })
      continue
    }

    if (doc.hooks === undefined) continue
    if (!doc.hooks || typeof doc.hooks !== 'object' || Array.isArray(doc.hooks)) {
      skipped.push({ path: filePath, reason: 'hooks field is not an object' })
      continue
    }

    const hooks = doc.hooks as Record<string, unknown>
    const nextHooks: Record<string, unknown> = Object.create(null)
    let modified = false
    if (filePath === paths.claudeSettings && paths.windowsClaude) {
      try {
        const result = await migrateWindowsClaude(hooks, paths.windowsClaude)
        modified = result.changed
        missingLaunchers = result.missingLaunchers
      } catch {
        skipped.push({ path: filePath, reason: 'Cannot safely migrate the installed status hook' })
        continue
      }
    }

    for (const [eventName, groups] of Object.entries(hooks)) {
      if (!Array.isArray(groups)) {
        nextHooks[eventName] = groups
        continue
      }
      const keptGroups = groups.flatMap((group: HookGroup) => {
        if (!group || typeof group !== 'object' || Array.isArray(group) || !Array.isArray(group.hooks)) {
          if (isLegacyMemoryHook(group)) {
            modified = true
            return []
          }
          return [group]
        }
        const keptHooks = group.hooks.filter((hook) => !isLegacyMemoryHook(hook))
        if (keptHooks.length === group.hooks.length) return [group]
        modified = true
        if (keptHooks.length === 0) return []
        return [{ ...group, hooks: keptHooks }]
      })
      if (keptGroups.length > 0 || groups.length === 0) {
        nextHooks[eventName] = keptGroups
      }
    }

    if (!modified) continue
    try {
      if (!(await lstat(filePath)).isFile()) throw new Error('Not a regular settings file')
      await writeFile(`${filePath}.pre-hook-migration-${Date.now()}.bak`, raw, { flag: 'wx', mode: 0o600 })
      if (await readFile(filePath, 'utf8') !== raw) throw new Error('Settings changed during migration')
      await writePrivateJson(filePath, { ...doc, hooks: nextHooks })
      changed.push(filePath)
    } catch {
      skipped.push({ path: filePath, reason: 'Could not safely back up and update settings' })
    }
  }

  if (paths.memoryAdapters) {
    await rm(paths.memoryAdapters, { recursive: true, force: true }).catch(() => undefined)
  }

  return { changed, skipped, missingLaunchers }
}
