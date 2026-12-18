import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ManagedMcp } from './thread-managed-mcp'

/**
 * One ephemeral key per launch scope. The relay only caches authenticated,
 * encrypted static discovery metadata. Neither sessions nor calls are shared.
 * Limit the number of cache slots even if projects or accounts keep changing.
 */
export class LazyMcpCatalog {
  private directory?: string
  private readonly salt = randomBytes(32)
  private readonly slots = new Set<string>()

  prepare(managed: ManagedMcp, scope: readonly unknown[], script: string): ManagedMcp {
    if (!managed.lazyServers?.length || !existsSync(script)) return managed
    const env = { ...managed.env }
    const servers = managed.servers.map(server => {
      if (server.transport !== 'stdio' || !server.command || !managed.lazyServers?.includes(server.key)) return server
      // The pilot never interposes on shell wrappers or silently changes the
      // interpretation of a server's environment, including Node preload flags.
      if (/^(cmd|powershell|pwsh)(\.exe)?$/i.test(server.command) || Object.keys(server.env).length) return server
      const key = createHmac('sha256', this.salt).update(JSON.stringify([scope, server])).digest('hex')
      const slot = createHmac('sha256', this.salt).update(key).digest('hex')
      if (!this.slots.has(slot) && this.slots.size >= 32) return server
      try { this.directory ??= mkdtempSync(join(tmpdir(), 'oxe-mcp-')) } catch { return server }
      const path = join(this.directory, slot)
      this.slots.add(slot)
      const ref = 'OXESPACE_LAZY_MCP_' + slot.slice(0, 24)
      env[ref] = key
      return { ...server, command: 'node', args: [script, path, ref, server.command, ...server.args ?? []], env: { [ref]: ref } }
    })
    return { ...managed, servers, env }
  }

  dispose(): void {
    if (!this.directory) return
    for (const slot of this.slots) {
      try { unlinkSync(join(this.directory, slot)) } catch { /* cache miss */ }
    }
    try { rmdirSync(this.directory) } catch { /* busy proxy, ciphertext expires with the process key */ }
    this.directory = undefined
    this.slots.clear()
  }
}
