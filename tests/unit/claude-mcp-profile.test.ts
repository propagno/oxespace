import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { claudeMcpProfile } from '../../electron/main/services/conversation/claude-mcp-profile'
import { threadMcpArguments } from '../../electron/main/services/conversation/thread-mcp'
import { subscriptionEnvironment } from '../../electron/main/services/conversation/process-transport'
import type { ManagedMcp } from '../../electron/main/services/conversation/thread-managed-mcp'

const root = resolve('workspace')
const profile = (servers: string[]) => JSON.stringify({ rootPath: root, servers })
const managed: ManagedMcp = {
  servers: [
    { key: 'ado', transport: 'stdio', command: 'node', args: ['ado.js'], env: { TOKEN: 'ADO_TOKEN' }, headers: {} },
    { key: 'ado-2', transport: 'http', url: 'https://example.test', env: {}, headers: { Authorization: 'ADO2_HEADER' } },
    { key: 'browser', transport: 'stdio', command: 'node', args: ['browser.js'], env: {}, headers: {} }
  ],
  env: { ADO_TOKEN: 'first-private', ADO2_HEADER: 'second-private' }
}
const attached = (args: string[]) => Object.keys(JSON.parse(args[args.indexOf('--mcp-config') + 1]).mcpServers)

describe('managed Claude MCP profile', () => {
  it('preserves inheritance by default and outside the exact project, including a nested workspace', () => {
    for (const launch of [
      claudeMcpProfile(root, managed, [], false, undefined),
      claudeMcpProfile(resolve(root, 'child'), managed, [], true, profile(['browser'])),
      claudeMcpProfile(resolve(root, 'child'), managed, [], false, profile(['browser']))
    ]) {
      expect(launch).toBe(managed)
      expect(threadMcpArguments('claude', [], 'bridge', launch)).not.toContain('--strict-mcp-config')
    }
    expect(subscriptionEnvironment({ OXESPACE_CLAUDE_MCP_PROFILE: profile(['ado']) })).toEqual({})
  })

  it('restricts provisioning without bypassing tool permissions, exposing credentials or changing the input', () => {
    const denied = [{ server: 'ado', tool: '*' }, { server: 'ado-2', tool: 'write' }]
    const launch = claudeMcpProfile(root, managed, denied, false, profile(['ado', 'ado-2']))
    const args = threadMcpArguments('claude', ['--permission-prompt-tool', 'stdio'], 'bridge', launch, denied, undefined, ['Bash'])
    expect(args).toContain('--strict-mcp-config')
    expect(args.filter(a => a === '--mcp-config')).toHaveLength(1)
    expect(args[args.indexOf('--permission-prompt-tool') + 1]).toBe('stdio')
    expect(attached(args)).toEqual(['ado-2', 'oxespace-delegation'])
    expect(launch.env).toEqual({ ADO2_HEADER: 'second-private' })
    expect(args.join(' ')).not.toContain('private')
    expect(args[args.indexOf('--disallowedTools') + 1]).toBe('mcp__ado,mcp__ado-2__write,Bash')
    expect(managed.servers).toHaveLength(3)
    expect(managed.env.ADO_TOKEN).toBe('first-private')
  })

  it('keeps the bridge and omits managed secrets when the explicit list is empty', () => {
    const launch = claudeMcpProfile(root, managed, [], false, profile([]))
    const args = threadMcpArguments('claude', [], 'bridge', launch)
    expect(launch.env).toEqual({})
    expect(args).toContain('--strict-mcp-config')
    expect(attached(args)).toEqual(['oxespace-delegation'])
  })

  it('preserves the narrower read-only surface even when a writable server is listed', () => {
    const launch = claudeMcpProfile(root, managed, [], true, profile(['browser']))
    const input = ['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}']
    expect(launch.env).toEqual({})
    expect(threadMcpArguments('claude', input, 'bridge', launch)).toEqual(threadMcpArguments('claude', input, 'bridge'))
  })

  it('rejects unavailable, ambiguous, malformed or stale configuration without echoing it', () => {
    for (const raw of ['{', '', JSON.stringify({ rootPath: '.', servers: [] }),
      JSON.stringify({ rootPath: root, servers: [], command: 'untrusted' }),
      profile(['missing-secret']), profile(['ado', 'ado']), profile(['*']), profile(['oxespace-delegation'])]) {
      expect(() => claudeMcpProfile(root, managed, [], false, raw)).toThrow(/^Invalid OXESPACE_CLAUDE_MCP_PROFILE\. Check rootPath and enabled, trusted server keys\.$/)
    }
    const duplicate = { ...managed, servers: [...managed.servers, managed.servers[0]] }
    expect(() => claudeMcpProfile(root, duplicate, [], false, profile(['ado']))).toThrow('Invalid')
    expect(() => claudeMcpProfile(root, { ...managed, env: {} }, [], false, profile(['ado']))).toThrow('Invalid')
  })
})
