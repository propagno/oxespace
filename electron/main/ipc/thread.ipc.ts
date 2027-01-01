import { registerAgentRuntimeIpc } from './agent-runtime.ipc'
import { submitReview } from '../services/conversation/thread-review'
import { RECOVERY_PREFIX } from '../../../shared/threadRecoveryIdentity'
import { ThreadCatalogObserver } from '../services/conversation/thread-catalog-shadow'
import { ThreadStreamTargets } from './thread-stream-targets'
import { BrowserWindow, dialog, ipcMain } from 'electron'
import { setAccountPoolSource } from '../services/conversation/provider-account-pool'
import { readAccountPoolStrategy, writeAccountPoolStrategy } from '../services/conversation/account-pool-setting'
import { readClaudeArtifacts, writeClaudeArtifacts } from '../services/conversation/claude-artifacts-setting'
import { openExternalOrRecord } from '../utils/external-open'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import type { NativeAccountService, NativeAuthScope } from '../services/conversation/native-account.service'
import type { ThreadManager } from '../services/conversation/thread-manager'
import type { AppDatabase } from '../db'
import { shellCheck } from '../services/conversation/shell-check'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import { AgentService } from '../services/agent.service'
import type { AgentAccountContext } from '../../../shared/types/agentAuth'
import { ThreadProjectService } from '../services/conversation/thread-projects'
import { parsePermissionRuleInput } from '../services/conversation/thread-permissions'
import type { ThreadMcpBindings } from '../services/conversation/thread-mcp'
import { windowOrigin } from '../services/conversation/thread-send-origin'
import { markChat } from '../services/conversation/chat-timing'
import { measureStartup } from '../startup-timing'
import { createThreadWorktree, discardThreadWorktree, ThreadWorktreeError, type ThreadWorktreeHost } from '../services/conversation/thread-worktree'
import { tagThreadWorktreeError } from '../../../shared/threadWorktree'
import { registerThreadWorktreeIpc } from './thread-worktree.ipc'
import { registerThreadSectionsIpc } from './thread-sections.ipc'
import { registerThreadPlacesIpc } from './thread-places.ipc'
import { registerThreadSessionsIpc } from './thread-sessions.ipc'
import { forwardPlacesChanged } from './thread-places-changed'
import type { ConversationThread, ThreadProvider, ThreadRequestResponse } from '../../../shared/types/thread'
import { ProviderAccountsService, isThreadProvider } from '../services/conversation/provider-accounts.service'
import { isThreadAccess } from '../../../shared/threadAccess'
import { THREAD_MESSAGE_MAX_CHARS } from '../../../shared/threadLimits'
import { MainRefusal } from '../services/main-refusal'
import { threadToolTabs } from '../services/conversation/thread-tool-tabs'
import { backgroundShells, watchBackground, type BackgroundJobEntry, type BackgroundShellsInput } from '../services/conversation/thread-background'
import { classifyToolRowKind } from '../../../shared/thread-tool-rows'
import type { ThreadToolTabEntry } from '../../../shared/types/ipc'

/** The native dialog is the sole source of the path. Never replace a project file. */
export async function exportDraft(text: unknown, pick: () => Promise<string | undefined>) {
  if (typeof text !== 'string') throw Error('Invalid draft')
  if (Buffer.byteLength(text, 'utf8') > 2 * 1024 * 1024) return 'too-large'
  const path = await pick()
  if (!path) return 'cancelled'
  try {
    await writeFile(path, text, { flag: 'wx', encoding: 'utf8', mode: 0o600 })
    return 'saved'
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'exists'
    throw error
  }
}

function string(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 65536 || value.includes('\0')) throw new MainRefusal('thread.invalidInput', {})
  return value
}
function accountIdValue(value: unknown): string {
  if (typeof value !== 'string' || /[\r\n\0]/.test(value)) throw new MainRefusal('thread.invalidInput', {})
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 128) throw new MainRefusal('thread.invalidInput', {})
  return trimmed
}
function accountLabelValue(value: unknown): string {
  if (typeof value !== 'string' || /[\r\n\0]/.test(value)) throw new MainRefusal('thread.invalidInput', {})
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 80) throw new MainRefusal('thread.invalidInput', {})
  return trimmed
}
function plainObject(value: unknown, allowedKeys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new MainRefusal('thread.invalidInput', {})
  const record = value as Record<string, unknown>
  if (Object.keys(record).some(key => !allowedKeys.includes(key))) throw new MainRefusal('thread.invalidInput', {})
  return record
}
/** A prompt can carry a pasted log or file: the 64K cap of other inputs cut it far below what the Code terminal takes. */
function message(value: unknown): string {
  if (typeof value !== 'string' || !value || value.includes('\0')) throw new MainRefusal('thread.invalidInput', {})
  if (value.length > THREAD_MESSAGE_MAX_CHARS) throw new Error(`This message has ${value.length.toLocaleString('en-US')} characters; the limit is ${THREAD_MESSAGE_MAX_CHARS.toLocaleString('en-US')}. Attach long text as a file instead.`)
  return value
}
function optionalInteger(value: unknown, min: number, max: number): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isSafeInteger(value) || Number(value) < min || Number(value) > max) throw Error('Invalid numeric input')
  return Number(value)
}
function stringList(value: unknown, maximum: number): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > maximum) throw Error('Invalid list input')
  return value.map(item => string(item))
}
function requestResponse(value: unknown): ThreadRequestResponse {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid request response')
  const input = value as Record<string, unknown>
  if (Object.keys(input).some(key => !['decision', 'answers', 'content', 'permissions', 'scope', 'reason', 'updatedInput', 'planMode'].includes(key))) throw Error('Unknown request response field')
  const result: ThreadRequestResponse = {}
  if (input.decision !== undefined) {
    if (!['accept', 'acceptForSession', 'decline', 'cancel'].includes(String(input.decision))) throw Error('Invalid request decision')
    result.decision = input.decision as ThreadRequestResponse['decision']
  }
  if (input.planMode !== undefined) {
    if (input.planMode !== 'default' && input.planMode !== 'acceptEdits') throw Error('Invalid plan mode')
    result.planMode = input.planMode
  }
  if (input.scope !== undefined) {
    if (input.scope !== 'turn' && input.scope !== 'session') throw Error('Invalid permission scope')
    result.scope = input.scope
  }
  if (input.answers !== undefined) {
    if (!input.answers || typeof input.answers !== 'object' || Array.isArray(input.answers) || Object.keys(input.answers).length > 20) throw Error('Invalid request answers')
    result.answers = Object.fromEntries(Object.entries(input.answers as Record<string, unknown>).map(([key, answers]) => {
      if (!/^[a-z0-9_.:-]{1,120}$/i.test(key) || !Array.isArray(answers) || answers.length > 20 || answers.some(answer => typeof answer !== 'string' || Buffer.byteLength(answer) > 4096)) throw Error('Invalid request answer')
      return [key, answers as string[]]
    }))
  }
  for (const key of ['content', 'permissions'] as const) if (input[key] !== undefined) {
    if (!input[key] || typeof input[key] !== 'object' || Array.isArray(input[key]) || Buffer.byteLength(JSON.stringify(input[key])) > 64 * 1024) throw Error(`Invalid ${key}`)
    result[key] = input[key] as never
  }
  if (input.reason !== undefined) {
    if (typeof input.reason !== 'string' || input.reason.length > 8000 || input.reason.includes('\0')) throw Error('Invalid request reason')
    const trimmedReason = input.reason.trim()
    if (trimmedReason) result.reason = trimmedReason
  }
  if (input.updatedInput !== undefined) {
    if (!input.updatedInput || typeof input.updatedInput !== 'object' || Array.isArray(input.updatedInput) || Buffer.byteLength(JSON.stringify(input.updatedInput)) > 64 * 1024) throw Error('Invalid updatedInput')
    const updated = input.updatedInput as Record<string, unknown>
    if (updated.command !== undefined && (typeof updated.command !== 'string' || !updated.command.trim() || updated.command.length > 12000 || updated.command.includes('\0'))) throw Error('Invalid updatedInput command')
    for (const val of Object.values(updated)) {
      if (typeof val === 'string' && val.includes('\0')) throw Error('Invalid updatedInput')
    }
    result.updatedInput = updated
  }
  if (!Object.keys(result).length) throw Error('Empty request response')
  return result
}

