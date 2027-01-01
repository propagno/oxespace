import { app, BrowserWindow, powerSaveBlocker } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { AppDatabase } from '../../db'
import { IPC_CHANNELS } from '../../../../shared/types/ipc'
import { markConnection } from './chat-timing'
import { createAgentPolicy } from './agent-runtime-policy'
import { ThreadManager } from './thread-manager'
import { AgentProcessTransport, conversationExecutableIdentity } from './process-transport'
import { CodexConversationAdapter } from './codex-conversation'
import { ClaudeConversationAdapter } from './claude-conversation'
import { AntigravityConversationAdapter } from './antigravity-conversation'
import type { NativeAccountService } from './native-account.service'
import type { ProviderAccountsService } from './provider-accounts.service'
import { AgentService } from '../agent.service'
import { ThreadCommandService } from './thread-commands'
import { ThreadNativeCli } from './thread-cli'
import { NativeHistoryWorkerClient } from './native-history-worker-client'
import { enableJournalLane } from './journal-compaction'
import { CodexStateReader } from './codex-state-reader'
import { ThreadModelService } from './thread-models'
import { bindBridgeTools } from './thread-mcp-scope'
import { antigravityMcpServers, bindThreadMcp, codexBridgeApprovals, deniedMcpTools, threadMcpAccess, threadMcpArguments, threadToolRoles, toolSearchEnvironment, type ThreadMcpBindings } from './thread-mcp'
import { effectiveAdapterConfiguration } from './custom-agents.service'
import { evaluatePolicy } from '../../../../shared/policy'
import { OXESPACE_BRIDGE_KEY } from './read-only-mcp-tools'
import { claudeArtifactsEnvironment, readClaudeArtifacts } from './claude-artifacts-setting'
import { sessionToolPlan, usesToolSearch } from './tool-groups'
import { effectiveToolModes, toolConfigSubject } from '../policy/tool-config'
import { ThreadPermissionStore } from './thread-permissions'
import { readManagedMcp } from './thread-managed-mcp'
import { LazyMcpCatalog } from './lazy-mcp-catalog'
import { projectMcpProfile } from './claude-mcp-profile'
import { ThreadAttachmentStore } from './thread-attachments'
import { notifyAgentsChanged } from '../agents/agents-notifier'
import { managedAgentProcessRegistry } from '../diagnostics/agent-process-registry'
import { acceptedConfig, assertProviderAllowed, catalogPolicy, policyDeniedMcpNames, policyDeniedToolNames, policyStore } from '../policy'

/** The agent profile a conversation runs with; a child profile runs its parent's executable. */
export function threadAgentProfile(db: AppDatabase, thread: import('../../../../shared/types/thread').ConversationThread) {
  const profiles = new AgentService(db).list()
  const selected = thread.agentProfileId ? profiles.find(profile => profile.agentProfileId === thread.agentProfileId)
    : profiles.find(profile => profile.provider === thread.provider && !profile.parentProvider)
  if (!selected || (selected.parentProvider ?? selected.provider) !== thread.provider) throw new Error('Configure the selected agent profile in Agent Settings')
  return selected.parentProvider ? { ...selected, command: profiles.find(profile => profile.provider === selected.parentProvider && !profile.parentProvider)?.command ?? '' } : selected
}

