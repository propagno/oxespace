import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AgentConversationAdapter, ConversationThread, ThreadModelCatalog } from '../../shared/types/thread'
import { CodexConversationAdapter, type ConversationTransport } from '../../electron/main/services/conversation/codex-conversation'
import { ThreadModelService } from '../../electron/main/services/conversation/thread-models'
import { projectMcpProfile } from '../../electron/main/services/conversation/claude-mcp-profile'
import type { ManagedMcp } from '../../electron/main/services/conversation/thread-managed-mcp'
import { antigravityMcpServers, bindThreadMcp, threadMcpArguments } from '../../electron/main/services/conversation/thread-mcp'
import { subscriptionEnvironment } from '../../electron/main/services/conversation/process-transport'

const root = resolve('project')
const thread = { id: 'one', provider: 'codex', generation: 1, nativeSessionId: 'native', rootPath: root, accountId: 'A' } as ConversationThread
const missing = 'fake-command-for-catalog-fixture'
function service() {
  const spawn = vi.fn((): ConversationTransport => { throw Error('isolated launcher') })
  return { spawn, models: new ThreadModelService(() => missing, spawn, async () => ({ mayOverride: false })) }
}

describe('live catalog lease', () => {
  it('shares concurrent reads on the original idle RPC and preserves native paging without sending work', async () => {
    const { spawn, models } = service()
    const calls: string[] = []
    let receive = (_chunk: Uint8Array) => {}
    const transport: ConversationTransport = {
      onData: handler => { receive = handler }, onClose: () => {}, close: vi.fn(async () => {}),
      write: line => {
        const { id, method, params } = JSON.parse(line)
        calls.push(method)
        if (id === undefined) return
        const result = method === 'thread/start' ? { thread: { id: 'native' } }
          : method === 'model/list' ? params.cursor ? { data: [{ model: 'second' }] }
            : { data: [{ model: 'first', isDefault: true }], nextCursor: 'page' } : {}
        queueMicrotask(() => receive(Buffer.from(JSON.stringify({ id, result }) + '\n')))
      }
    }
    const adapter = new CodexConversationAdapter(transport)
    await adapter.start({ rootPath: root, nativeSessionId: null }, () => {})
    const release = models.bindCodexCatalog(thread, missing, undefined, session => adapter.idleCatalog(session))
    expect(adapter.idleCatalog('wrong-session')).toBeUndefined()
    const [first, second] = await Promise.all([models.list(thread), models.list(thread, true)])
    expect(first).toBe(second)
    expect(first.models.map(model => model.id)).toEqual(['first', 'second'])
    expect(calls).toEqual(['initialize', 'initialized', 'thread/start', 'model/list', 'model/list'])
    expect(spawn).not.toHaveBeenCalled()
    expect(transport.close).not.toHaveBeenCalled()
    release()
    await adapter.dispose()
    expect(adapter.idleCatalog('native')).toBeUndefined()
    await expect(models.list(thread)).rejects.toThrow('isolated launcher')
    await models.stop()
  })

  it('does not lend the runtime to another principal, generation, project, policy or config home', async () => {
    const { models } = service()
    const read = vi.fn(async () => ({ models: [] }))
    models.bindCodexCatalog(thread, missing, undefined, read)
    for (const changed of [{ id: 'two' }, { generation: 2 }, { rootPath: 'other' }, { accountId: 'B' },
      { access: 'full-access' as const }, { agentProfileId: 'profile' }, { disabledMcpTools: ['app/*'] }]) {
      await expect(models.list({ ...thread, ...changed }, true)).rejects.toThrow('isolated launcher')
    }
    models.bindCodexCatalog(thread, missing, { CODEX_HOME: 'another-account-home' }, read)
    await expect(models.list(thread, true)).rejects.toThrow('isolated launcher')
    expect(read).not.toHaveBeenCalled()
    await models.stop()
  })

  it('discards late results without closing the replacement or retrying a provider turn', async () => {
    const { models, spawn } = service()
    let finish!: (catalog: ThreadModelCatalog) => void
    const release = models.bindCodexCatalog(thread, missing, undefined, () => new Promise(resolve => { finish = resolve }))
    const stale = models.list(thread)
    const current = vi.fn(async () => ({ models: [] }))
    models.bindCodexCatalog(thread, missing, undefined, current)
    release()
    finish({ models: [] })
    await expect(stale).rejects.toThrow('session changed')
    await models.list(thread)
    expect(current).toHaveBeenCalledOnce()
    expect(spawn).not.toHaveBeenCalled()
    await models.stop()
  })

  it('releases the MCP lease once even on concurrent failing closes', async () => {
    const dispose = vi.fn(async () => { throw Error('closing') })
    const release = vi.fn()
    const adapter = bindThreadMcp({ dispose } as unknown as AgentConversationAdapter, release)
    const first = adapter.dispose()
    expect(adapter.dispose()).toBe(first)
    await expect(first).rejects.toThrow('closing')
    expect(dispose).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledOnce()
  })
})

