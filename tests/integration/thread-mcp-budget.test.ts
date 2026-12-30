import { describe, expect, it, vi } from 'vitest'
// Loaded through the registry, as the app does: the handlers and the registry import each other.
import { TOOL_REGISTRY } from '../../electron/main/mcp-internal/tool-registry'
import { toolDefinitionChars, toolNameChars } from '../../electron/main/mcp-internal/tool-cost'
import { projectToolModes, sessionToolPlan, type ProjectToolModes } from '../../electron/main/services/conversation/tool-groups'
import { MCP_TOOL_GROUPS } from '../../electron/main/services/conversation/thread-mcp'
import { openInMemoryDatabase } from '../../electron/main/db'
import {
  OPTIONAL_THREAD_TOOL_GROUPS, THREAD_MCP_TOOLS, THREAD_TOOL_GROUPS, threadMcpArguments, threadToolList, threadToolRoles, toolSearchEnvironment
} from '../../electron/main/services/conversation/thread-mcp'


/** What a provider receives for each tool on every request, measured like Settings › Tools. */
const definitionChars = (names: readonly string[]): number => toolDefinitionChars(TOOL_REGISTRY, names)

function bridgeTools(args: string[]): string[] {
  const config = JSON.parse(args[args.indexOf('--mcp-config') + 1]) as { mcpServers: Record<string, { args: string[] }> }
  return JSON.parse(config.mcpServers['oxespace-delegation'].args[2]) as string[]
}

describe('Thread MCP token budget', () => {
  it('offers every registered Thread tool through exactly the groups', () => {
    const registered = new Set(TOOL_REGISTRY.map(entry => entry.descriptor.name))
    for (const name of THREAD_MCP_TOOLS) expect(registered.has(name), name).toBe(true)
    expect(new Set(Object.values(THREAD_TOOL_GROUPS).flat())).toEqual(new Set(THREAD_MCP_TOOLS))
  })

  it('sends a plain conversation at most a fifth of the tool definitions, and under 9,000 characters', () => {
    const core = definitionChars(threadToolList())
    const all = definitionChars(THREAD_MCP_TOOLS)
    expect(core).toBeLessThanOrEqual(9000)
    expect(core / all).toBeLessThanOrEqual(0.2)
  })

  it('adds the team and worker groups only for those roles, and optional groups only when the project asks', () => {
    expect(threadToolList()).toEqual([...THREAD_TOOL_GROUPS.core])
    expect(threadToolList({ team: true })).toEqual(expect.arrayContaining([...THREAD_TOOL_GROUPS.team]))
    expect(threadToolList({ team: true })).not.toContain('oxespace_delegation_update')
    expect(threadToolList({ channel: true })).toEqual([...THREAD_TOOL_GROUPS.core, 'oxespace_channel_work'])
    expect(threadToolList({ worker: true })).toEqual(expect.arrayContaining([...THREAD_TOOL_GROUPS.worker]))
    expect(threadToolList({}, ['data', 'unknown'])).toEqual(expect.arrayContaining([...THREAD_TOOL_GROUPS.data]))
    expect(threadToolList({}, ['data'])).not.toContain('oxespace_delegate_task')
    const everything = threadToolList({ team: true, worker: true, channel: true }, OPTIONAL_THREAD_TOOL_GROUPS)
    expect(new Set(everything)).toEqual(new Set(THREAD_MCP_TOOLS))
    expect(new Set(everything).size).toBe(everything.length)
  })

  it('gives the bridge the conversation tool list, and read-only only its lookups', () => {
    expect(bridgeTools(threadMcpArguments('claude', ['--print'], '/bridge.cjs', undefined, [], threadToolList()))).toEqual(threadToolList())
    const readOnly = threadMcpArguments('claude', ['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'], '/bridge.cjs', undefined, [], threadToolList())
    const lookups = bridgeTools(readOnly)
    expect(lookups).toContain('oxespace_project_context')
    expect(lookups).not.toContain('oxespace_memory_remember')
    const codex = threadMcpArguments('codex', ['app-server'], '/bridge.cjs', undefined, [], threadToolList())
    expect(codex.join(' ')).toContain('oxespace_project_context')
    expect(codex.join(' ')).not.toContain('oxespace_delegate_task')
  })

  it('finds a conversation’s roles in the database', () => {
    const db = openInMemoryDatabase()
    try {
      expect(threadToolRoles(db, 'plain')).toEqual({ team: false, worker: false, channel: false })
      expect(threadToolRoles({ prepare: () => { throw Error('no such table') } }, 'plain')).toEqual({ team: false, worker: false, channel: false })
      const answers = (match: string) => ({ prepare: (sql: string) => ({ get: () => sql.includes(match) ? { 1: 1 } : undefined }) })
      expect(threadToolRoles(answers('agent_team_execution_links'), 'member')).toEqual({ team: true, worker: false, channel: false })
      expect(threadToolRoles(answers('destinationThreadId'), 'delegated')).toEqual({ team: false, worker: true, channel: false })
      expect(threadToolRoles(answers('FROM work_tasks'), 'task')).toEqual({ team: false, worker: true, channel: false })
      expect(threadToolRoles(answers('supervisor_thread_id'), 'supervisor')).toEqual({ team: false, worker: true, channel: false })
      expect(threadToolRoles(answers('FROM channel_members'), 'lane')).toEqual({ team: false, worker: false, channel: true })
    } finally { db.close() }
  })

  it('turns on Claude tool search unless the person set it', () => {
    expect(toolSearchEnvironment('claude', {})).toEqual({ ENABLE_TOOL_SEARCH: 'true' })
    expect(toolSearchEnvironment('claude', { ENABLE_TOOL_SEARCH: 'false' })).toEqual({})
    expect(toolSearchEnvironment('codex', {})).toEqual({})
  })
})

