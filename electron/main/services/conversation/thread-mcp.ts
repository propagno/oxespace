import { agentMcpArguments } from '../agent-launch.service'
import { bridgePlanFlags } from '../../mcp-internal/bridge-plan'
import { claudeMcpEntries, codexMcpArguments, type ManagedMcp } from './thread-managed-mcp'
import { matchesResource } from '../../../../shared/policy'
import { AGENT_HISTORY_LOOKUPS, DELEGATED_WORKER_COORDINATION_TOOLS, AUTO_APPROVED_LOOKUPS, OXESPACE_BRIDGE_KEY, THREAD_READ_ONLY_MCP_TOOLS, isOxespaceReadOnlyTool } from './read-only-mcp-tools'
import { isBridgeTool } from './kernel/permission-policy'
import type { ConversationThread, AgentConversationAdapter, ThreadConfiguration, ThreadEvent, ThreadPermissionRule, ThreadProvider, ThreadSnapshot } from '../../../../shared/types/thread'
import type { AntigravityMcpServer } from './antigravity-conversation'

export interface ThreadMcpBindings {
  bridge: string
  prepare(thread: ConversationThread): Promise<Record<string, string>>
  end(threadId: string, executionId?: string): void
  observed?(thread: ConversationThread): void
  memoryEvent?(snapshot: ThreadSnapshot, event: ThreadEvent): void
}

// Thread receives the OXESpace tools that work from a conversation. Tools that
// operate on Code panes, scripts, background jobs or worktrees of a Code
// workspace are not offered: listing a tool an agent can never call successfully
// only wastes its turns. Provider approvals never replace the internal
// handler's access checks and confirmations.
//
// Every tool definition the bridge lists is sent with every model request, so a
// conversation gets only the core group, the groups its role needs, and the
// groups the project turns on with `thread.tools` in oxe.yaml.
export const THREAD_TOOL_GROUPS = {
  /** Every conversation: context lookups. */
  core: ['oxespace_capabilities', 'oxespace_project_context', 'oxespace_operations'],
  /** A team member's conversation. */
  team: [],
  /** A channel member's conversation (Channels beta): its work tool, answering only while it has a running task. */
  channel: ['oxespace_channel_work'],
  /** A conversation that runs a delegation or an Agent Work task, or supervises a Work run. */
  worker: ['oxespace_execution_context', 'oxespace_delegation_context', 'oxespace_delegation_update', 'oxespace_delegation_checkpoint',
    'oxespace_delegation_message', 'oxespace_delegation_inbox', 'oxespace_delegation_acknowledge', 'oxespace_delegation_result',
    'oxespace_delegation_status', 'oxespace_work_status', 'oxespace_work_result', 'oxespace_work_message', 'oxespace_work_cancel'],
  factory: ['oxespace_factory', 'oxespace_factory_plan', 'oxespace_factory_control', 'oxespace_factory_delivery'],
  /** Starting other agents and conversations. */
  orchestration: ['oxespace_list_agents', 'oxespace_list_workspaces', 'oxespace_delegation_targets', 'oxespace_delegation_preflight',
    'oxespace_delegation_open', 'oxespace_delegate_task', 'oxespace_delegation_status', 'oxespace_delegation_inbox', 'oxespace_delegation_result', 'oxespace_delegation_control',
    'oxespace_work_plan', 'oxespace_work_status', 'oxespace_work_result', 'oxespace_work_message', 'oxespace_work_cancel',
    'oxespace_oxeagents', 'oxespace_oxeagent_open',
    'oxespace_thread_create', 'oxespace_thread_send', 'oxespace_thread_read', 'oxespace_quality_check', 'oxespace_channels', 'oxespace_channels_change'],
  /** Database and container access; every data read and change is approved by a person inside OxeQuery. */
  data: ['oxespace_db_connections', 'oxespace_db_describe', 'oxespace_db_query', 'oxespace_mongo_find', 'oxespace_mongo_aggregate',
    'oxespace_db_execute', 'oxespace_mongo_write', 'oxespace_containers_list', 'oxespace_container_logs', 'oxespace_container_action',
    'oxespace_db_explain', 'oxespace_db_activity'],
  /** Documentation tools. Empty since the previews moved to `preview` (OXE-108); kept so saved configurations still read. */
  docs: [],
  /** Web Preview and Android devices: open, capture and drive a preview, take a device screenshot. On by default. */
  preview: ['oxespace_open_web_preview', 'oxespace_capture_web_preview', 'oxespace_preview_interact', 'oxespace_device_screenshot'],
  /** Android emulator and app lifecycle: start an AVD, install an APK, launch an app and tail logcat. */
  android: ['oxespace_android_avd_start', 'oxespace_android_apk_install', 'oxespace_android_app_launch', 'oxespace_android_logcat_tail'],
  /** The app itself: Git, GitHub, Threads, skills, MCP servers, search and usage.
   * Changes: each action is recorded; pushes, pull requests, releases and the like are approved by a person. */
  app: [...AGENT_HISTORY_LOOKUPS, 'oxespace_git', 'oxespace_github', 'oxespace_threads', 'oxespace_skills',
    'oxespace_mcp_servers', 'oxespace_search', 'oxespace_usage', 'oxespace_settings', 'oxespace_diagnostics',
    'oxespace_git_change', 'oxespace_github_change', 'oxespace_threads_change', 'oxespace_skills_change',
    'oxespace_workspace_change', 'oxespace_mcp_servers_change']
} as const satisfies Record<string, readonly string[]>

