import { isAbsolute, resolve } from 'node:path'
import type { ManagedMcp } from './thread-managed-mcp'
import type { DeniedMcpTool } from './thread-mcp'

function invalid(): never {
  // Do not log the profile or the value of a bad key: either could contain sensitive data.
  throw new Error('Invalid OXESPACE_CLAUDE_MCP_PROFILE. Check rootPath and enabled, trusted server keys.')
}

/**
 * Operator opt-in for one exact project. Only reduce the existing policy-filtered set.
 * Never synthesize commands, import CLI settings, share server sessions or grant tools.
 */
export function claudeMcpProfile(root: string, managed: ManagedMcp, denied: readonly DeniedMcpTool[],
  readOnly: boolean, raw: string | undefined): ManagedMcp {
  if (raw === undefined) return managed
  if (raw.length > 16_384) invalid()
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return invalid() }
  if (!parsed || typeof parsed !== 'object' || Object.keys(parsed).length !== 2) invalid()
  const { rootPath, servers: keys } = parsed as Record<string, unknown>
  if (typeof rootPath !== 'string' || !isAbsolute(rootPath) || rootPath.includes('\0') ||
      !Array.isArray(keys) || keys.length > 128 ||
      keys.some(key => typeof key !== 'string' || !/^[a-z0-9_-]+$/.test(key) || key === '__proto__' || key === 'oxespace-delegation') ||
      new Set(keys).size !== keys.length) invalid()
  if (!isAbsolute(root) || resolve(rootPath) !== resolve(root)) return managed
  // Read-only launches already have an explicit strict bridge. Never add managed secrets.
  if (readOnly) return { servers: [], env: {} }

  const excluded = new Set(denied.filter(rule => rule.tool === '*').map(rule => rule.server))
  const selected = new Set<string>(keys)
  const servers = managed.servers.filter(server => selected.has(server.key))
  if (servers.length !== selected.size || new Set(servers.map(server => server.key)).size !== selected.size) invalid()

  const enabled = servers.filter(server => !excluded.has(server.key))
  const references = new Set(enabled.flatMap(server => [...Object.values(server.env), ...Object.values(server.headers)]))
  for (const ref of references) if (!Object.hasOwn(managed.env, ref)) invalid()
  const env = Object.fromEntries(Object.entries(managed.env).filter(([ref]) => references.has(ref)))
  return { servers: enabled, env, claudeManagedOnly: true }
}
