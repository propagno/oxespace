import { basename, join } from 'node:path'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { AgentProfile } from '../../../shared/types/agent'
import type { DelegationTask } from '../../../shared/types/delegation'
import type { TerminalManager } from './terminal.service'
import type { AppDatabase } from '../db/index'
import { DEFAULT_WORKSPACE_ACCESS_CEILING } from '../../../shared/access-ceiling'
import { evaluatePolicy } from '../../../shared/policy'
import { OXESPACE_BRIDGE_KEY } from './conversation/read-only-mcp-tools'
import { codexMcpArguments, readManagedMcp } from './conversation/thread-managed-mcp'
import { bridgePlanFlags, PANE_BRIDGE_ENV, type BridgePlan } from '../mcp-internal/bridge-plan'

const forwarded = ['OXESPACE_MCP_PORT','OXESPACE_MCP_TOKEN','OXESPACE_WORKSPACE_ID','OXESPACE_EXECUTION_ID','OXESPACE_EXECUTION_TOKEN','OXESPACE_MEMORY_RUN_ID']
/** The bridge's own arguments: the session's tool list and the groups it may turn on, when a plan limits them (B7.2). */
export function bridgeArguments(bridge: string, plan?: BridgePlan): string[] {
  return plan ? [bridge, ...bridgePlanFlags(plan)] : [bridge]
}
export function agentMcpArguments(provider: string, bridge: string, plan?: Parameters<typeof bridgeArguments>[1]): string[] {
  const args = bridgeArguments(bridge, plan)
  if (provider === 'claude') return ['--mcp-config', JSON.stringify({ mcpServers: { 'oxespace-delegation': { command: 'node', args } } })]
  if (provider === 'codex') return ['-c', 'mcp_servers.oxespace-delegation.command="node"', '-c', `mcp_servers.oxespace-delegation.args=${JSON.stringify(args)}`,
    '-c', `mcp_servers.oxespace-delegation.env_vars=${JSON.stringify(forwarded)}`]
  // Antigravity CLI (`agy`) rejects `mcpServers` inside `--settings`; it loads the OXESpace MCP
  // bridge from `~/.gemini/config/mcp_config.json` (synced by `ensureAntigravityMcpBridge`) and
  // inherits live OXESPACE_MCP_* env vars from the terminal session.
  return []
}
/**
 * MCP arguments for an agent started in a Code terminal. Claude Code and Copilot
 * read the workspace's `.mcp.json`; Codex reads only its own configuration, so
 * the servers configured in OXESpace travel as `-c` overrides for this launch.
 * Nothing is written to ~/.codex/config.toml, and a `codex` started outside
 * OXESpace does not see them. Secrets go in `env`, referenced by name.
 */
export async function codeAgentMcpLaunch(db: AppDatabase, provider: string, bridge: string, workspaceId: string, args: string[],
  source: NodeJS.ProcessEnv = process.env, grantedFullAccess = false): Promise<{ args: string[]; env?: Record<string, string> }> {
  // The same groups as an OxeChat conversation, plus the Code terminal's own, by the project's modes (B2.2).
  const [{ sessionToolPlan, usesToolSearch }, { toolSearchEnvironment }, { effectiveToolModes, toolConfigSubject }, { acceptedConfig, policyStore }] = await Promise.all([
    import('./conversation/tool-groups'), import('./conversation/thread-mcp'), import('./policy/tool-config'), import('./policy')])
  let root: string | undefined
  try { root = (db.prepare('SELECT root_path FROM workspaces WHERE id = ?').get(workspaceId) as { root_path: string } | undefined)?.root_path } catch { /* defaults */ }
  // The accepted modes (B7.4); a launch is a review point, so a change whose request ended unanswered is asked again.
  const modes = effectiveToolModes(root)
  if (root) acceptedConfig()?.reviewPoint([toolConfigSubject(root), ...(policyStore()?.subjects(root) ?? [])].filter(subject => subject !== null))
  const isAntigravity = provider === 'antigravity' || provider === 'agy'
  const search = provider === 'claude' || provider === 'codex' ? toolSearchEnvironment(provider, source) : {}
  // Other agents read the workspace's .mcp.json and get no bridge arguments here; the plan only matters for these providers.
  const plan = sessionToolPlan(
    provider === 'claude' || provider === 'codex' ? usesToolSearch(provider, { ...source, ...search }) : isAntigravity,
    { code: true },
    modes,
    provider === 'codex' ? { provider } : undefined
  )
  const own = agentMcpArguments(provider, bridge, plan)
  // Claude Code also loads the workspace's .mcp.json entry; with this launch's token, that
  // --project-entry bridge steps aside (one OXESpace server). Antigravity CLI relies on the
  // ~/.gemini/config/mcp_config.json --project-entry bridge directly, so it must NOT set
  // PANE_BRIDGE_ENV (otherwise that bridge would step aside leaving zero OXESpace tools).
  if (provider === 'claude') return { args: [...own, ...args], env: { ...search, [PANE_BRIDGE_ENV]: randomUUID() } }
  if (provider !== 'codex') return { args: [...own, ...args], env: search }
  // Only SessionStarter can attest to the grant. A CLI override could replace
  // the reserved server's command or select a different approval policy.
  const customConfig = args.some(arg => /^(?:--(?:config|profile|sandbox|ask-for-approval|full-auto|cd|remote)(?:=|$)|-[cpsaC]|(?:exec|e|sandbox|mcp|app-server)$)/.test(arg))
  if (grantedFullAccess === true && root && !customConfig) {
    own.push(...await codeBridgeApprovals(db, workspaceId, root, plan.tools))
  }
  try {
    const managed = readManagedMcp(db, workspaceId)
    return { args: [...own, ...codexMcpArguments(managed), ...args], env: { ...managed.env, ...search } }
  } catch {
    // The launch never fails over the extra servers.
    return { args: [...own, ...args], env: search }
  }
}