export type ThreadToolGroup = keyof typeof THREAD_TOOL_GROUPS

/**
 * An agent in a Code terminal: panes, terminals, scripts, background jobs, worktrees, tasks, agents and integration.
 * Always on there, never offered to an OxeChat conversation.
 */
export const CODE_TOOL_GROUP = ['oxespace_list_panes', 'oxespace_terminal', 'oxespace_list_scripts', 'oxespace_run_script',
  'oxespace_list_background_jobs', 'oxespace_get_job_output', 'oxespace_stop_background_job', 'oxespace_list_worktrees',
  'oxespace_create_worktree', 'oxespace_remove_worktree', 'oxespace_tasks', 'oxespace_tasks_change', 'oxespace_agents',
  'oxespace_agents_change', 'oxespace_integration'] as const

/**
 * What an agent in a Code terminal starts with (T8, about 2.2k chars): its panes, terminal, scripts and jobs. The rest
 * of the Code tools (worktrees, tasks, agents, integrations, about 8.1k) wait for oxespace_tools_enable { group: "code" },
 * or come through tool search, so the agent starts within the 9,000-char budget.
 */
export const CODE_START_TOOLS = ['oxespace_list_panes', 'oxespace_terminal', 'oxespace_list_scripts', 'oxespace_run_script',
  'oxespace_list_background_jobs', 'oxespace_get_job_output'] as const satisfies readonly (typeof CODE_TOOL_GROUP[number])[]
export const CODE_ON_DEMAND_TOOLS: string[] = CODE_TOOL_GROUP.filter(tool => !(CODE_START_TOOLS as readonly string[]).includes(tool))

/** Every group of OXESpace tools, the Code terminal's included (Settings › Tools lists these). */
export const MCP_TOOL_GROUPS = { ...THREAD_TOOL_GROUPS, code: CODE_TOOL_GROUP } as const satisfies Record<string, readonly string[]>
/** Groups a project can turn on in oxe.yaml; core is always on and roles are detected. */
export const OPTIONAL_THREAD_TOOL_GROUPS: ThreadToolGroup[] = ['factory', 'orchestration', 'data', 'docs', 'preview', 'android', 'app']

/** Every tool a Thread can be given. */
export const THREAD_MCP_TOOLS: string[] = [...new Set(Object.values(THREAD_TOOL_GROUPS).flat())]

export { THREAD_READ_ONLY_MCP_TOOLS } from './read-only-mcp-tools'

/** The role a conversation has when it starts, which decides the groups it needs. */
export interface ThreadToolRoles { team?: boolean; worker?: boolean; channel?: boolean }

