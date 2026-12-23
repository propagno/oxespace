import { createHmac, randomBytes } from 'node:crypto'
import { PrivateMcpFiles } from '../private-json'
import type { ManagedMcp } from './thread-managed-mcp'

/**
 * One ephemeral key per launch scope. The relay only caches authenticated,
 * encrypted static discovery metadata. Neither sessions nor calls are shared.
 * Limit the number of cache slots even if projects or accounts keep changing.
 */
export class LazyMcpCatalog {
  private readonly files = new PrivateMcpFiles()
  private readonly salt = randomBytes(32)

  prepare(managed: ManagedMcp, scope: readonly unknown[], script: string): ManagedMcp {
    if (!managed.lazyServers?.length || !this.files.relayAvailable(script)) return managed
    const env = { ...managed.env }
    const servers = managed.servers.map(server => {
      if (server.transport !== 'stdio' || !server.command || !managed.lazyServers?.includes(server.key)) return server
      // The pilot never interposes on shell wrappers or silently changes the
      // interpretation of a server's environment, including Node preload flags.
      if (/^(cmd|powershell|pwsh)(\.exe)?$/i.test(server.command) || Object.keys(server.env).length) return server
      const stateless = managed.statelessServers?.includes(server.key) === true
      const key = createHmac('sha256', this.salt).update(JSON.stringify([scope, server, stateless])).digest('hex')
      const slot = createHmac('sha256', this.salt).update(key).digest('hex')
      const path = this.files.reserve(slot)
      if (!path) return server
      const ref = (stateless ? 'OXESPACE_LAZY_MCP_STATELESS_' : 'OXESPACE_LAZY_MCP_') + slot.slice(0, 24)
      env[ref] = key
      return { ...server, command: 'node', args: [script, path, ref, server.command, ...server.args ?? []], env: { [ref]: ref } }
    })
    return { ...managed, servers, env }
  }

  dispose(): void {
    this.files.dispose()
  }
}