describe('provider-specific managed server profiles', () => {
  const managed: ManagedMcp = { env: { ADO_PRIVATE_TOKEN: 'test-private' }, servers: [
    { key: 'ado', command: 'node', args: ['sensitive-args'], transport: 'stdio', env: { ADO_PRIVATE_TOKEN: 'ADO_PRIVATE_TOKEN' }, headers: {} },
    { key: 'docs', transport: 'http', url: 'https://docs.invalid', env: {}, headers: {} },
    { key: 'browser', command: 'browser', transport: 'stdio', env: {}, headers: {} }
  ] }
  const profile = JSON.stringify({ rootPath: root, servers: ['ado', 'browser'] })
  const denied = [{ server: 'ado', tool: '*' }]

  it('disables omitted Codex servers with a transport declaration and no arguments or secret references', () => {
    const launch = projectMcpProfile('codex', root, managed, denied, false, profile)
    const args = threadMcpArguments('codex', [], '/bridge', launch, denied)
    expect(launch.env).toEqual({})
    expect(args).toContain('mcp_servers.ado.command="oxespace-disabled-mcp"')
    expect(args).toContain('mcp_servers.ado.enabled=false')
    expect(args).toContain('mcp_servers.docs.enabled=false')
    expect(args).toContain('mcp_servers.browser.command="browser"')
    expect(args.filter(arg => arg.startsWith('mcp_servers.ado.'))).toEqual([
      'mcp_servers.ado.command="oxespace-disabled-mcp"', 'mcp_servers.ado.enabled=false'
    ])
    expect(args.join(' ')).not.toMatch(/ADO_PRIVATE_TOKEN|sensitive-args|test-private|docs\.invalid/)
    expect(managed.servers).toHaveLength(3)
  })

  it('keeps the ACP read-only bridge, honors denials and limits selection to an exact root', () => {
    const launch = projectMcpProfile('antigravity', root, managed, denied, false, profile)
    expect(antigravityMcpServers('bridge', {}, 'workspace-write', launch).map(s => s.name)).toEqual(['oxespace-delegation', 'browser'])
    expect(projectMcpProfile('antigravity', root, managed, [], true, profile)).toEqual({ servers: [], env: {} })
    expect(projectMcpProfile('codex', resolve(root, 'sub'), managed, [], false, profile)).toBe(managed)
    expect(projectMcpProfile('codex', root, managed, [], false, undefined)).toBe(managed)
    expect(() => projectMcpProfile('codex', root, managed, [], false, 'bad')).toThrow('Invalid OXESPACE_CODEX_MCP_PROFILE')
    expect(subscriptionEnvironment({ OXESPACE_CODEX_MCP_PROFILE: profile, OXESPACE_ANTIGRAVITY_MCP_PROFILE: profile })).toEqual({})
  })
})
