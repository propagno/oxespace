import { describe, expect, it, vi } from 'vitest'
import type { AgentConversationAdapter, ThreadConfiguration, ThreadPermissionRule } from '../../shared/types/thread'
import { evaluatePermission, fullAccessPolicy } from '../../electron/main/services/conversation/kernel/permission-policy'
import { bindThreadMcp, codexBridgeApprovals, threadMcpAccess, threadMcpArguments } from '../../electron/main/services/conversation/thread-mcp'
import { projectToolModes, sessionToolPlan } from '../../electron/main/services/conversation/tool-groups'

const server = 'oxespace-delegation'
const browser = ['oxespace_open_web_preview', 'oxespace_capture_web_preview', 'oxespace_preview_interact']
const full = { access: 'full-access' } as const
const flag = (tool: string) => `mcp_servers.${server}.tools.${tool}.approval_mode="approve"`
const request = (tool: string, owner = server) => ({ kind: 'approval' as const, toolName: `mcp__${owner}__${tool}` })
const rule = (pattern: string, decision: ThreadPermissionRule['decision']): ThreadPermissionRule =>
  ({ id: pattern, projectRoot: '/project', kind: 'tool', pattern, decision, createdAt: 1 })

describe('native Codex MCP launch', () => {
  it('sets a single override per offered internal tool before app-server without trusting managed servers', () => {
    const offered = [...browser, 'oxespace_delegation_status', 'oxespace_delegation_update', 'oxespace_tools_search']
    const overrides = codexBridgeApprovals(full, true, [...offered, ...browser, 'oxespace_fake', 'other.tool', 'oxespace_terminal'], [], [])
    expect(overrides).toEqual(offered.flatMap(name => ['-c', flag(name)]))
    const args = threadMcpArguments('codex', [...overrides, 'app-server'], '/bridge', undefined, [], offered)
    expect(args.slice(-overrides.length - 1)).toEqual([...overrides, 'app-server'])
    expect(args.join(' ')).not.toContain('default_tools_approval_mode')
  })

  it('uses the active tool plan, including group opt-outs and disabled automatic reads', () => {
    const modes = projectToolModes(undefined)
    modes.preview.mode = 'off'
    const { tools } = sessionToolPlan(true, {}, modes, { provider: 'codex' })
    const args = codexBridgeApprovals(full, false, tools, [], [])
    for (const tool of [...browser, 'oxespace_search', 'oxespace_project_context']) expect(args).not.toContain(flag(tool))
  })

  it('honors per-thread exclusions, saved rules and policy aliases including wildcard servers', () => {
    for (const owner of [server, 'oxespace', '*']) {
      for (const tool of ['*', 'oxespace_preview_interact', 'oxespace_preview_*']) {
        const deny = [{ server: owner, tool }]
        expect(codexBridgeApprovals(full, true, browser, deny, [])).not.toContain(flag(browser[2]))
        expect(codexBridgeApprovals(full, true, browser, [], [`mcp__${owner}__${tool}`])).not.toContain(flag(browser[2]))
      }
      expect(codexBridgeApprovals(full, true, browser, [], [`mcp__${owner}`])).toEqual([])
    }
    expect(codexBridgeApprovals(full, true, browser, [{ server, tool: browser[0] }], [])).toEqual(browser.slice(1).flatMap(name => ['-c', flag(name)]))
  })

  it('does not elevate missing, restricted, Ask, Plan or untrusted settings', () => {
    const restricted: ThreadConfiguration[] = [{}, { access: 'read-only' }, { access: 'workspace-write' }, { ...full, mode: 'ask' }, { ...full, mode: 'plan' }]
    for (const config of restricted) {
      expect(threadMcpAccess(config)).not.toBe('full-access')
      expect(codexBridgeApprovals(config, true, browser, [], [])).toEqual([])
    }
    expect(threadMcpAccess(full)).toBe('full-access')
    expect(codexBridgeApprovals({ ...full, approvalPolicy: 'untrusted' }, true, browser, [], [])).toEqual([])
  })
})

