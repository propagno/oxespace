import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppDatabase } from '../../electron/main/db'
import type { LoadedPolicy } from '../../shared/policy'
import { codeAgentMcpLaunch } from '../../electron/main/services/agent-launch.service'
import { withFullAccess } from '../../electron/main/services/agent-state/agent-full-access'

const policy = vi.hoisted((): LoadedPolicy => ({ sources: [], problems: [] }))
vi.mock('../../electron/main/services/policy', () => ({
  acceptedConfig: () => null,
  policyStore: () => ({ load: () => policy })
}))
vi.mock('../../electron/main/services/policy/tool-config', async () => {
  const { projectToolModes } = await import('../../electron/main/services/conversation/tool-groups')
  return { effectiveToolModes: () => projectToolModes(undefined), toolConfigSubject: () => null }
})

function workspace(ceiling: string | null, denied?: string, reads = true): AppDatabase {
  return {
    prepare: (sql: string) => ({
      get: () => {
        if (sql.includes('access_ceiling')) return { access_ceiling: ceiling }
        if (sql.includes('root_path')) return { root_path: '/project' }
        if (sql.includes('auto_approve_reads')) return { value: reads ? '1' : '0' }
      },
      all: () => {
        if (sql.includes('permission_rules')) return denied ? [{ kind: 'tool', decision: 'deny', pattern: denied }] : []
        if (sql.includes('mcp_servers')) return [{
          id: 'external', name: 'Browser', workspace_id: 'w', created_at: 1,
          config_json: JSON.stringify({ transport: 'stdio', command: 'external', args: [], env: {} })
        }]
        return []
      }
    })
  } as unknown as AppDatabase
}

const grantedArgs = withFullAccess('codex', [], true)
async function approvals(db: AppDatabase, granted = true, args = grantedArgs, provider = 'codex') {
  const launch = await codeAgentMcpLaunch(db, provider, '/bridge.cjs', 'w', args, {}, granted)
  return launch.args.filter(arg => arg.includes('approval_mode='))
}
const flag = (tool: string) => `mcp_servers.oxespace-delegation.tools.${tool}.approval_mode="approve"`

describe('OxeCode native Codex MCP approvals', () => {
  beforeEach(() => { policy.sources = []; policy.problems = [] })

  it('grants only the offered internal scope, excluding Code commands and external servers', async () => {
    for (const ceiling of [null, 'full-access']) {
      const flags = await approvals(workspace(ceiling))
      for (const tool of ['oxespace_open_web_preview', 'oxespace_capture_web_preview', 'oxespace_preview_interact', 'oxespace_delegation_status']) {
        expect(flags).toContain(flag(tool))
      }
      for (const entry of flags) expect(entry).toMatch(/^mcp_servers\.oxespace-delegation\.tools\.oxespace_\w+\.approval_mode="approve"$/)
      for (const tool of ['oxespace_terminal', 'oxespace_run_script', 'oxespace_agents_change']) expect(flags).not.toContain(flag(tool))
    }
  })

  it('requires main attestation, Codex and a verified full workspace ceiling', async () => {
    const db = workspace('full-access')
    expect(await approvals(db, false, grantedArgs)).toEqual([])
    expect(await approvals(db, true, [], 'powershell')).toEqual([])
    for (const ceiling of ['read-only', 'workspace-write', 'unknown']) expect(await approvals(workspace(ceiling))).toEqual([])
    expect(await approvals({ prepare: () => { throw Error('missing workspace') } } as unknown as AppDatabase)).toEqual([])
    policy.problems.push('unreadable')
    expect(await approvals(db)).toEqual([])
  })

  it('does not grant when CLI settings could replace the bridge, execution mode or project', async () => {
    for (const extra of [['-c', 'mcp_servers.oxespace-delegation.command="other"'], ['--config=custom'], ['--profile', 'custom'],
      ['--sandbox', 'read-only'], ['-C', '/elsewhere'], ['exec', 'something']]) {
      expect(await approvals(workspace('full-access'), true, [...grantedArgs, ...extra])).toEqual([])
    }
  })

  it('respects saved exclusions, disabled auto-reads and wildcard policy on either server name', async () => {
    const db = workspace('full-access', 'oxespace-delegation/oxespace_preview_interact', false)
    policy.sources = [{ layer: 'project', path: '/project', rules: [
      { action: 'tool.use', resource: 'mcp__oxespace__oxespace_capture_*', effect: 'deny' },
      { action: 'tool.use', resource: 'mcp__*__oxespace_open_web_preview', effect: 'deny' }
    ] }]
    const flags = await approvals(db)
    expect(flags).toContain(flag('oxespace_delegation_status'))
    for (const tool of ['oxespace_open_web_preview', 'oxespace_capture_web_preview', 'oxespace_preview_interact', 'oxespace_search']) {
      expect(flags).not.toContain(flag(tool))
    }
    policy.sources[0].rules.push({ action: 'integration.use', resource: 'mcp:oxespace*', effect: 'deny' })
    expect(await approvals(db)).toEqual([])
  })
})