function parseSideOpenOptions(value: unknown): import('../../../shared/types/thread').ThreadSideOpenOptions | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw new MainRefusal('thread.side.invalidInput', {})
  const input = value as Record<string, unknown>
  const allowed = new Set(['provider', 'model', 'utilityModel', 'source', 'paneId', 'workspaceId', 'rootPath'])
  if (Object.keys(input).some(key => !allowed.has(key))) throw new MainRefusal('thread.side.invalidInput', {})
  const out: import('../../../shared/types/thread').ThreadSideOpenOptions = {}
  if (input.provider !== undefined) {
    if (input.provider !== 'claude' && input.provider !== 'codex' && input.provider !== 'antigravity') throw new MainRefusal('thread.side.invalidInput', {})
    out.provider = input.provider
  }
  if (input.model !== undefined) {
    if (typeof input.model !== 'string' || !/^[a-z0-9][a-z0-9._:/\[\]-]{0,199}$/i.test(input.model)) throw new MainRefusal('thread.side.invalidInput', {})
    out.model = input.model
  }
  if (input.utilityModel !== undefined) {
    if (typeof input.utilityModel !== 'string' || input.utilityModel.length > 120 || (input.utilityModel.trim() !== '' && !/^[a-z0-9][a-z0-9._:/\[\]-]{0,119}$/i.test(input.utilityModel.trim()))) {
      throw new MainRefusal('thread.side.invalidInput', {})
    }
    out.utilityModel = input.utilityModel.trim()
  }
  if (input.source !== undefined) {
    if (input.source !== 'thread' && input.source !== 'terminal') throw new MainRefusal('thread.side.invalidInput', {})
    out.source = input.source
  }
  if (input.paneId !== undefined) out.paneId = string(input.paneId)
  if (input.workspaceId !== undefined) out.workspaceId = string(input.workspaceId)
  if (input.rootPath !== undefined) out.rootPath = string(input.rootPath)
  return Object.keys(out).length ? out : undefined
}