/** The tools a conversation gets: core, the groups of its roles, and the groups its project turned on. */
export function threadToolList(roles: ThreadToolRoles = {}, optIn: readonly string[] = []): string[] {
  const groups: ThreadToolGroup[] = ['core', ...(roles.team ? ['team' as const] : []), ...(roles.worker ? ['worker' as const] : []), ...(roles.channel ? ['channel' as const] : []),
    ...OPTIONAL_THREAD_TOOL_GROUPS.filter(group => optIn.includes(group))]
  return [...new Set(groups.flatMap(group => THREAD_TOOL_GROUPS[group]))]
}

interface RoleDatabase { prepare(sql: string): { get(...params: unknown[]): unknown } }

const ROLE_CACHE_TTL_MS = 30_000
const roleCacheByDb = new WeakMap<RoleDatabase, Map<string, { roles: ThreadToolRoles; expiresAt: number }>>()

/** Team membership, a delegation or Work task this conversation runs, or a Work run it supervises. */
export function threadToolRoles(db: RoleDatabase, threadId: string): ThreadToolRoles {
  const now = Date.now()
  let perDb = roleCacheByDb.get(db)
  if (!perDb) { perDb = new Map(); roleCacheByDb.set(db, perDb) }
  const cached = perDb.get(threadId)
  if (cached && cached.expiresAt > now) return cached.roles
  const has = (sql: string): boolean => { try { return Boolean(db.prepare(sql).get(threadId)) } catch { return false } }
  const roles: ThreadToolRoles = {
    team: has(`SELECT 1 FROM agent_team_execution_links l JOIN agent_team_members m ON m.id=l.member_id
      WHERE l.owner_kind='thread' AND l.owner_id=? AND m.archived=0 LIMIT 1`),
    worker: has("SELECT 1 FROM delegations WHERE json_extract(payload, '$.destinationThreadId')=? LIMIT 1")
      || has('SELECT 1 FROM work_tasks WHERE thread_id=? LIMIT 1')
      || has('SELECT 1 FROM work_runs WHERE supervisor_thread_id=? LIMIT 1'),
    channel: has('SELECT 1 FROM channel_members WHERE thread_id=? LIMIT 1')
  }
  if (perDb.size >= 256) {
    const oldest = perDb.keys().next().value
    if (oldest !== undefined) perDb.delete(oldest)
  }
  perDb.set(threadId, { roles, expiresAt: now + ROLE_CACHE_TTL_MS })
  return roles
}

/**
 * Claude loads an MCP tool's definition only when it needs it, instead of
 * sending every definition with every request, once they pass 5% of the
 * context. A value the person set is kept.
 */
export function toolSearchEnvironment(provider: ThreadProvider, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  // `true`, not `auto:N`: measured in T8, `auto:5` loaded every definition on a large context window (+21.7k tokens
  // for a plain conversation), while `true` defers them and costs less than 1.3's core group did.
  return provider === 'claude' && source.ENABLE_TOOL_SEARCH === undefined ? { ENABLE_TOOL_SEARCH: 'true' } : {}
}

/** The empty strict configuration Claude receives for a read-only conversation. */
const READ_ONLY_EMPTY_MCP = '{"mcpServers":{}}'

/** An MCP tool a deny rule removes before the session starts; `tool` is `*` for a whole server. */
export interface DeniedMcpTool { server: string; tool: string }

/** Deny rules of kind `tool` (`server/tool` or `server/*`) as launch exclusions. */
export function deniedMcpTools(rules: Pick<ThreadPermissionRule, 'kind' | 'decision' | 'pattern'>[]): DeniedMcpTool[] {
  return rules.filter(rule => rule.kind === 'tool' && rule.decision === 'deny').flatMap(rule => {
    const [server, tool] = rule.pattern.split('/')
    return server === 'oxespace' ? [{ server, tool }, { server: OXESPACE_BRIDGE_KEY, tool }] : [{ server, tool }]
  }).filter(rule => rule.server && rule.tool)
}