async function codeBridgeApprovals(db: AppDatabase, workspaceId: string, root: string, tools: readonly string[]): Promise<string[]> {
  try {
    const workspace = db.prepare('SELECT access_ceiling FROM workspaces WHERE id = ? AND root_path = ?')
      .get(workspaceId, root) as { access_ceiling: string | null } | undefined
    const ceiling = workspace?.access_ceiling === null ? DEFAULT_WORKSPACE_ACCESS_CEILING : workspace?.access_ceiling
    if (ceiling !== 'full-access') return []
    const [{ codexBridgeApprovals, deniedMcpTools }, { ThreadPermissionStore }, { policyStore }] = await Promise.all([
      import('./conversation/thread-mcp'), import('./conversation/thread-permissions'), import('./policy')
    ])
    const policy = policyStore()?.load(root)
    if (!policy || policy.problems.length) return []
    const servers = [OXESPACE_BRIDGE_KEY, 'oxespace']
    if (servers.some(server => !evaluatePolicy(policy, 'integration.use', 'mcp:' + server).allowed)) return []
    const offered = tools.filter(tool => servers.every(server => evaluatePolicy(policy, 'tool.use', 'mcp__' + server + '__' + tool).allowed))
    const permissions = new ThreadPermissionStore(db)
    return codexBridgeApprovals({ access: 'full-access' }, permissions.autoApproveReads(), offered, deniedMcpTools(permissions.rules(root)), [])
  } catch {
    // Failure to verify the workspace or its rules leaves native prompts in place.
    return []
  }
}

export const SUPPORTED_AGENT_PROVIDERS = ['antigravity', 'claude', 'codex', 'copilot', 'cursor', 'grok'] as const

export class AgentLaunchService {
  constructor(private terminal: TerminalManager, private profiles: () => AgentProfile[], private directory: string) {}
  resolve(id: string): { executable: string; provider: string; prompt: string } {
    const p = this.profiles().find(p => p.agentProfileId === id)
    if (!p) throw new Error('Unknown agent profile')
    const provider = p.parentProvider ?? p.provider
    if (!(SUPPORTED_AGENT_PROVIDERS as readonly string[]).includes(provider)) {
      throw new Error(`Unsupported agent provider "${provider}". Supported providers: ${SUPPORTED_AGENT_PROVIDERS.join(', ')}`)
    }
    const command = (p.parentProvider ? this.profiles().find(other => other.provider === p.parentProvider)?.command : p.command)?.trim() ?? ''
    const executable = command.replace(/^"(.*)"$/, '$1')
    if (!executable || /[\r\n\0]/.test(executable) || (!existsSync(executable) && /\s/.test(executable))) throw new Error('Delegation requires an agent executable path without embedded command arguments. Configure the agent profile first.')
    return { executable, provider, prompt: p.systemPrompt ?? '' }
  }
  launch(task: DelegationTask): Promise<void> {
    const agent = this.resolve(task.agentProfileId)
    const prompt = delegationBootstrap(task, agent.prompt)
    return this.terminal.start({ paneId: task.paneId!, workspaceId: task.workspaceId, requireCwd: task.path,
      launch: { executable: agent.executable, args: [...agentMcpArguments(agent.provider, join(this.directory,'bin','oxespace-mcp.cjs')), '--', prompt] } })
  }
}
export function delegationBootstrap(task: DelegationTask, systemPrompt = ''): string {
  return `You are handling OXESpace delegation ${task.id}. First call oxespace_delegation_context with taskId ${task.id}, then oxespace_delegation_update with state accepted and a short summary. Follow its objective and acceptance criteria. Persist progress with oxespace_delegation_checkpoint and check oxespace_delegation_inbox at milestones. Send questions with oxespace_delegation_message. Submit a verified result and tests using state review. Do not create recursive delegations.\n${systemPrompt.slice(0,2000)}`
}
export function providerForExecutable(executable: string): string {
  const name = basename(executable).replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase()
  return name === 'agy' ? 'antigravity' : name
}