export function registerThreadIpc(
  db: AppDatabase,
  mcp: ThreadMcpBindings,
  worktrees?: ThreadWorktreeHost,
  activity?: () => import('../services/agent-activity/read-model').AgentActivity | undefined,
  background?: ThreadBackgroundHost,
  sideTerminal?: import('../services/conversation/side-chat-context').ThreadSideTerminalHost,
  providerAccounts?: ProviderAccountsService
): { stop(): Promise<void>; manager: Promise<ThreadManager>; projects: ThreadProjectService } {
  const accountsRegistry = providerAccounts ?? new ProviderAccountsService(db)
  // B4: the account pool reads the setting and the provider's accounts, the effective default first as `null`.
  setAccountPoolSource({
    strategy: () => readAccountPoolStrategy(db),
    accounts: provider => {
      const effective = accountsRegistry.getDefault(provider).id
      return [null, ...accountsRegistry.list(provider).map(account => account.id).filter(id => id !== effective)]
    }
  })
  // The folder an account scope runs in: the pane's own root when it has one, else the workspace's.
  const workspaceCwd = (workspaceId: string, paneId?: string | null): string => {
    const ws = db.prepare('SELECT root_path FROM workspaces WHERE id = ?').get(workspaceId) as { root_path: string } | undefined
    if (!ws) throw new Error('Unknown workspace')
    if (!paneId) return ws.root_path
    const pane = db.prepare('SELECT root_path FROM panes WHERE id = ? AND workspace_id = ?').get(paneId, workspaceId) as { root_path: string | null } | undefined
    if (!pane) throw new Error('The pane does not belong to this workspace')
    return pane.root_path ?? ws.root_path
  }
  const threadProjects = new ThreadProjectService(db)
  const existingDirectory = (path: string | null | undefined): string | null => (path && existsSync(path) ? path : null)
  const fallbackAccountRoot = (): string => {
    for (const project of threadProjects.catalog().projects) {
      if (project.hidden) continue
      const found = project.contexts.find(ctx => existsSync(ctx.rootPath))
      if (found) return found.rootPath
    }
    return homedir()
  }
  const resolveAccountRoot = (context: AgentAccountContext, thread: ConversationThread | null): string => {
    const threadRoot = existingDirectory(thread?.rootPath)
    if (threadRoot) return threadRoot
    try {
      const primary = context.workspaceId.startsWith('thread:')
        ? threadProjects.context(context.workspaceId.slice('thread:'.length)).rootPath
        : workspaceCwd(context.workspaceId, context.paneId)
      const primaryRoot = existingDirectory(primary)
      if (primaryRoot) return primaryRoot
    } catch {
      // Native accounts are user-global: fall back cleanly when a project is hidden/removed,
      // an OxeCode workspace was closed, or first-run passes 'thread:first-run'.
    }
    return fallbackAccountRoot()
  }
  // Keep account/project implementation out of the startup entry bundle.
  const accounts: Promise<NativeAccountService> = import('../services/conversation/native-account.service').then(({ NativeAccountService, authScopeId }) => new NativeAccountService({
    resolve: async (context: AgentAccountContext): Promise<NativeAuthScope> => {
      let thread: ConversationThread | null = null
      if (context.threadId) {
        try { thread = (await manager).readThread(context.threadId) } catch { thread = null }
      }
      const sameWorkspace = !thread || thread.workspaceId === context.workspaceId || (Boolean(thread.projectId) && context.workspaceId === `thread:${thread.projectId}`)
      if (thread && (!sameWorkspace || thread.provider !== context.provider)) throw Error('Invalid account context')
      const profiles = new AgentService(db).list()
      const selected = thread?.agentProfileId ? profiles.find(p => p.agentProfileId === thread.agentProfileId) : undefined
      const profile = selected && !selected.parentProvider ? selected : profiles.find(p => p.provider === context.provider && !p.parentProvider)
      if (!profile || (profile.parentProvider ?? profile.provider) !== context.provider) throw Error('Configure the provider in Agent Settings')
      const root = resolveAccountRoot(context, thread)
      const accountId = context.accountId ?? thread?.accountId ?? accountsRegistry.getDefault(context.provider).id
      const accountEnv = accountsRegistry.resolveAccountEnv(context.provider, accountId)
      return { id: authScopeId(context.provider, profile.command, root, accountId, accountEnv), provider: context.provider, command: profile.command, cwd: root, accountId, accountEnv }
    },
    // A failed system open is the login's failure: the account shows it instead of waiting for a browser.
    openExternal: url => new Promise<void>((resolve, reject) => {
      if (!openExternalOrRecord(url, Date.now(), system => { system.then(resolve, reject) })) reject(Error('Login browser link unavailable'))
    }),
    changed: status => {
      if (status.state === 'connected' && (status.accountLabel || status.planLabel)) {
        const targetId = status.accountId ?? accountsRegistry.getDefault(status.provider).id
        try {
          accountsRegistry.updateMetadata(targetId, {
            ...(status.accountLabel ? { email: status.accountLabel } : {}),
            ...(status.planLabel ? { planLabel: status.planLabel } : {})
          })
        } catch { /* metadata refresh is best-effort */ }
      }
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send(IPC_CHANNELS.agentAccount.changed, status)
    },
    beforeLogin: async provider => {
      const service = await manager
      if (service.hasRunning(provider)) throw Error('Active turn')
      await service.refreshAccounts(provider)
    },
    connected: async provider => { await (await manager).refreshAccounts(provider) }
  }))
  // This load runs across several registrations. Attribute it independently
  // of whichever channel happens to await its own import at the same time.
  const runtimeModule = measureStartup('thread-runtime-import', () => import('../services/conversation/thread-runtime'))
  const sharedModels = Promise.all([
    runtimeModule,
    import('../services/conversation/thread-models')
  ]).then(([runtime, models]) => new models.ThreadModelService(
    thread => runtime.threadAgentProfile(db, thread).command, undefined, undefined,
    thread => accountsRegistry.resolveAccountEnv(thread.provider, thread.accountId)
  ))
  const streamTargets = new ThreadStreamTargets()
  const manager: Promise<ThreadManager> = runtimeModule.then(async module => {
    const accountService = await accounts
    const models = await sharedModels
    const service = measureStartup('thread-manager-create', () =>
      module.createThreadManager(db, accountService, mcp, models, accountsRegistry))
    // OXE-520: streamed text reaches the window within a frame, ahead of the batched thread:changed.
    service.configureStream((threadId, chunks, owner) => {
      markChat('dispatch')
      streamTargets.publish(threadId, chunks, () => service.streamWorkspace(threadId), owner)
    })
    if (sideTerminal) service.configureTerminal(sideTerminal)
    return service
  })
  // OXE-517: shortly after opening, each agent's latest conversation reads its account, models and commands into the caches.
  void manager.then(service => import('../services/conversation/thread-catalog-warm').then(({ scheduleCatalogWarm }) => scheduleCatalogWarm({
    list: () => service.list(), account: async context => (await accounts).read(context), models: id => service.models(id), commands: id => service.commands(id)
  }))).catch(() => undefined)
  const accountContext = (value: unknown): AgentAccountContext => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid account context')
    const input = value as Record<string, unknown>
    if (!isThreadProvider(input.provider)) throw Error('Invalid account provider')
    const accountId = input.accountId === undefined || input.accountId === null ? undefined : accountIdValue(input.accountId)
    return {
      provider: input.provider,
      workspaceId: string(input.workspaceId),
      ...(input.paneId ? { paneId: string(input.paneId) } : {}),
      ...(input.threadId ? { threadId: string(input.threadId) } : {}),
      ...(accountId !== undefined ? { accountId } : {})
    }
  }
  ipcMain.handle(IPC_CHANNELS.agentAccount.read, (event, context) => accounts.then(service => service.read(accountContext(context))))
  ipcMain.handle(IPC_CHANNELS.agentAccount.login, (event, context) => accounts.then(service => service.login(accountContext(context))))
  ipcMain.handle(IPC_CHANNELS.agentAccount.logout, (event, context) => accounts.then(service => service.logout(accountContext(context))))
  ipcMain.handle(IPC_CHANNELS.agentAccount.cancel, (event, id) => accounts.then(service => service.cancel(string(id))))
  ipcMain.handle(IPC_CHANNELS.agentAccount.code, (event, id, code) => accounts.then(service => service.submitCode(string(id), string(code))))
  ipcMain.handle(IPC_CHANNELS.agentAccount.browser, (event, id) => accounts.then(service => service.openBrowser(string(id))))
  ipcMain.handle(IPC_CHANNELS.agentAccount.listAccounts, (_event, rawProvider?: unknown) => {
    if (rawProvider === undefined || rawProvider === null) return accountsRegistry.list()
    if (typeof rawProvider === 'string') {
      if (!isThreadProvider(rawProvider)) throw new Error('Invalid account provider')
      return accountsRegistry.list(rawProvider)
    }
    const input = plainObject(rawProvider, ['provider'])
    if (input.provider === undefined || input.provider === null) return accountsRegistry.list()
    if (!isThreadProvider(input.provider)) throw new Error('Invalid account provider')
    return accountsRegistry.list(input.provider)
  })
  ipcMain.handle(IPC_CHANNELS.agentAccount.createAccount, (_event, rawInput: unknown) => {
    const input = plainObject(rawInput, ['provider', 'label'])
    if (!isThreadProvider(input.provider)) throw new Error('Invalid account provider')
    return accountsRegistry.create({ provider: input.provider, label: accountLabelValue(input.label) })
  })
  ipcMain.handle(IPC_CHANNELS.agentAccount.renameAccount, (_event, first: unknown, second?: unknown) => {
    if (typeof first === 'string' && second !== undefined) {
      return accountsRegistry.rename(accountIdValue(first), accountLabelValue(second))
    }
    if (second !== undefined) throw new MainRefusal('thread.invalidInput', {})
    const input = plainObject(first, ['id', 'label'])
    return accountsRegistry.rename(accountIdValue(input.id), accountLabelValue(input.label))
  })
  ipcMain.handle(IPC_CHANNELS.agentAccount.deleteAccount, async (_event, rawInput: unknown) => {
    const id = typeof rawInput === 'string' ? accountIdValue(rawInput) : accountIdValue(plainObject(rawInput, ['id']).id)
    const existing = accountsRegistry.get(id)
    accountsRegistry.delete(id)
    if (existing) void accounts.then(service => service.forget(existing.provider, id)).catch(() => {})
    return { deleted: true }
  })
  ipcMain.handle(IPC_CHANNELS.agentAccount.setDefaultAccount, (_event, rawInput: unknown) => {
    const id = typeof rawInput === 'string' ? accountIdValue(rawInput) : accountIdValue(plainObject(rawInput, ['id']).id)
    return accountsRegistry.setDefault(id)
  })
  ipcMain.handle(IPC_CHANNELS.agentAccount.continueThread, async (_event, rawInput: unknown) => {
    const input = plainObject(rawInput, ['threadId', 'accountId', 'provider'])
    const threadId = string(input.threadId)
    const accountId = accountIdValue(input.accountId)
    let targetProvider: ThreadProvider | undefined
    if (input.provider !== undefined) {
      if (!isThreadProvider(input.provider)) throw new Error('Invalid account provider')
      targetProvider = input.provider
    }
    const record = accountsRegistry.get(accountId)
    if (!record) throw new Error('Account not found')
    if (targetProvider && record.provider !== targetProvider) throw new Error('Account does not match target provider')
    const service = await manager
    return service.continueOnAccount(threadId, accountId, targetProvider ?? record.provider)
  })
  ipcMain.handle(IPC_CHANNELS.thread.projects, event => import('../services/conversation/thread-projects').then(module => module.threadProjectCatalog(db)))
  ipcMain.handle(IPC_CHANNELS.thread.addProject, (event, rootPath: unknown) => threadProjects.add(string(rootPath)))
  ipcMain.handle(IPC_CHANNELS.thread.relinkProject, (event, projectId: unknown, rootPath: unknown) => threadProjects.relink(string(projectId), string(rootPath)))
  ipcMain.handle(IPC_CHANNELS.thread.setProjectHidden, (event, projectId: unknown, hidden: unknown) => {
    if (typeof hidden !== 'boolean') throw Error('Invalid project visibility'); threadProjects.setHidden(string(projectId), hidden)
  })
  const catalog = process.env.OXESPACE_CATALOG_SHADOW === '1' ? new ThreadCatalogObserver() : undefined
  ipcMain.handle(IPC_CHANNELS.thread.list, (event, ids?: unknown) => {
    const filter = ids === undefined ? undefined : stringList(ids, 64)
    if (filter?.some(id => id.length > 256)) throw Error('Invalid thread filter')
    return manager.then(service => {
      const threads = filter ? service.list(filter) : service.list()
      catalog?.threads(event, threads, filter)
      return threads
    })
  })
  ipcMain.handle(IPC_CHANNELS.thread.runningForClose, () => manager.then(service => service.runningForClose()))
  // Read-only summary for the window (activity center, the sidebar's mini card): with the command and the policy verdict.
  ipcMain.handle(IPC_CHANNELS.thread.pendingRequestsAll, event => manager.then(() => import('../services/conversation/thread-history')).then(module => new module.ThreadHistory(db).pendingRequestsForWindow()))
  // Side chats (B1.2, OXE-466) load on the first open. Their events go only to the window that opened them, which takes them along when it closes.
  let sideChats: Promise<import('../services/conversation/thread-side-chat').ThreadSideChats> | null = null
  const sides = () => sideChats ??= manager.then(async service => (await import('../services/conversation/thread-side-runtime')).createThreadSideChats(db, mcp.bridge, service, process.platform, sideTerminal, accountsRegistry))
  ipcMain.handle(IPC_CHANNELS.thread.sideOpen, async (event, id: unknown, rawOptions?: unknown) => {
    const threadId = string(id), options = parseSideOpenOptions(rawOptions), contents = event.sender, chats = await sides()
    const result = await chats.open(threadId, side => { if (!contents.isDestroyed()) contents.send(IPC_CHANNELS.thread.onSideEvent, side) }, options)
    if (result.ok) contents.once('destroyed', () => { void chats.close(result.side.sideId) })
    return result
  })
  ipcMain.handle(IPC_CHANNELS.thread.sideSend, (event, sideId: unknown, text: unknown) => sides().then(chats => chats.send(sideId, text)))
  ipcMain.handle(IPC_CHANNELS.thread.sideClose, (event, sideId: unknown) => sides().then(chats => chats.close(sideId)))
  ipcMain.handle(IPC_CHANNELS.thread.setStreamTargets, async (event, targets: unknown) => {
    const sender = event.sender, frame = event.senderFrame
    const service = await manager
    if (sender.isDestroyed() || !frame || sender.mainFrame !== frame) return
    streamTargets.clear(sender)
    if (!Array.isArray(targets) || targets.length > 2) throw Error('Invalid stream targets')
    const validated = targets.map(target => ({ id: string(target?.id), workspaceId: string(target?.workspaceId) }))
    streamTargets.replace(sender, validated, id => service.streamWorkspace(id))
  })
  const turnWindow = (value: unknown): 1 | undefined => {
    if (value !== undefined && value !== 1) throw Error('Invalid turn window version')
    return value
  }
  ipcMain.handle(IPC_CHANNELS.thread.read, (event, id: unknown, version: unknown) =>
    manager.then(service => service.readForRenderer(string(id), turnWindow(version))))
  ipcMain.handle(IPC_CHANNELS.thread.executePlan, (event, id: unknown, turnId: unknown) => manager.then(service => service.executePlan(string(id), string(turnId))))
  ipcMain.handle(IPC_CHANNELS.thread.retryTurn, (event, id: unknown, turnId: unknown, options: unknown) => {
    const restoreFiles = Boolean(options && typeof options === 'object' && (options as Record<string, unknown>).restoreFiles === true)
    return manager.then(service => service.retryTurn(string(id), string(turnId), { restoreFiles }))
  })
  ipcMain.handle(IPC_CHANNELS.thread.editPrompt, (event, id: unknown, turnId: unknown, text: unknown, options: unknown) => {
    const restoreFiles = Boolean(options && typeof options === 'object' && (options as Record<string, unknown>).restoreFiles === true)
    return manager.then(service => service.editPrompt(string(id), string(turnId), message(text), { restoreFiles }))
  })
  ipcMain.handle(IPC_CHANNELS.thread.readSince, (event, id: unknown, cursor: unknown) => {
    const input = cursor && typeof cursor === 'object' ? cursor as Record<string, unknown> : {}
    const epoch = string(input.epoch), revision = optionalInteger(input.revision, 0, Number.MAX_SAFE_INTEGER)
    if (revision === undefined || epoch.length > 64) throw Error('Invalid thread cursor')
    if (input.turnPatches !== undefined && input.turnPatches !== true) throw Error('Invalid turn patch option')
    return manager.then(service => service.readSinceForRenderer(string(id), { epoch, revision, ...(input.turnPatches === true ? { turnPatches: true } : {}) }))
  })
  ipcMain.handle(IPC_CHANNELS.thread.history, (event, id: unknown, before: unknown, limit: unknown, version: unknown) => manager.then(service =>
    service.historyPage(string(id), optionalInteger(before, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER), optionalInteger(limit, 1, 500), turnWindow(version))))
  ipcMain.handle(IPC_CHANNELS.thread.attach, (event, id: unknown, input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Invalid attachment')
    const value = input as Record<string, unknown>
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(String(value.mimeType))) throw Error('Unsupported attachment type')
    if (!(value.data instanceof ArrayBuffer) && !ArrayBuffer.isView(value.data)) throw Error('Invalid attachment data')
    return manager.then(service => service.attach(string(id), { name: string(value.name), mimeType: value.mimeType as import('../../../shared/types/thread').ThreadAttachment['mimeType'], data: value.data as ArrayBuffer | Uint8Array }))
  })
  ipcMain.handle(IPC_CHANNELS.thread.removeAttachment, (event, id: unknown, attachmentId: unknown) => manager.then(service => service.removeAttachment(string(id), string(attachmentId))))
  ipcMain.handle(IPC_CHANNELS.thread.artifact, (event, id: unknown, artifactId: unknown) => manager.then(service => service.artifact(string(id), string(artifactId))))
  ipcMain.handle(IPC_CHANNELS.thread.exportDraft, async (event, text: unknown) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner) throw Error('Invalid draft sender')
    return exportDraft(text, async () => {
      const result = await dialog.showSaveDialog(owner, { defaultPath: 'draft.txt' })
      return result.canceled ? undefined : result.filePath
    })
  })
  ipcMain.handle(IPC_CHANNELS.thread.exportPortable, async (event, id: unknown) => {
    const service = await manager, threadId = string(id), { thread } = service.read(threadId)
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options = { title: 'Export conversation', defaultPath: `${thread.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').slice(0, 80) || 'conversation'}.oxethread.json`, filters: [{ name: 'OXESpace conversation', extensions: ['json'] }] }
    const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return null
    await writeFile(result.filePath, service.exportPortable(threadId), { encoding: 'utf8', flag: 'wx' }).catch(async error => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      await writeFile(result.filePath!, service.exportPortable(threadId), 'utf8')
    })
    return result.filePath
  })
  ipcMain.handle(IPC_CHANNELS.thread.importPortable, async (event, id: unknown) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: import('electron').OpenDialogOptions = { title: 'Import conversation', properties: ['openFile'], filters: [{ name: 'OXESpace conversation', extensions: ['json'] }] }
    const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length !== 1) return null
    const input = await readFile(result.filePaths[0], 'utf8')
    return (await manager).importPortable(string(id), input)
  })
  ipcMain.handle(IPC_CHANNELS.thread.projectDiff, (event, id: unknown) => manager.then(service => service.projectDiff(string(id))))
  ipcMain.handle(IPC_CHANNELS.thread.models, (event, id: unknown, refresh: unknown) => manager.then(service => service.models(string(id), refresh === true)))
  ipcMain.handle(IPC_CHANNELS.thread.providerModels, async (_event, provider: unknown, rootPath?: unknown, refresh?: unknown) => {
    if (provider !== 'codex' && provider !== 'claude' && provider !== 'antigravity') throw new Error('Invalid thread provider')
    const folder = rootPath === undefined ? undefined : existingDirectory(string(rootPath))
    const cwd = folder ?? fallbackAccountRoot()
    const synthetic: ConversationThread = {
      id: '', workspaceId: '', projectId: '', rootPath: cwd, provider,
      nativeSessionId: null, title: '', pinned: false, status: 'idle', createdAt: 0, updatedAt: 0
    }
    return (await sharedModels).list(synthetic, refresh === true)
  })
  ipcMain.handle(IPC_CHANNELS.thread.command, (event, id: unknown, text: unknown) => manager.then(service => service.command(string(id), string(text))))
  ipcMain.handle(IPC_CHANNELS.thread.observe, (event, id, reference) => {
    const threadId = string(id)
    if (reference === undefined) return manager.then(service => service.observe(threadId))
    const occurrence = string(reference)
    if (!occurrence.startsWith(RECOVERY_PREFIX) || occurrence.length === RECOVERY_PREFIX.length) throw new MainRefusal('thread.invalidInput', {})
    return manager.then(service => service.observe(threadId, occurrence))
  })
  ipcMain.handle(IPC_CHANNELS.thread.recover, (event, id: unknown) => manager.then(service => service.recover(string(id))))
  // The list is validated in main (provider, bounded strings, at most 8, no duplicate, not the conversation's own model).
  ipcMain.handle(IPC_CHANNELS.thread.setBackupModels, async (_event, id: unknown, backups: unknown) => (await manager).setBackupModels(string(id), backups))
  ipcMain.handle(IPC_CHANNELS.thread.configure, async (event, id: unknown, input: unknown, revision: unknown) => {
    if (!input || typeof input !== 'object' || !Number.isSafeInteger(revision) || Number(revision) < 0) throw Error('Invalid configuration')
    const value = input as Record<string, unknown>
    if (Object.keys(value).some(key => !['model', 'reasoningEffort', 'access', 'networkAccess', 'approvalPolicy', 'mode', 'customAgentId', 'hooksEnabled', 'disabledMcpTools', 'accountId'].includes(key))) throw Error('Unknown configuration field')
    if (value.model !== undefined && (typeof value.model !== 'string' || !/^[a-z0-9][a-z0-9._:/\[\]-]{0,199}$/i.test(value.model))) throw Error('Invalid model')
    if (value.reasoningEffort !== undefined && (typeof value.reasoningEffort !== 'string' || !/^[a-z0-9_-]{1,30}$/i.test(value.reasoningEffort))) throw Error('Invalid effort')
    if (value.access !== undefined && !['read-only', 'workspace-write', 'full-access'].includes(String(value.access))) throw Error('Invalid access mode')
    if (value.networkAccess !== undefined && typeof value.networkAccess !== 'boolean') throw Error('Invalid network access')
    if (value.approvalPolicy !== undefined && !['untrusted', 'on-request', 'never'].includes(String(value.approvalPolicy))) throw Error('Invalid approval policy')
    if (value.mode !== undefined && !['default', 'plan', 'acceptEdits', 'ask'].includes(String(value.mode))) throw Error('Invalid collaboration mode')
    if (value.customAgentId !== undefined && value.customAgentId !== null && value.customAgentId !== '' && (typeof value.customAgentId !== 'string' || !/^(?:personal:)?[a-z0-9][a-z0-9._-]{0,79}$/i.test(value.customAgentId))) throw Error('Invalid custom agent')
    if (value.hooksEnabled !== undefined && typeof value.hooksEnabled !== 'boolean') throw Error('Invalid hooks setting')
    if (value.disabledMcpTools !== undefined) {
      if (!Array.isArray(value.disabledMcpTools) || value.disabledMcpTools.length > 500 || value.disabledMcpTools.some(item => typeof item !== 'string' || !/^[A-Za-z0-9_.-]{1,100}\/(\*|[A-Za-z0-9_.-]{1,200})$/.test(item))) {
        throw Error('Invalid disabled MCP tools')
      }
    }
    const threadId = string(id)
    const service = await manager
    if ('accountId' in value) {
      const { accountId: rawAccountId, ...restConfig } = value
      const targetAccountId = rawAccountId === null || rawAccountId === undefined ? null : accountIdValue(rawAccountId)
      if (targetAccountId !== null) {
        const record = accountsRegistry.get(targetAccountId)
        if (!record || record.provider !== service.readThread(threadId).provider) throw Error('Invalid account for provider')
      }
      if (Object.keys(restConfig).length > 0) await service.configure(threadId, restConfig, Number(revision))
      else if ((service.readThread(threadId).configurationRevision ?? 0) !== Number(revision)) throw Error('Configuration changed. Refresh this conversation and try again.')
      return service.switchAccount(threadId, targetAccountId)
    }
    return service.configure(threadId, value, Number(revision))
  })
  ipcMain.handle(IPC_CHANNELS.thread.commands, (event, id: unknown, forceRefresh: unknown) => {
    if (forceRefresh !== undefined && typeof forceRefresh !== 'boolean') throw Error('Invalid command refresh input')
    return manager.then(service => service.commands(string(id), forceRefresh === true))
  })
  ipcMain.handle(IPC_CHANNELS.thread.listCustomAgents, (_event, rootPath: unknown) => {
    const folder = string(rootPath)
    return import('../services/conversation/custom-agents.service').then(module => module.discoverCustomAgents(folder))
  })
  const dimension = (value: unknown): number => {
    if (!Number.isInteger(value) || Number(value) < 2 || Number(value) > 500) throw Error('Invalid terminal dimensions')
    return value as number
  }
  ipcMain.handle(IPC_CHANNELS.thread.create, async (event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new MainRefusal('thread.invalidInput', {})
    const value = input as Record<string, unknown>
    if (value.provider !== 'codex' && value.provider !== 'claude' && value.provider !== 'antigravity') throw new Error('Invalid thread provider')
    const rawProjectId = string(value.projectId)
    let context: { projectId: string; rootPath: string }
    if (rawProjectId.startsWith('oxeagent:')) {
      const slug = rawProjectId.slice('oxeagent:'.length)
      const { OxeAgentsService } = await import('../services/conversation/oxe-agents.service')
      const personal = new OxeAgentsService().get(slug)
      if (!personal) throw new Error('OxeAgent not found')
      context = threadProjects.ensureOxeAgentProject(personal.slug, personal.homePath, personal.name)
    } else {
      context = threadProjects.context(rawProjectId, value.rootPath === undefined ? undefined : string(value.rootPath))
    }
    const service = await manager
    // A conversation the person creates starts with the access chosen on the opening screen, or the Settings default.
    if (value.access !== undefined && !isThreadAccess(value.access)) throw new Error('Invalid access mode')
    const accountId = value.accountId === undefined || value.accountId === null ? undefined : accountIdValue(value.accountId)
    if (accountId !== undefined) {
      const record = accountsRegistry.get(accountId)
      if (!record || record.provider !== value.provider) throw new Error('Invalid account for provider')
    }
    const access = value.access !== undefined ? value.access : service.newConversationAccess()
    if (value.worktree === undefined) {
      const workspaceId = context.projectId.startsWith('oxeagent:') ? context.projectId : `thread:${context.projectId}`
      const created = service.create({ workspaceId, projectId: context.projectId, rootPath: context.rootPath, provider: value.provider, access })
      return accountId !== undefined ? service.switchAccount(created.thread.id, accountId) : created
    }
    // A new branch in its own worktree: registered as another directory of the same project, so the
    // conversation, its panels and its checkpoints all work there. Nothing is kept if any step fails.
    if (!worktrees) throw new Error('Worktrees are unavailable in this session.')
    const request = value.worktree as Record<string, unknown> | null
    if (!request || typeof request !== 'object') throw new Error('Invalid worktree input')
    for (const key of ['branch', 'baseRef'] as const) if (request[key] !== undefined && (typeof request[key] !== 'string' || (request[key] as string).length > 240)) throw new Error(`Invalid worktree ${key}`)
    if (request.allowDirtyBase !== undefined && typeof request.allowDirtyBase !== 'boolean') throw new Error('Invalid worktree allowDirtyBase')
    let created: Awaited<ReturnType<typeof createThreadWorktree>>
    try {
      created = await createThreadWorktree(worktrees, context.rootPath, { branch: request.branch as string | undefined, baseRef: request.baseRef as string | undefined, allowDirtyBase: request.allowDirtyBase === true })
    } catch (error) {
      // The cause travels in the text: Electron keeps nothing but the message of an error crossing IPC.
      throw error instanceof ThreadWorktreeError ? new Error(tagThreadWorktreeError(error.code, error.message)) : error
    }
    try {
      threadProjects.addContext(context.projectId, created.rootPath)
      // What creating it reported goes with the conversation: the dialog closes as soon as it opens.
      const ownedWorktree = {
        path: created.rootPath,
        branch: created.branch,
        projectRoot: context.rootPath,
        baseSha: created.baseSha,
        createdAt: Date.now(),
        ...(created.notices ? { notices: created.notices.slice(0, 20) } : {}),
        ...(created.report ? { report: created.report } : {})
      }
      const snapshot = service.create({ workspaceId: `thread:${context.projectId}`, projectId: context.projectId, rootPath: created.rootPath, provider: value.provider, ownedWorktree, access })
      return accountId !== undefined ? await service.switchAccount(snapshot.thread.id, accountId) : snapshot
    } catch (error) {
      threadProjects.removeContext(context.projectId, created.rootPath)
      await discardThreadWorktree(context.rootPath, created.rootPath, created.branch)
      throw error
    }
  })
  ipcMain.handle(IPC_CHANNELS.thread.send, (event, id: unknown, text: unknown, attachmentIds: unknown, marker?: unknown, review?: unknown) => {
    if (review !== undefined) {
      const input = plainObject(review, ['batchId', 'recipient', 'checkOnly'])
      const batchId = string(input.batchId), recipient = string(input.recipient), prompt = message(text), threadId = string(id)
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(batchId) ||
        marker !== undefined || stringList(attachmentIds, 8).length || typeof input.checkOnly !== 'boolean' ||
        !prompt.startsWith('Review comments on the current diff (')) throw new MainRefusal('thread.invalidInput', {})
      const request = { batchId, recipient, checkOnly: input.checkOnly }
      return manager.then(service => submitReview(db, service, threadId, prompt, request))
    }
    markChat('received')
    // OXE-515: the window's send answers once its prompt is saved; the agent starts after the answer.
    return manager.then(service => service.send(string(id), message(text), stringList(attachmentIds, 8), windowOrigin(marker), true))
      .then(result => { markChat('saved'); return result })
  })
  ipcMain.handle(IPC_CHANNELS.thread.turnFiles, (event, id: unknown, turnId: unknown) => manager.then(service => service.turnFiles(string(id), string(turnId))))
  ipcMain.handle(IPC_CHANNELS.thread.turnsFiles, (event, id: unknown, turnIds: unknown) => manager.then(service => service.turnsFiles(string(id), stringList(turnIds, 50))))
  ipcMain.handle(IPC_CHANNELS.thread.undoTurnFile, (event, id: unknown, turnId: unknown, path: unknown) => manager.then(service => service.undoTurnFile(string(id), string(turnId), string(path))))
  ipcMain.handle(IPC_CHANNELS.thread.turnFileHunks, (event, id: unknown, turnId: unknown, path: unknown) => manager.then(service => service.turnFileHunks(string(id), string(turnId), string(path))))
  ipcMain.handle(IPC_CHANNELS.thread.undoTurnHunk, (event, id: unknown, turnId: unknown, path: unknown, hunkId: unknown) => manager.then(service => service.undoTurnHunk(string(id), string(turnId), string(path), string(hunkId))))
  ipcMain.handle(IPC_CHANNELS.thread.permissionRules, (event, id: unknown) => manager.then(service => service.permissionRules(string(id))))
  ipcMain.handle(IPC_CHANNELS.thread.addPermissionRule, (event, id: unknown, rule: unknown) => {
    const input = parsePermissionRuleInput(rule)
    return manager.then(service => service.addPermissionRule(string(id), input))
  })
  ipcMain.handle(IPC_CHANNELS.thread.removePermissionRule, (event, id: unknown, ruleId: unknown) => manager.then(service => service.removePermissionRule(string(id), string(ruleId))))
  ipcMain.handle(IPC_CHANNELS.thread.autoApproveReads, event => manager.then(service => service.autoApproveReads()))
  ipcMain.handle(IPC_CHANNELS.thread.setAutoApproveReads, (event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw Error('Choose on or off')
    return manager.then(service => service.setAutoApproveReads(enabled))
  })
  ipcMain.handle(IPC_CHANNELS.thread.idleSuspendMinutes, event => manager.then(service => service.idleSuspendMinutes()))
  ipcMain.handle(IPC_CHANNELS.thread.accountPool, () => readAccountPoolStrategy(db))
  ipcMain.handle(IPC_CHANNELS.thread.setAccountPool, (_event, strategy: unknown) => writeAccountPoolStrategy(db, strategy))
  ipcMain.handle(IPC_CHANNELS.thread.claudeArtifacts, () => readClaudeArtifacts(db))
  ipcMain.handle(IPC_CHANNELS.thread.setClaudeArtifacts, (_event, enabled: unknown) => writeClaudeArtifacts(db, enabled))
  ipcMain.handle(IPC_CHANNELS.thread.newConversationAccess, event => manager.then(service => service.newConversationAccess()))
  ipcMain.handle(IPC_CHANNELS.thread.setNewConversationAccess, (event, access: unknown) => manager.then(service => service.setNewConversationAccess(access)))
  ipcMain.handle(IPC_CHANNELS.thread.setIdleSuspendMinutes, (event, minutes: unknown) => {
    if (typeof minutes !== 'number' || !Number.isInteger(minutes)) throw Error('Choose a number of minutes')
    return manager.then(service => service.setIdleSuspendMinutes(minutes))
  })
  ipcMain.handle(IPC_CHANNELS.thread.shellCheck, (event, command: unknown) => {
    if (typeof command !== 'string' || !command.trim() || command.length > 4096) throw Error('Give a command of up to 4096 characters')
    return shellCheck(command)
  })
  ipcMain.handle(IPC_CHANNELS.thread.debugEvents, (event, id: unknown, options: unknown) => {
    const value = options && typeof options === 'object' && !Array.isArray(options) ? options as Record<string, unknown> : {}
    const filter = typeof value.filter === 'string' ? value.filter.slice(0, 500) : undefined
    const before = typeof value.before === 'number' && Number.isInteger(value.before) ? value.before : undefined
    const limit = typeof value.limit === 'number' && Number.isInteger(value.limit) ? value.limit : undefined
    return manager.then(service => service.debugEvents(string(id), { filter, before, limit }))
  })
  ipcMain.handle(IPC_CHANNELS.thread.usageSummary, (event, id: unknown, options: unknown) => {
    const value = options && typeof options === 'object' && !Array.isArray(options) ? options as Record<string, unknown> : {}
    const scope = value.scope === 'thread' || value.scope === 'all' ? value.scope : 'project' as const
    const days = typeof value.days === 'number' && Number.isInteger(value.days) ? value.days : undefined
    return manager.then(service => service.usageSummary(string(id), { scope, days }))
  })
  ipcMain.handle(IPC_CHANNELS.thread.auditLog, (event, id: unknown, options: unknown) => {
    const value = options && typeof options === 'object' && !Array.isArray(options) ? options as Record<string, unknown> : {}
    const scope = value.scope === 'project' ? 'project' as const : 'thread' as const
    const before = typeof value.before === 'number' && Number.isFinite(value.before) ? value.before : undefined
    const limit = typeof value.limit === 'number' && Number.isInteger(value.limit) ? value.limit : undefined
    return manager.then(service => service.auditLog(string(id), { scope, before, limit }))
  })
  ipcMain.handle(IPC_CHANNELS.thread.stopTask, (event, id: unknown, taskId: unknown) => manager.then(service => service.stopTask(string(id), string(taskId))))
  ipcMain.handle(IPC_CHANNELS.thread.steer, (event, id: unknown, text: unknown, attachmentIds: unknown, marker?: unknown) =>
    manager.then(service => service.steer(string(id), message(text), stringList(attachmentIds, 8), windowOrigin(marker))))
  ipcMain.handle(IPC_CHANNELS.thread.updateQueued, (event, id: unknown, itemId: unknown, text: unknown) => manager.then(service => service.updateQueued(string(id), string(itemId), message(text))))
  ipcMain.handle(IPC_CHANNELS.thread.deleteQueued, (event, id: unknown, itemId: unknown, preserveAttachments: unknown) => manager.then(service => service.deleteQueued(string(id), string(itemId), preserveAttachments === true)))
  ipcMain.handle(IPC_CHANNELS.thread.reorderQueued, (event, id: unknown, itemIds: unknown) => manager.then(service => service.reorderQueued(string(id), stringList(itemIds, 100))))
  ipcMain.handle(IPC_CHANNELS.thread.contextUsage, (event, id: unknown) => manager.then(service => service.contextUsage(string(id))))
  ipcMain.handle(IPC_CHANNELS.thread.resumeQueue, (event, id: unknown) => manager.then(service => service.resumeQueue(string(id))))
  ipcMain.handle(IPC_CHANNELS.thread.sendQueuedNow, (event, id: unknown, itemId: unknown) => manager.then(service => service.sendQueuedNow(string(id), string(itemId))))
  ipcMain.handle(IPC_CHANNELS.thread.interrupt, (event, id: unknown) => manager.then(service => service.interrupt(string(id))))
  ipcMain.handle(IPC_CHANNELS.thread.approve, (event, id: unknown, request: unknown, decision: unknown) => {
    if (decision !== 'accept' && decision !== 'decline') throw new Error('Invalid approval decision')
    return manager.then(service => service.approve(string(id), string(request), decision))
  })
  ipcMain.handle(IPC_CHANNELS.thread.respond, (event, id: unknown, request: unknown, response: unknown) => {
    return manager.then(service => service.respond(string(id), string(request), requestResponse(response)))
  })
  ipcMain.handle(IPC_CHANNELS.thread.respondPending, async (event, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid pending response')
    const input = value as Record<string, unknown>
    if (Object.keys(input).some(key => !['threadId', 'requestId', 'generation', 'response'].includes(key))) throw new Error('Unknown pending response field')
    const pending = await import('../services/conversation/thread-pending-response')
    const parsed = { threadId: string(input.threadId), requestId: string(input.requestId), generation: pending.listedGeneration(input.generation), response: requestResponse(input.response) }
    return pending.respondPending(await manager, parsed)
  })
  ipcMain.handle(IPC_CHANNELS.thread.pin, (event, id: unknown, pinned: unknown) => {
    if (typeof pinned !== 'boolean') throw new Error('Invalid pin input')
    return manager.then(service => service.pin(string(id), pinned))
  })
  ipcMain.handle(IPC_CHANNELS.thread.keepAfterPr, (event, id: unknown, prNumber: unknown) => {
    if (typeof prNumber !== 'number' || !Number.isSafeInteger(prNumber) || prNumber <= 0) throw new Error('Invalid pull request number')
    return manager.then(service => service.keepAfterPr(string(id), prNumber))
  })
  let fallbackActivity: import('../services/agent-activity/read-model').AgentActivity | null = null
  const resolveActivity = async (): Promise<import('../services/agent-activity/read-model').AgentActivity> => {
    const provided = activity?.()
    if (provided) return provided
    if (fallbackActivity) return fallbackActivity
    const [{ AgentActivity }, { productionHostsFor }, { policyStore }] = await Promise.all([
      import('../services/agent-activity/read-model'),
      import('../services/http-audit/production-hosts'),
      import('../services/policy')
    ])
    fallbackActivity = new AgentActivity(db, { isProductionHost: productionHostsFor({ db, policy: policyStore() ?? undefined }) })
    return fallbackActivity
  }
  ipcMain.handle(IPC_CHANNELS.thread.agentSummary, (_event, id: unknown) => {
    const threadId = string(id)
    return Promise.all([manager, resolveActivity(), import('../services/agent-activity/thread-summary')]).then(async ([service, act, { threadAgentSummary }]) => {
      let snapshot: import('../../../shared/types/thread').ThreadSnapshot
      try {
        snapshot = service.read(threadId)
      } catch {
        return null
      }
      const extraFailedSources: string[] = []
      let files: number | null = null
      try {
        // OXE-413: counted from the bookkeeping; places() would read every place's HEAD with git.
        files = service.placeFileCount(threadId)
      } catch {
        extraFailedSources.push('files')
      }
      let agentPaneIds: string[]
      try {
        const panes = await service.panes(threadId)
        agentPaneIds = panes.filter(pane => pane.group === 'agent').map(pane => pane.paneId)
      } catch {
        agentPaneIds = []
      }
      return threadAgentSummary({
        activity: act,
        threadId,
        agentPaneIds,
        files,
        events: snapshot.events,
        extraFailedSources
      })
    })
  })
  registerThreadWorktreeIpc({ db, manager, threadProjects, worktrees, id: string })
  registerThreadSectionsIpc({ db })
  registerThreadPlacesIpc({ manager })
  registerThreadSessionsIpc({ manager })
  registerAgentRuntimeIpc(manager)
  forwardPlacesChanged({ manager })
  const cockpit = registerThreadCockpitIpc(manager, background, catalog)
  return { manager, projects: threadProjects, stop: async () => { streamTargets.stop(); cockpit.stop(); await sideChats?.then(chats => chats.stop()).catch(() => {}); await (await accounts).stop(); await (await manager).stop() } }
}