/**
 * Claude hides denied tools with --disallowedTools (`mcp__server` for a whole
 * server). Codex can only be told about servers OXESpace itself attaches, so
 * the exclusion reaches the OXESpace bridge and managed servers; the approval
 * policy still declines the rest when the provider asks.
 */
function exclusionArguments(provider: 'claude' | 'codex', denied: DeniedMcpTool[], codexServers: string[], deniedTools: readonly string[] = [], tools: readonly string[] = []): string[] {
  const byPolicy = policyExclusions(deniedTools, tools)
  if (provider === 'claude') {
    // Built-in tools a policy denies by name join the MCP exclusions in the one flag Claude reads.
    const names = [...new Set([...[...denied, ...byPolicy.mcp].map(rule => rule.tool === '*' ? `mcp__${rule.server}` : `mcp__${rule.server}__${rule.tool}`), ...byPolicy.builtIn])]
    return names.length ? ['--disallowedTools', names.join(',')] : []
  }
  // Codex has no flag for names: MCP tools a policy denies join the per-server exclusions.
  if (!denied.length && !byPolicy.mcp.length) return []
  const out: string[] = []
  for (const server of codexServers) {
    const rules = [...denied, ...byPolicy.mcp].filter(rule => rule.server === server)
    if (rules.some(rule => rule.tool === '*')) out.push('-c', `mcp_servers.${server}.enabled=false`)
    else if (rules.length) out.push('-c', `mcp_servers.${server}.disabled_tools=${JSON.stringify([...new Set(rules.map(rule => rule.tool))])}`)
  }
  return out
}

/**
 * Splits the tool names a policy denies into built-in names (Claude only) and per-server MCP rules, matched the way
 * Claude and `tools/call` match them: a whole server (`mcp__github`, `mcp__github__*`) or one tool. The OXESpace server
 * also answers to `oxespace`, its key in Code terminals, and a partial wildcard over its tools (`mcp__oxespace__oxespace_db_*`)
 * is resolved against the tools this conversation offers. Another server's partial wildcard is left to approvals,
 * since its tools are not known at launch.
 */
function policyExclusions(deniedTools: readonly string[], tools: readonly string[]): { builtIn: string[]; mcp: DeniedMcpTool[] } {
  const builtIn: string[] = [], mcp: DeniedMcpTool[] = []
  for (const name of deniedTools) {
    const match = /^mcp__(.+?)(?:__(.+))?$/i.exec(name)
    if (!match) { builtIn.push(name); continue }
    if (match[1].includes('*')) continue
    const server = match[1].toLowerCase() === 'oxespace' ? 'oxespace-delegation' : match[1]
    const tool = match[2] ?? '*'
    if (tool === '*' || !tool.includes('*')) mcp.push({ server, tool })
    else if (server === 'oxespace-delegation') for (const known of tools) if (matchesResource(tool, known)) mcp.push({ server, tool: known })
  }
  return { builtIn, mcp }
}

/** Read-only substitutes inherit group membership without advertising the mutable tool. */
export const READ_ONLY_SUBSTITUTES: ReadonlyMap<string, string> = new Map([
  ['oxespace_operation_read', 'oxespace_operations']
])

function readOnlyToolsForSession(tools: readonly string[], roles?: ThreadToolRoles, app?: readonly string[]): string[] {
  // Strict sessions cannot enable an on-demand group. Keep Agent history reachable unless app is off.
  const isWorker = roles?.worker ?? (tools !== THREAD_MCP_TOOLS && tools.includes('oxespace_delegation_context'))
  if (app) tools = [...tools, ...AGENT_HISTORY_LOOKUPS.filter(name => app.includes(name))]
  // A channel member works read-only; its channel tool only talks to the channel, never writes to the project.
  const channel = roles?.channel ? ['oxespace_channel_work'] : []
  const allowed = isWorker ? [...THREAD_READ_ONLY_MCP_TOOLS, ...DELEGATED_WORKER_COORDINATION_TOOLS, ...channel] : [...THREAD_READ_ONLY_MCP_TOOLS, ...channel]
  return [...new Set(allowed)].filter(tool => tools.includes(tool) || (READ_ONLY_SUBSTITUTES.has(tool) && tools.includes(READ_ONLY_SUBSTITUTES.get(tool)!)))
}