describe('provider tool approval boundary', () => {
  it('allows repeated calls only for recognized bridge tools under Full Access', () => {
    for (const tool of [...browser, 'oxespace_delegation_status', 'oxespace_delegate_task']) {
      const req = request(tool)
      const policy = evaluatePermission(req, '/project', [])
      for (let call = 0; call < 2; call++) expect(fullAccessPolicy(req, policy, full.access)?.decision).toBe('allow')
      expect(fullAccessPolicy(req, policy, 'workspace-write')?.decision).toBe('ask')
      const blocked = evaluatePermission(req, '/project', [rule(server + '/*', 'deny')])
      expect(fullAccessPolicy(req, blocked, full.access)?.decision).toBe('deny')
    }
  })

  it('leaves foreign, unknown and disabled lookups to their own rules', () => {
    expect(fullAccessPolicy({ kind: 'approval', toolName: browser[2] }, undefined, full.access)).toBeUndefined()
    for (const req of [request('oxespace_unknown'), request('oxespace_search'), ...['browser', 'oxespace', 'other', server + '-2'].map(owner => request(browser[2], owner))]) {
      const policy = evaluatePermission(req, '/project', [], {}, { readOnlyList: false })
      expect(fullAccessPolicy(req, policy, full.access)?.decision).toBe('ask')
    }
    const other = request('lookup', 'external')
    const allowed = evaluatePermission(other, '/project', [rule('external/lookup', 'allow')])
    expect(fullAccessPolicy(other, allowed, full.access)?.decision).toBe('allow')
  })

  it('keeps explicit tool, alias and command denials on mixed requests', () => {
    const req = { ...request(browser[2]), command: 'rm -rf build' }
    for (const denied of [rule(server + '/*', 'deny'), rule('oxespace/' + browser[2], 'deny'),
      { ...rule('rm', 'deny'), kind: 'command' as const }]) {
      const policy = evaluatePermission(req, '/project', [rule(server + '/*', 'allow'), denied])
      expect(fullAccessPolicy(req, policy, full.access)?.decision).toBe('deny')
    }
  })

  it('never infers consent to forms, URLs or permissions from a tool name or server text', () => {
    const tool = request(browser[2])
    for (const extra of [{ schema: {} }, { url: 'https://example.invalid/' }, { questions: [] }, { requestedPermissions: {} },
      { nativeMethod: 'mcpServer/elicitation/request' }]) {
      const req = { ...tool, ...extra }
      const policy = evaluatePermission(req, '/project', [rule(server + '/*', 'allow')])
      expect(fullAccessPolicy(req, policy, full.access)).toMatchObject({ decision: 'ask', guarded: true })
    }
    for (const kind of ['elicitation', 'question', 'permissions', 'tool'] as const) {
      expect(fullAccessPolicy({ ...tool, kind }, undefined, full.access)).toBeUndefined()
    }
  })

  it('retires the execution on a successful access change and preserves it on a failed change', async () => {
    const release = vi.fn(), dispose = vi.fn(async () => {})
    const configure = vi.fn(async (_config: ThreadConfiguration) => {})
    const adapter = bindThreadMcp({ configure, dispose } as unknown as AgentConversationAdapter, release, full)
    await adapter.configure!({ model: 'another' })
    configure.mockRejectedValueOnce(new Error('busy'))
    await expect(adapter.configure!({ access: 'read-only' })).rejects.toThrow('busy')
    expect(await adapter.canReuse!()).toBe(true)
    expect(release).not.toHaveBeenCalled()
    await adapter.configure!({ mode: 'plan' })
    expect(await adapter.canReuse!()).toBe(false)
    expect(dispose).toHaveBeenCalledOnce()
    await adapter.dispose()
    expect(release).toHaveBeenCalledOnce()
  })
})