/**
 * T8: what tool groups on demand cost (B7.2, B2.2). Claude lists a deferred tool by its full name, server prefix
 * included, until it loads the definition; Codex pays a group's definitions once the group is on.
 */
describe('tool groups on demand: measured cost (T8)', () => {
  const defaults = projectToolModes(undefined)
  const asClaudeLists = (tools: readonly string[]) => toolNameChars(tools.map(tool => `mcp__oxespace-delegation__${tool}`))
  // What a 1.3 plain conversation paid for core's definitions, as measured in CI (docs/validation/tool-groups-cost-1.4.md,
  // "core | 12 | 5,978"). R1 removed the oxespace_code_* tools from core, so today's core is no longer the 1.3 bar the title names.
  const CORE_1_3_CHARS = 5_978

  it('offers Claude every group on demand for less than a 1.3 plain conversation paid for core alone', () => {
    // Measured in a real session (docs/validation/tool-groups-cost-1.4.md): the 72 deferred names cost 1,686 tokens,
    // core's definitions 2,728. Comparing characters keeps the check independent of the tokenizer.
    const conversation = sessionToolPlan(true, {}, defaults)
    expect(new Set(conversation.tools)).toEqual(new Set([...THREAD_TOOL_GROUPS.core, ...OPTIONAL_THREAD_TOOL_GROUPS.flatMap(group => THREAD_TOOL_GROUPS[group])]))
    expect(asClaudeLists(conversation.tools)).toBeLessThan(CORE_1_3_CHARS)
    const terminal = sessionToolPlan(true, { code: true }, defaults)
    expect(asClaudeLists(terminal.tools)).toBeLessThan(CORE_1_3_CHARS + definitionChars(MCP_TOOL_GROUPS.code))
  })

  it('keeps a conversation without tool search (Claude with auto:N or false) that turns nothing on within today\'s budget', () => {
    const plain = sessionToolPlan(false, {}, defaults)
    expect(plain.tools).toEqual([...THREAD_TOOL_GROUPS.core, ...THREAD_TOOL_GROUPS.preview, 'oxespace_tools_enable'])
    expect(definitionChars(plain.tools)).toBeLessThanOrEqual(9000)
  })

  // What a group's definitions cost once loaded (Codex as it needs them, Claude without tool search once turned on). A group may only grow past its line here on
  // purpose: raise the line in the same change and say why.
  // OXE-108 moved the preview tools from docs to preview, with docs' line; docs holds nothing now.
  // Orchestration grew from 13,500 to 16,500 to add oxespace_delegation_open, oxespace_oxeagents, and oxespace_oxeagent_open,
  // and to 17,500 to add channel CRUD actions (create/update/delete/members/pause_chain) on oxespace_channels_change.
  const CODEX_GROUP_BUDGET = { factory: 6_500, orchestration: 17_500, data: 6_700, preview: 4_400, app: 21_000, code: 11_500 } as const

  it('measures what each group costs Codex once it is on, against its own budget', () => {
    for (const [group, budget] of Object.entries(CODEX_GROUP_BUDGET)) {
      const chars = definitionChars(MCP_TOOL_GROUPS[group as keyof typeof MCP_TOOL_GROUPS])
      expect(chars, group).toBeGreaterThan(0)
      expect(chars, `${group}: ${chars} characters`).toBeLessThanOrEqual(budget)
    }
  })

  it('never offers a group the project turned off, on either provider', () => {
    const off = Object.fromEntries(Object.keys(defaults).map(group => [group, { mode: 'off', source: 'project' }])) as ProjectToolModes
    for (const toolSearch of [true, false]) expect(sessionToolPlan(toolSearch, {}, off)).toEqual({ tools: [...THREAD_TOOL_GROUPS.core], enableable: {} })
  })
})