/** F6 A19/A22: OXESpace's own background jobs and PR lookup for a conversation. */
export interface ThreadBackgroundHost {
  jobs(thread: { id: string; workspaceId: string; rootPath: string }): BackgroundJobEntry[]
  onJobsChanged?(listener: () => void): () => void
  pullRequest?(input: { rootPath: string; branch: string }): Promise<{ number: number } | null>
}

/**
 * F6 (ccr-f6-conversation.md §Contract): steer with a queued message, and the tool tabs and background shells as read
 * models. Each push carries only { threadId }, sent when what the window would read changed (coalesced per conversation).
 */
function registerThreadCockpitIpc(manager: Promise<ThreadManager>, background?: ThreadBackgroundHost, catalog?: ThreadCatalogObserver): { stop(): void } {
  const toolTabs = async (service: ThreadManager, id: string): Promise<ThreadToolTabEntry[]> => {
    const { tools } = service.readToolSummary(id), seen = new Set<string>()
    const counts = { queries: 0, http: 0, containers: 0 }
    for (const tool of tools) {
      if (seen.has(tool.id)) continue
      seen.add(tool.id)
      const kind = classifyToolRowKind(tool.name)
      if (kind === 'query') counts.queries += 1
      else if (kind === 'http') counts.http += 1
      else if (kind === 'container') counts.containers += 1
    }
    // 1.5.2: the Terminal and Pull request tabs left, so neither the panes nor the PR (a gh call) are read for the tabs.
    // OXE-413: the files are counted from the bookkeeping. This runs on every change (250 ms apart while a turn streams);
    // places() read each place's HEAD and branch with git, ~30 git processes a second.
    const files = ((): number | null => { try { return service.placeFileCount(id) } catch { return null } })()
    return threadToolTabs({
      summary: { databases: counts.queries, http: counts.http, containers: counts.containers },
      files,
      panes: null,
      pullRequest: null
    })
  }
  const source = (service: ThreadManager, id: string): BackgroundShellsInput => {
    const { thread, events } = service.readBackgroundSource(id)
    let jobs: BackgroundJobEntry[]
    try { jobs = background?.jobs(thread) ?? [] } catch { jobs = [] }
    return { events, jobs, live: !!thread.connection && thread.connection.state !== 'closed' && !thread.connection.suspendedAt }
  }
  const push = (channel: string, threadId: string): void => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed() || window.webContents.isDestroyed()) continue
      window.webContents.send(channel, { threadId })
    }
  }
  const watchers = new Map<string, ReturnType<typeof watchBackground>>()
  const lastTabs = new Map<string, string>(), lastShells = new Map<string, string>(), pending = new Map<string, ReturnType<typeof setTimeout>>()
  const watch = (service: ThreadManager, id: string): void => {
    const existing = watchers.get(id)
    if (existing) { existing.refresh(); return }
    if (watchers.size >= 64) { const [oldest, stop] = [...watchers][0]; stop(); watchers.delete(oldest) }
    watchers.set(id, watchBackground({ source: () => source(service, id), onChange: () => push(IPC_CHANNELS.thread.backgroundChanged, id) }))
  }
  const setBounded = (map: Map<string, string>, key: string, value: string): void => {
    map.delete(key)
    map.set(key, value)
    if (map.size > 64) { const oldest = map.keys().next().value; if (oldest !== undefined) map.delete(oldest) }
  }
  const changed = (service: ThreadManager, id: string): void => {
    if (pending.has(id)) return
    pending.set(id, setTimeout(() => {
      pending.delete(id)
      void (async () => {
        const tabs = JSON.stringify(await toolTabs(service, id))
        if (lastTabs.has(id) && lastTabs.get(id) !== tabs) push(IPC_CHANNELS.thread.toolTabsChanged, id)
        setBounded(lastTabs, id, tabs)
        if (!watchers.has(id)) return
        const shells = JSON.stringify(backgroundShells(source(service, id)))
        if (lastShells.get(id) !== shells) push(IPC_CHANNELS.thread.backgroundChanged, id)
        setBounded(lastShells, id, shells)
        watch(service, id)
      })().catch(() => undefined)
    }, 250))
  }
  let unsubscribe: Array<() => void> = []
  void manager.then(service => {
    unsubscribe = [
      service.subscribe('*', id => changed(service, id)),
      service.subscribePlaces('*', id => changed(service, id)),
      ...(background?.onJobsChanged ? [background.onJobsChanged(() => { for (const id of watchers.keys()) changed(service, id) })] : [])
    ]
  }, () => undefined)
  const prSummaryFetcherPromise = import('../services/pull-request/thread-pr-tracker').then(m => new m.ThreadPrSummaryFetcher())
  ipcMain.handle(IPC_CHANNELS.thread.prSummaries, async (_event, rawThreadIds?: unknown) => {
    const service = await manager
    const filterIds = Array.isArray(rawThreadIds) ? new Set(rawThreadIds.filter((id): id is string => typeof id === 'string' && id.length > 0)) : null
    const candidates = service.list().filter(item => item.linkedPrs?.length && (!filterIds || filterIds.has(item.id)))
    if (candidates.length === 0) return {}
    const fetcher = await prSummaryFetcherPromise
    const allPrs = candidates.flatMap(item => item.linkedPrs ?? [])
    const hydrated = await fetcher.hydrate(allPrs)
    const byKey = new Map(hydrated.map(pr => [`${pr.repo.toLowerCase()}#${pr.number}`, pr]))
    const out: Record<string, typeof hydrated> = {}
    for (const item of candidates) {
      const next = (item.linkedPrs ?? []).map(pr => byKey.get(`${pr.repo.toLowerCase()}#${pr.number}`) ?? pr)
      out[item.id] = next
      if (JSON.stringify(next) !== JSON.stringify(item.linkedPrs)) {
        (service as unknown as { setLinkedPrs?: (id: string, prs: typeof next) => void }).setLinkedPrs?.(item.id, next)
      }
    }
    return out
  })
  ipcMain.handle(IPC_CHANNELS.thread.clearArchived, async (_event, projectId?: unknown) => {
    const filterProject = projectId === undefined || projectId === null || projectId === '' ? undefined : string(projectId)
    const service = await manager
    const targets = service.list().filter(item => item.archived === true && (!filterProject || item.projectId === filterProject))
    let deleted = 0
    for (const item of targets) {
      try {
        await service.command(item.id, '/delete confirm')
        deleted++
      } catch { /* Skip threads that cannot be deleted right now. */ }
    }
    return { deleted }
  })
  ipcMain.handle(IPC_CHANNELS.thread.steerQueued, (event, id: unknown, itemId: unknown) => manager.then(service => service.steerQueued(string(id), string(itemId))))
  ipcMain.handle(IPC_CHANNELS.thread.toolTabs, async (event, id: unknown) => {
    const threadId = string(id), service = await manager, tabs = await toolTabs(service, threadId)
    lastTabs.set(threadId, JSON.stringify(tabs))
    return tabs
  })
  ipcMain.handle(IPC_CHANNELS.thread.background, async (event, id: unknown) => {
    const threadId = string(id), service = await manager, shells = backgroundShells(source(service, threadId))
    lastShells.set(threadId, JSON.stringify(shells))
    watch(service, threadId)
    catalog?.background(event, threadId, shells)
    return shells
  })
  return {
    stop: () => {
      catalog?.stop()
      for (const stop of unsubscribe) stop()
      for (const timer of pending.values()) clearTimeout(timer)
      for (const stop of watchers.values()) stop()
      pending.clear(); watchers.clear()
    }
  }
}