export function createThreadManager(db: AppDatabase, accounts: NativeAccountService, mcp: ThreadMcpBindings, modelService?: ThreadModelService, providerAccounts?: ProviderAccountsService): ThreadManager {
  let catalog: LazyMcpCatalog | undefined
  const resolveProfile = (thread: import('../../../../shared/types/thread').ConversationThread) => threadAgentProfile(db, thread)
  const executable = (thread: import('../../../../shared/types/thread').ConversationThread) => {
    const profile = resolveProfile(thread)
    if (!profile) throw new Error('Configure the agent in Agent Settings')
    return profile.command
  }
  const broadcast = (channel: string, event: unknown) => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, event) }
  const models = modelService ?? new ThreadModelService(executable, undefined, undefined, thread => providerAccounts?.resolveAccountEnv(thread.provider, thread.accountId) ?? {})
  const commands = new ThreadCommandService(executable, {
    probes: models.probes,
    accountEnvironment: thread => providerAccounts?.resolveAccountEnv(thread.provider, thread.accountId) ?? {}
  })
  const cli = new ThreadNativeCli(executable, { historyReader: new NativeHistoryWorkerClient(join(app.getAppPath(), 'out', 'main', 'native-history-worker.js'), executable) })
  const activePowerGuardThreads = new Set<string>()
  let powerBlockerId: number | null = null
  const releasePowerGuard = (): void => {
    activePowerGuardThreads.clear()
    if (powerBlockerId !== null) {
      try { if (powerSaveBlocker.isStarted(powerBlockerId)) powerSaveBlocker.stop(powerBlockerId) } catch { /* ignore */ }
      powerBlockerId = null
    }
  }
  app.once?.('will-quit', releasePowerGuard)
  if (process.env.OXE_JOURNAL_WORKER === '1' && db.name && !db.memory) {
    const closeLane = enableJournalLane(db, join(app.getAppPath(), 'out', 'main', 'journal-worker.js'))
    app.once?.('will-quit', closeLane)
  }
  const syncPowerGuard = (threadId: string, isBusy: boolean): void => {
    if (isBusy) {
      activePowerGuardThreads.add(threadId)
      if (powerBlockerId === null) {
        try { powerBlockerId = powerSaveBlocker.start('prevent-app-suspension') } catch { powerBlockerId = null }
      }
    } else {
      activePowerGuardThreads.delete(threadId)
      if (activePowerGuardThreads.size === 0 && powerBlockerId !== null) {
        try { if (powerSaveBlocker.isStarted(powerBlockerId)) powerSaveBlocker.stop(powerBlockerId) } catch { /* ignore */ }
        powerBlockerId = null
      }
    }
  }
  const manager = new ThreadManager(db, async (thread, extraEnv) => {
    const profile = resolveProfile(thread)
    if (!profile) throw new Error('Configure the agent in Agent Settings')
    let executionId: string | undefined
    let releaseCatalog: (() => void) | undefined
    try {
      const config = effectiveAdapterConfiguration(thread, { access: thread.access, mode: thread.mode, approvalPolicy: thread.approvalPolicy })
      const access = threadMcpAccess(config)
      markConnection('mcpPrepareStart')
      const prepared = await mcp.prepare({ ...thread, access })
      executionId = prepared.OXESPACE_EXECUTION_ID
      markConnection('mcpPrepareEnd')
      markConnection('managedStart')
      // Servers configured in OXESpace are attached explicitly; their secrets ride in the environment.
      // A Thread's own id is `thread:<project>`; servers scoped to the Code
      // workspaces opened on the same root belong to this project as well.
      const norm = (value: string): string => { const unified = value.replace(/\\/g, '/').replace(/\/+$/, ''); return process.platform === 'win32' ? unified.toLowerCase() : unified }
      const projectRoot = norm(thread.rootPath)
      const projectWorkspaces = (db.prepare('SELECT id, root_path FROM workspaces').all() as { id: string; root_path: string }[])
        .filter(row => norm(row.root_path) === projectRoot).map(row => row.id)
      // An agent the policy blocks never starts; the conversation shows why.
      assertProviderAllowed(thread.provider, thread.rootPath)
      const mcpPolicy = catalogPolicy(thread.rootPath)
      const available = readManagedMcp(db, [thread.workspaceId, ...projectWorkspaces], process.platform, name => mcpPolicy(`mcp:${name}`)?.allowed !== false)
      // Apply the default or saved preference only to the Claude session environment.
      const artifacts = thread.provider === 'claude' && readClaudeArtifacts(db)
      const appEnv = { ...prepared, ...toolSearchEnvironment(thread.provider), ...extraEnv,
        ...claudeArtifactsEnvironment(thread.provider, artifacts, { ...process.env, ...prepared, ...extraEnv }) }
      // Deny rules for MCP tools take effect when the session starts.
      // Policy denials by name too, so a server configured directly in the CLI is excluded as well.
      const permissionStore = new ThreadPermissionStore(db)
      const threadDisabled = (thread.disabledMcpTools ?? []).map(pattern => {
        const [server, tool] = pattern.split('/')
        return { server, tool }
      }).filter(rule => rule.server && rule.tool)
      const denials = () => [
        ...deniedMcpTools(permissionStore.rules(thread.rootPath)),
        ...policyDeniedMcpNames(thread.rootPath).map(server => ({ server, tool: '*' })),
        ...threadDisabled
      ]
      const denied = denials()
      const accountEnv = providerAccounts?.resolveAccountEnv(thread.provider, thread.accountId)
      const defer = (input: ReturnType<typeof readManagedMcp>) => {
        if (!input.lazyServers?.length || access === 'read-only') return input
        if (!catalog) {
          catalog = new LazyMcpCatalog()
          app.once('will-quit', () => catalog?.dispose())
        }
        const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources')
        return catalog.prepare(input, [thread.rootPath, thread.workspaceId, thread.provider, profile.command,
          thread.accountId, accountEnv, access, denied], join(resources, 'mcp-bridge', 'lazy-stdio.cjs'))
      }
      const managed = thread.provider === 'claude' ? available : defer(projectMcpProfile(thread.provider,
        thread.rootPath, available, denied, access === 'read-only',
        thread.provider === 'codex' ? process.env.OXESPACE_CODEX_MCP_PROFILE : process.env.OXESPACE_ANTIGRAVITY_MCP_PROFILE))
      const env = { ...managed.env, ...appEnv }
      // So do tool groups: the role's, and each group by the project's mode; on demand ones load as needed (B7.2).
      // The accepted modes (B7.4); a launch is a review point, so a change whose request ended unanswered is asked again.
      const modes = effectiveToolModes(thread.rootPath)
      acceptedConfig()?.reviewPoint([toolConfigSubject(thread.rootPath), ...(policyStore()?.subjects(thread.rootPath) ?? [])].filter(subject => subject !== null))
      const { tools, enableable } = sessionToolPlan(usesToolSearch(thread.provider, { ...process.env, ...env }), threadToolRoles(db, thread.id), modes, { provider: thread.provider })
      const deniedTools = policyDeniedToolNames(thread.rootPath)
      markConnection('managedEnd')
      const transport = (args: string[], cwd: string) => {
        const launch = thread.provider === 'claude'
          ? defer(projectMcpProfile('claude', thread.rootPath, managed, denied, args.includes('--strict-mcp-config'), process.env.OXESPACE_CLAUDE_MCP_PROFILE))
          : managed
        const argv = threadMcpArguments(thread.provider, args, mcp.bridge, launch, denied, tools, deniedTools, enableable)
        return new AgentProcessTransport(profile.command, argv, cwd, launch === managed ? env : { ...launch.env, ...appEnv },
          { thread: thread.id, generation: thread.generation }, accountEnv, 'thread')
      }
      const claudeFork = thread.provider === 'claude' && !thread.nativeSessionId && thread.forkFromNativeSessionId
        ? { sessionId: randomUUID(), args: [] as const }
        : undefined
      const adapter = thread.provider === 'claude' ? new ClaudeConversationAdapter(transport, claudeFork, () => artifacts === readClaudeArtifacts(db))
        // Antigravity is started once per access level, and takes its MCP servers when the session opens.
        : thread.provider === 'antigravity' ? new AntigravityConversationAdapter(transport, { mcpServers: access => antigravityMcpServers(mcp.bridge, env, access, managed, denied, tools, deniedTools, enableable), permissions: permissionStore })
          : (() => {
            const identity = conversationExecutableIdentity(profile.command)
            const approvals = (rules: typeof denied, blocked: string[]) => {
              if (access !== 'full-access') return []
              // Launch exclusions cannot enumerate wildcard server rules. Check
              // each exact resource against the effective policy as well.
              const policy = policyStore()?.load(thread.rootPath)
              const servers = [OXESPACE_BRIDGE_KEY, 'oxespace']
              if (policy && servers.some(server => !evaluatePolicy(policy, 'integration.use', 'mcp:' + server).allowed)) return []
              const offered = policy ? tools.filter(tool => servers.every(server =>
                evaluatePolicy(policy, 'tool.use', 'mcp__' + server + '__' + tool).allowed)) : tools
              return codexBridgeApprovals(config, permissionStore.autoApproveReads(), offered, rules, blocked)
            }
            const overrides = approvals(denied, deniedTools)
            const codex = new CodexConversationAdapter(
              transport([...overrides, 'app-server', '--listen', 'stdio://'], thread.rootPath),
              undefined,
              () => conversationExecutableIdentity(executable(thread)) === identity &&
                (access !== 'full-access' || JSON.stringify(overrides) === JSON.stringify(approvals(denials(), policyDeniedToolNames(thread.rootPath))))
            )
            if (process.env.OXESPACE_CODEX_LIVE_CATALOG === '1') {
              releaseCatalog = models.bindCodexCatalog(thread, identity, accountEnv, session => codex.idleCatalog(session))
            }
            return codex
          })()
      if (adapter instanceof ClaudeConversationAdapter || adapter instanceof AntigravityConversationAdapter) {
        releaseCatalog = commands.bindSession(thread.id, () => adapter.capabilities.sessionCommands)
      }
      bindBridgeTools(adapter, [...tools, ...Object.values(enableable).flat()])
      return bindThreadMcp(adapter, () => { releaseCatalog?.(); mcp.end(thread.id, executionId) }, config)
    } catch (error) { releaseCatalog?.(); if (executionId) mcp.end(thread.id, executionId); throw error }
  }, (threadId, thread) => {
    const parsed = thread ?? (() => {
      const row = db.prepare('SELECT data_json FROM conversation_threads WHERE id = ?').get(threadId) as { data_json: string } | undefined
      return row ? JSON.parse(row.data_json) as import('../../../../shared/types/thread').ConversationThread : undefined
    })()
    if (parsed) {
      mcp.observed?.(parsed)
      const isBusy = parsed.status === 'running' || parsed.status === 'approval'
      syncPowerGuard(threadId, isBusy)
      managedAgentProcessRegistry.markContextState(`thread:${threadId}`, isBusy ? 'active' : 'idle', Date.now(), {
        nativeSessionId: parsed.nativeSessionId ?? null
      })
    }
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send(IPC_CHANNELS.thread.changed, { threadId, ...(parsed ? { status: parsed.status } : {}) })
    notifyAgentsChanged()
  }, thread => accounts.requireSubscription({ provider: thread.provider, workspaceId: thread.workspaceId, threadId: thread.id, ...(thread.accountId !== undefined ? { accountId: thread.accountId } : {}) }), commands, cli, models, new ThreadAttachmentStore(join(app.getPath('userData'), 'thread-attachments')), new CodexStateReader(executable), (snapshot, event) => {
    // OXE-515: the account is checked before a turn only when its cached answer is old, or a turn failed on authentication.
    if (event.type === 'completed' && event.failure?.code === 'authentication') accounts.forget(snapshot.thread.provider, snapshot.thread.accountId)
    mcp.memoryEvent?.(snapshot, event)
  })
  if (providerAccounts) manager.agentRuntime.policy = createAgentPolicy(db, providerAccounts, accounts, models)
  return manager
}