// Set tool permissions at launch. An elicitation may request data or a URL and
// must never be accepted based on the text a server sends.
export function codexProjectReads(access: ThreadConfiguration['access'], enabled: boolean, tools: readonly string[],
  denied: DeniedMcpTool[], policy: readonly string[]): string[] {
  if (access !== 'full-access' || !enabled) return []
  return codexBridgeApprovals({ access }, enabled, AUTO_APPROVED_LOOKUPS.filter(tool => tools.includes(tool)), denied, policy)
}

/** Native Codex asks before tools/call. Configure just the tools attached to
 * this execution, never a server-wide default or an elicitation response. */
export function codexBridgeApprovals(config: ThreadConfiguration, reads: boolean, tools: readonly string[],
  denied: DeniedMcpTool[], policy: readonly string[]): string[] {
  if (config.access !== 'full-access' || config.mode === 'ask' || config.mode === 'plan' || config.approvalPolicy === 'untrusted') return []
  const aliases = [OXESPACE_BRIDGE_KEY, 'oxespace']
  return [...new Set(tools)].filter(tool => {
    if (!isBridgeTool(OXESPACE_BRIDGE_KEY, tool) || (!THREAD_MCP_TOOLS.includes(tool) && tool !== 'oxespace_tools_search' && tool !== 'oxespace_tools_enable')) return false
    if (!reads && isOxespaceReadOnlyTool(OXESPACE_BRIDGE_KEY, tool)) return false
    return !aliases.some(server =>
      denied.some(rule => matchesResource(rule.server, server) && matchesResource(rule.tool, tool)) ||
      policy.some(pattern => matchesResource(pattern, 'mcp__' + server) || matchesResource(pattern, 'mcp__' + server + '__' + tool)))
  }).flatMap(tool => ['-c', 'mcp_servers.' + OXESPACE_BRIDGE_KEY + '.tools.' + tool + '.approval_mode="approve"'])
}

export function threadMcpArguments(provider: ThreadProvider, args: string[], bridge: string, managed?: ManagedMcp, denied: DeniedMcpTool[] = [],
  tools: readonly string[] = THREAD_MCP_TOOLS, deniedTools: readonly string[] = [], enableable: Readonly<Record<string, readonly string[]>> = {}, roles?: ThreadToolRoles): string[] {
  // `agy acp` has no MCP flag: its servers are attached when the session opens (antigravityMcpServers).
  if (provider === 'antigravity') return args
  if (provider === 'claude' && args.includes('--strict-mcp-config')) {
    // A read-only conversation keeps its strict surface (no user servers, which
    // may write), but gets the OXESpace bridge limited to read-only lookups (plus worker coordination tools for delegated workers).
    const index = args.indexOf('--mcp-config')
    if (index < 0 || args[index + 1] !== READ_ONLY_EMPTY_MCP) return args
    const readOnly = [...args]
    const lookups = readOnlyToolsForSession(tools, roles, enableable.app)
    readOnly[index + 1] = JSON.stringify({ mcpServers: { 'oxespace-delegation': { command: 'node', args: [bridge, '--allowed-tools', JSON.stringify(lookups)] } } })
    return [...readOnly, ...exclusionArguments(provider, denied, [], deniedTools, lookups)]
  }
  const config = agentMcpArguments(provider, bridge)
  // Groups the session may turn on later with oxespace_tools_enable; the bridge owns that list (B7.2).
  const bridgeArgs = [bridge, ...bridgePlanFlags({ tools, enableable })]
  if (provider === 'codex') {
    config[3] = `mcp_servers.oxespace-delegation.args=${JSON.stringify(bridgeArgs)}`
    return [...config, ...(managed ? codexMcpArguments(managed) : []), ...exclusionArguments(provider, denied, ['oxespace-delegation', ...(managed?.servers.map(server => server.key) ?? [])], deniedTools, tools), ...args]
  }
  const clean = args.filter((arg, i) => !['--mcp-config', '--strict-mcp-config'].includes(arg) && args[i - 1] !== '--mcp-config')
  // Inherit native servers unless the operator opted this project into a managed profile.
  if (managed?.claudeManagedOnly) clean.push('--strict-mcp-config')
  return [...clean, '--mcp-config', JSON.stringify({ mcpServers: {
    ...(managed ? claudeMcpEntries(managed) : {}),
    'oxespace-delegation': { command: 'node', args: bridgeArgs }
  } }), ...exclusionArguments(provider, denied, [], deniedTools, tools)]
}

/**
 * The MCP servers an Antigravity session opens with (ACP `session/new`). The OXESpace bridge gets its connection in
 * `env`, since `agy` starts the server, not OXESpace. A read-only conversation gets the bridge limited to lookups and
 * none of the person's servers, which may write. A server a rule or a policy denies whole is left out, and a denied
 * OXESpace tool is not offered. Only stdio servers: this ACP version was not verified with HTTP ones.
 */
export function antigravityMcpServers(bridge: string, env: Readonly<Record<string, string>>, access: ThreadConfiguration['access'], managed?: ManagedMcp, denied: DeniedMcpTool[] = [],
  tools: readonly string[] = THREAD_MCP_TOOLS, deniedTools: readonly string[] = [], enableable: Readonly<Record<string, readonly string[]>> = {}, roles?: ThreadToolRoles): AntigravityMcpServer[] {
  const rules = [...denied, ...policyExclusions(deniedTools, tools).mcp]
  const off = (server: string): boolean => rules.some(rule => rule.server === server && rule.tool === '*')
  const readOnly = (access ?? 'read-only') === 'read-only'
  const offered = (readOnly ? readOnlyToolsForSession(tools, roles, enableable.app) : tools)
    .filter(tool => !rules.some(rule => rule.server === 'oxespace-delegation' && rule.tool === tool))
  const servers: AntigravityMcpServer[] = []
  if (!off('oxespace-delegation')) servers.push({ name: 'oxespace-delegation', command: 'node',
    args: [bridge, ...bridgePlanFlags({ tools: offered, enableable: readOnly ? {} : enableable })],
    env: Object.entries(env).filter(([name]) => name.startsWith('OXESPACE_')).map(([name, value]) => ({ name, value })) })
  if (readOnly) return servers
  for (const server of managed?.servers ?? []) {
    if (server.transport !== 'stdio' || !server.command || off(server.key)) continue
    servers.push({ name: server.key, command: server.command, args: server.args ?? [],
      env: Object.entries(server.env).map(([name, ref]) => ({ name, value: managed!.env[ref] ?? '' })) })
  }
  return servers
}

export function threadMcpAccess(config: ThreadConfiguration): NonNullable<ThreadConfiguration['access']> {
  return config.mode === 'ask' || config.mode === 'plan' ? 'read-only' : config.access ?? 'read-only'
}

export function bindThreadMcp(adapter: AgentConversationAdapter, release: () => void, launch?: ThreadConfiguration): AgentConversationAdapter {
  const dispose = adapter.dispose.bind(adapter)
  let closing: Promise<void> | undefined
  if (launch && adapter.configure) {
    const configure = adapter.configure.bind(adapter)
    const canReuse = adapter.canReuse?.bind(adapter)
    adapter.canReuse = () => !closing && (canReuse?.() ?? true)
    adapter.configure = async update => {
      // Let the provider reject changes during active work. Its launch flags
      // and registry binding cannot be changed by a settings RPC.
      await configure(update)
      const next = { ...launch, ...update }
      if (threadMcpAccess(launch) !== threadMcpAccess(next) ||
          (launch.approvalPolicy === 'untrusted') !== (next.approvalPolicy === 'untrusted')) await adapter.dispose()
    }
  }
  // Configuration changes, process exit, failure and shutdown may all race.
  // Retain the original close promise so every waiter observes the same cleanup.
  adapter.dispose = () => closing ??= dispose().finally(release)
  return adapter
}
