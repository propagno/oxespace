import { codexIntegrationList, codexFast, codexGoal, codexPlugins, pluginCatalog, type CodexSpeed } from './codex-service-commands'
import { randomUUID } from 'node:crypto'
import { listCodexModels, codexModelPages } from './codex-model-list'
import { OXESPACE_BRIDGE_KEY } from './read-only-mcp-tools'
import { recordRuntime } from '../runtime-diagnostics'
import { markChat, markConnection, markProvider } from './chat-timing'
import type { AgentConversationAdapter, ConversationProtocolEvidence, ThreadAgentInput, ThreadEvent, ThreadConfiguration, ThreadCommandResult, ThreadFailure, ThreadUsage, ThreadAttachment, ThreadQueuedInput, ThreadRequestResponse } from '../../../../shared/types/thread'
import { AgentRpcPeer, type AgentRpcMessage } from './rpc-peer'
import { parseThreadUsage, threadFailure, ThreadAgentError } from './thread-failure'
import { codexSupportsSideFork, sideForkApprovalOverrides, sideForkApprovalPolicy, sideForkPolicyHonoured, uncoveredMcpServers } from './codex-side-fork'
import { requestOutcome } from '../../../../shared/threadRequestOutcome'
import { THREAD_PROMPT_MAX_CHARS } from '../../../../shared/threadLimits'
import { normalizeCodexTokenUsage } from './thread-context'
import { readCodexRequestTokens, type TurnCost } from './thread-cost'
import { ReasoningStream } from './reasoning-stream'
import { fallbackModel, modelFallbackNotice, readCodexCatalog, refusedForModel, type CodexCatalogModel } from './codex-model-fallback'
import {
  CODEX_TOOL_ITEM_TYPES,
  FINAL_PHASES,
  SUPPORTED_HOST_REQUEST_METHODS,
  accumulateTurnTokens,
  activeFlagState,
  buildCodexInput,
  buildCodexRequestResponse,
  buildSandboxPolicy,
  buildTurnDiffEvent,
  buildTurnStartParams,
  codexApprovalPaths,
  codexErrorText,
  extractReasoningSummaryText,
  extractUsageSnapshots,
  formatCodexAppReadResult,
  formatCodexCommandPanel,
  formatCodexStatusReply,
  formatCodexUsagePanel,
  isEphemeralFieldUnsupportedError,
  isForkMethodUnsupportedError,
  mergeRateLimitUpdate,
  parseCodexMcpCommand,
  parseCodexModelPickerModels,
  parseCodexPlanEvent,
  parseCodexSubagentEvent,
  parseCodexToolEvent,
  record,
  text,
  toCodexThreadRequest,
  toNativeSandbox
} from './codex-conversation-helpers'

export { codexApprovalPaths }

// Codex can send a completed command or compaction item as one JSON-RPC frame.
// Long native sessions have produced frames above 10 MiB; keep a finite ceiling
// while bounding the fields retained in Thread events below.
const MAX_CODEX_PROTOCOL_FRAME_BYTES = 32 * 1024 * 1024
/** How long a send waits for a stopped turn's native end before trying anyway (OXE-520). */
export const STOP_SETTLE_MS = 10_000

export interface ConversationTransport {
  write(line: string): void
  onData(listener: (chunk: Uint8Array) => void): void
  onClose(listener: () => void): void
  close(): Promise<void>
}

/** The installed Codex cannot open a side chat: no `thread/fork`, or no ephemeral copy. */
export class CodexForkUnsupportedError extends Error {}

/** Codex stable App Server protocol. The transport owns process spawning/cleanup. */
export class CodexConversationAdapter implements AgentConversationAdapter {
  readonly capabilities = { resume: true, approvals: true, attachments: true, modelSelection: true, questions: true, permissions: true, elicitation: true, queue: true, steering: true, nativeSessions: true }
  readonly evidence: ConversationProtocolEvidence = { transport: 'codex-app-server-jsonrpc', verified: 'fixture' }
  private rpc: AgentRpcPeer | null = null
  private threadId = ''
  private turnId = ''
  private busy = false
  private disposed = false
  private model = ''
  /** The catalog check of the configured model, which the first turn waits for (OXE-519). */
  private modelCheck?: Promise<void>
  /** A final answer or Stop waits for the native outcome before releasing the queue. */
  private stopping?: { turnId: string; requested: boolean; ended: Promise<void>; end: () => void }
  private effort = ''
  private readonly speed: CodexSpeed = { tier: null }
  private rootPath = ''
  private access: ThreadConfiguration['access'] = 'read-only'
  private networkAccess = false
  private approvalPolicy: NonNullable<ThreadConfiguration['approvalPolicy']> = 'on-request'
  private get nativeSandbox(): string { return toNativeSandbox(this.access) }
  private mode: ThreadConfiguration['mode'] = 'default'
  private usage?: ThreadUsage
  private usageRequest?: Promise<ThreadUsage>
  private usageSnapshots: Record<string, Record<string, unknown>> = {}
  private turnError?: ThreadFailure
  /** Tokens of the model requests in the running turn, reported as its cost when it ends. */
  private turnTokens?: TurnCost
  private lastNativeSignalAt = 0
  private nativeSignalRevision = 0
  private terminalEvidence?: { turnId: string; state: 'completed' | 'failed'; revision: number }
  private readonly settledTurns = new Set<string>()
  private launch = 0
  private preparing = false
  private readonly reasoningSummaries = new Map<string, { text: string; emittedAt: number; truncated?: boolean }>()
  private readonly commandOutputs = new Map<string, {
    text: string
    truncated: boolean
    done: boolean
    dirty: boolean
    timer?: ReturnType<typeof setTimeout>
  }>()
  private emit: (event: ThreadEvent) => void = () => {}
  /** The reasoning summaries kept in the history; `reasoningSummaries` only drives the live phase. */
  private readonly reasoning = new ReasoningStream(event => this.emit(event))

  /** Closes any reasoning still open, so the history never shows a thought as in progress. */
  private endReasoning(): void {
    this.reasoning.completeAll()
    this.reasoningSummaries.clear()
  }
  private readonly approvals = new Map<string, { rpcId: string | number; method: string; params: Record<string, unknown> }>()
  private previewRecoveryTurn?: string
  private recoveringPreview = false
  private readonly pendingOauth = new Set<string>()
  /** Set when an ephemeral side chat fell back to a non-ephemeral `thread/start` and must call `thread/delete` on dispose. */
  private ephemeralUnconfirmed = false

  get closed(): boolean { return this.disposed }

  /** No raw RPC, approvals, turn input or subscriptions leave this adapter. */
  idleCatalog(session: string) {
    if (!this.rpc || !session || this.threadId !== session || this.disposed || this.fork ||
        this.busy || this.stopping || this.approvals.size || !this.isRuntimeCurrent()) return undefined
    return listCodexModels(this.rpc)
  }

  async canReuse(): Promise<boolean> {
    if (this.isRuntimeCurrent()) return true
    if (this.stopping) await this.waitForNativeEnd()
    return this.busy
  }

  /**
   * `fork` (side chat, B1.2 / OXE-466): start as an ephemeral copy of the session (`mode: 'fork'`) or a fresh
   * ephemeral read-only session (`mode: 'ephemeral'`, for cross-provider / terminal side chats). `lookups` are the
   * OXESpace read-only tools that may run there without asking; every other MCP tool asks (see codex-side-fork.ts).
   * `platform` decides the approval policy of the copy (every shell command asks on Windows); it defaults to this one.
   */
  constructor(private readonly transport: ConversationTransport, private readonly fork?: { ephemeral: true; mode?: 'fork' | 'ephemeral'; lookups?: readonly string[]; platform?: NodeJS.Platform }, private readonly isRuntimeCurrent: () => boolean = () => true) {}

  async start(context: { rootPath: string; nativeSessionId: string | null } & ThreadConfiguration, emit: (event: ThreadEvent) => void): Promise<void> {
    if (this.rpc || this.disposed) throw new Error('Conversation adapter cannot be started twice')
    this.emit = emit
    this.rootPath = context.rootPath
    this.access = context.access ?? 'read-only'
    this.networkAccess = context.networkAccess ?? false
    this.approvalPolicy = context.approvalPolicy ?? 'on-request'
    this.mode = context.mode ?? 'default'
    const rpc = this.rpc = new AgentRpcPeer(
      line => this.transport.write(line),
      message => this.notification(message),
      message => this.hostRequest(message),
      30_000,
      MAX_CODEX_PROTOCOL_FRAME_BYTES
    )
    this.transport.onData(chunk => {
      try { rpc.push(chunk) } catch {
        this.fail('Invalid agent protocol stream')
        void this.dispose()
      }
    })
    this.transport.onClose(() => {
      rpc.close()
      if (!this.disposed && this.busy) this.fail('Agent connection closed during the turn')
      // An exited app-server cannot serve another turn even if it was idle.
      // Mark the adapter closed so ThreadManager starts a fresh connection.
      void this.dispose()
    })
    try {
      markChat('initializing')
      const handshake = record(await rpc.request('initialize', { clientInfo: { name: 'oxespace', title: 'OXESpace', version: '0.13.0' }, capabilities: { experimentalApi: true } }))
      markChat('initialized')
      const serverInfo = record(handshake.serverInfo)
      const providerVersion = text(serverInfo.version) || text(handshake.version) || text(handshake.userAgent)
      const protocolVersion = text(handshake.protocolVersion)
      if (providerVersion) this.evidence.providerVersion = providerVersion.slice(0, 120)
      if (protocolVersion) this.evidence.protocolVersion = protocolVersion.slice(0, 80)
      this.evidence.verified = 'native'
      rpc.notify('initialized')
      if (this.fork) {
        if (this.fork.mode === 'ephemeral') await this.startEphemeral(rpc, context, emit, handshake)
        else await this.startFork(rpc, context, emit, handshake)
        return
      }
      markConnection('sessionRequest')
      const opening = rpc.request(context.nativeSessionId ? 'thread/resume' : 'thread/start', {
        ...(context.nativeSessionId ? { threadId: context.nativeSessionId } : {}),
        // Thread renders its bounded local history separately. Hydrating all
        // native turns here can produce a huge resume response for long sessions.
        ...(context.nativeSessionId ? { excludeTurns: true } : {}),
        cwd: context.rootPath,
        modelProvider: 'openai',
        approvalPolicy: this.approvalPolicy,
        sandbox: this.nativeSandbox,
        ...(context.model ? { model: context.model } : {}), ...(context.reasoningEffort ? { effort: context.reasoningEffort } : {})
      })
      // This read is account-scoped on the already verified adapter. A configured
      // model needs it regardless of the session reply. Only apply it after the
      // session is valid. Never probe a default that the server hasn't named yet.
      const catalogForTurn = () => {
        markConnection('catalogRequest')
        return readCodexCatalog(rpc).finally(() => markConnection('catalogReply'))
      }
      const pendingCatalog = context.model ? catalogForTurn() : undefined
      const response = record(await opening)
      this.threadId = text(record(response.thread).id)
      markChat('session')
      this.speed.tier = text(response.serviceTier) || null
      this.model = context.model || text(response.model)
      this.effort = context.reasoningEffort || text(response.reasoningEffort)
      if (!this.threadId) throw new Error('Agent did not return a conversation identifier')
      // OXE-519: a model the account's catalog does not list is replaced before the first turn; the start does not wait.
      if (this.model) this.modelCheck = (pendingCatalog ?? catalogForTurn()).then(catalog => {
        const fallback = fallbackModel(this.model, catalog)
        if (!fallback || this.disposed) return
        this.useModel(fallback)
        this.emit({ type: 'configuration', model: this.model, reasoningEffort: this.effort || undefined })
      })
      if (this.access === 'workspace-write' && this.networkAccess) await rpc.request('thread/settings/update', { threadId: this.threadId, sandboxPolicy: buildSandboxPolicy(this.access, this.rootPath, true) })
      emit({ type: 'session', nativeSessionId: this.threadId })
      emit({ type: 'configuration', model: this.model || undefined, reasoningEffort: this.effort || undefined, access: this.access, networkAccess: this.networkAccess, approvalPolicy: this.approvalPolicy, confirmed: true })
    } catch (error) {
      await this.dispose()
      throw error
    }
  }

  /**
   * A side chat: `thread/fork` with `ephemeral`, so nothing reaches disk. Support is read from the answer, never assumed:
   * a server without the method, or one that returns a copy it would keep, is reported as unsupported. Every MCP tool,
   * the person's own servers included, must ask for approval in the copy (see codex-side-fork.ts), or it does not open.
   */
  private async startFork(rpc: AgentRpcPeer, context: { rootPath: string; nativeSessionId: string | null } & ThreadConfiguration, emit: (event: ThreadEvent) => void, handshake: unknown): Promise<void> {
    if (!context.nativeSessionId) throw new CodexForkUnsupportedError('There is no session to copy')
    if (!codexSupportsSideFork(handshake)) throw new CodexForkUnsupportedError('This Codex version is older than the one verified for side chats')
    const approvals = sideForkApprovalOverrides(await rpc.request('config/read', { cwd: context.rootPath, includeLayers: false }).catch(() => null), this.fork?.lookups, this.fork?.platform ?? process.platform)
    if (!approvals) throw new CodexForkUnsupportedError('An MCP server could not be set to ask before every tool call')
    if (approvals.approvalPolicy) this.approvalPolicy = approvals.approvalPolicy
    let response: Record<string, unknown>
    try {
      response = record(await rpc.request('thread/fork', { threadId: context.nativeSessionId, ephemeral: true, excludeTurns: true, cwd: context.rootPath,
        approvalPolicy: this.approvalPolicy, sandbox: this.nativeSandbox, config: approvals.config, ...(context.model ? { model: context.model } : {}) }))
    } catch (error) {
      // The provider's own words travel in the failure detail; the message is OXESpace's summary.
      if (isForkMethodUnsupportedError(error)) throw new CodexForkUnsupportedError(codexErrorText(error))
      throw error
    }
    const thread = record(response.thread)
    this.threadId = text(thread.id)
    if (!this.threadId || this.threadId === context.nativeSessionId) throw new CodexForkUnsupportedError('The app-server did not return a copy')
    if (thread.ephemeral !== true) {
      // A copy this version would keep is removed again by its own id; the original is never named.
      await rpc.request('thread/delete', { threadId: this.threadId }).catch(() => {})
      throw new CodexForkUnsupportedError('This Codex version cannot keep a copy off disk')
    }
    // On Windows the copy must confirm it asks before every shell command; a version that ignores the policy is refused.
    if (!sideForkPolicyHonoured(response, approvals.approvalPolicy)) throw new CodexForkUnsupportedError('The app-server did not apply the approval policy the copy needs on this platform')
    // The servers the copy really has: one the override did not reach (a plugin's, an app connector) refuses it.
    const statuses: unknown[] = []
    for (let cursor: string | null = null, page = 0; page < 20; page++) {
      const result = record(await rpc.request('mcpServerStatus/list', { threadId: this.threadId, limit: 100, ...(cursor ? { cursor } : {}) }).catch(() => null))
      if (!Array.isArray(result.data)) throw new CodexForkUnsupportedError('The MCP servers of the copy could not be listed')
      statuses.push(...result.data)
      cursor = typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : null
      if (!cursor) break
    }
    if (uncoveredMcpServers(statuses, approvals.servers).length) throw new CodexForkUnsupportedError('An MCP server of the copy would run tools without asking')
    this.speed.tier = text(response.serviceTier) || null
    this.model = context.model || text(response.model)
    emit({ type: 'session', nativeSessionId: this.threadId })
    emit({ type: 'configuration', model: this.model || undefined, access: this.access, networkAccess: false, approvalPolicy: this.approvalPolicy, confirmed: true })
  }

  /**
   * Fresh read-only ephemeral Codex side chat (OXE-466) for cross-provider or OxeCode terminal questions without a
   * native Codex session to fork. Applies the same MCP prompt overrides and Windows `untrusted` policy as `startFork`.
   */
  private async startEphemeral(rpc: AgentRpcPeer, context: { rootPath: string; nativeSessionId: string | null } & ThreadConfiguration, emit: (event: ThreadEvent) => void, handshake: unknown): Promise<void> {
    const platform = this.fork?.platform ?? process.platform
    const requiredPolicy = sideForkApprovalPolicy(platform)
    const configRead = await rpc.request('config/read', { cwd: context.rootPath, includeLayers: false }).catch(() => null)
    const approvals = sideForkApprovalOverrides(configRead, this.fork?.lookups, platform)
    if (codexSupportsSideFork(handshake) && !approvals) throw new CodexForkUnsupportedError('An MCP server could not be set to ask before every tool call')
    if (approvals?.approvalPolicy) this.approvalPolicy = approvals.approvalPolicy
    else if (requiredPolicy) this.approvalPolicy = requiredPolicy
    const baseParams = {
      cwd: context.rootPath, modelProvider: 'openai', approvalPolicy: this.approvalPolicy, sandbox: this.nativeSandbox,
      ...(approvals ? { config: approvals.config } : {}), ...(context.model ? { model: context.model } : {}),
      ...(context.reasoningEffort ? { effort: context.reasoningEffort } : {})
    }
    let response: Record<string, unknown>
    try {
      response = record(await rpc.request('thread/start', { ...baseParams, ephemeral: true }))
    } catch (error) {
      if (!isEphemeralFieldUnsupportedError(error)) throw error
      this.ephemeralUnconfirmed = true
      response = record(await rpc.request('thread/start', baseParams))
    }
    const thread = record(response.thread)
    this.threadId = text(thread.id)
    if (!this.threadId) throw new Error('Agent did not return a conversation identifier')
    if (thread.ephemeral !== true) this.ephemeralUnconfirmed = true
    if (!sideForkPolicyHonoured(response, requiredPolicy)) {
      if (this.ephemeralUnconfirmed) await rpc.request('thread/delete', { threadId: this.threadId }).catch(() => {})
      throw new CodexForkUnsupportedError('The app-server did not apply the approval policy the copy needs on this platform')
    }
    if (approvals && codexSupportsSideFork(handshake)) {
      const statuses: unknown[] = []
      for (let cursor: string | null = null, page = 0; page < 20; page++) {
        const result = record(await rpc.request('mcpServerStatus/list', { threadId: this.threadId, limit: 100, ...(cursor ? { cursor } : {}) }).catch(() => null))
        if (!Array.isArray(result.data)) throw new CodexForkUnsupportedError('The MCP servers of the copy could not be listed')
        statuses.push(...result.data)
        cursor = typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : null
        if (!cursor) break
      }
      if (uncoveredMcpServers(statuses, approvals.servers).length) {
        if (this.ephemeralUnconfirmed) await rpc.request('thread/delete', { threadId: this.threadId }).catch(() => {})
        throw new CodexForkUnsupportedError('An MCP server of the copy would run tools without asking')
      }
    }
    this.speed.tier = text(response.serviceTier) || null
    this.model = context.model || text(response.model)
    this.effort = context.reasoningEffort || text(response.reasoningEffort)
    emit({ type: 'session', nativeSessionId: this.threadId })
    emit({ type: 'configuration', model: this.model || undefined, reasoningEffort: this.effort || undefined, access: this.access, networkAccess: false, approvalPolicy: this.approvalPolicy, confirmed: true })
  }

  async send(input: string, skill?: ThreadAgentInput['skill'], attachments: ThreadAttachment[] = []): Promise<void> {
    if (this.stopping) await this.waitForNativeEnd()
    if (!this.rpc || !this.threadId || this.disposed) throw new Error('Conversation is not connected')
    if (this.busy) throw new Error('A conversation turn is already running')
    if (!input.trim() || input.length > THREAD_PROMPT_MAX_CHARS) throw new Error('Invalid conversation input')
    const launch = ++this.launch
    this.preparing = true
    this.busy = true
    this.turnTokens = undefined
    this.turnError = undefined
    this.endReasoning()
    this.clearCommandOutputs()
    try {
      if (!skill && await this.slashCommand(input)) return
      if (this.disposed || launch !== this.launch || !this.busy) return
      if (input.trim() === '/compact' && !skill) {
        this.preparing = false
        await this.rpc.request('thread/compact/start', { threadId: this.threadId })
        return
      }
      const rpc = this.rpc
      const check = this.modelCheck
      this.modelCheck = undefined
      if (check) await check
      if (this.disposed || launch !== this.launch || !this.busy) return
      this.preparing = false
      const turnStart = (): Promise<unknown> => {
        markProvider(this, 'turnRequest')
        return rpc.request('turn/start', buildTurnStartParams(
          this.threadId,
          buildCodexInput(input, skill, attachments),
          this.model,
          this.effort,
          this.mode
        ))
      }
      // OXE-519: a turn refused for its model was not accepted, so it is sent once more on a model the account lists.
      const result = record(await turnStart().catch(async error => {
        if (launch !== this.launch || !this.busy || this.disposed) throw error
        this.preparing = true
        const fallback = refusedForModel(error) ? fallbackModel(this.model, await readCodexCatalog(rpc), true) : null
        if (!fallback || this.disposed || !this.busy || launch !== this.launch) throw error
        this.preparing = false
        this.useModel(fallback)
        this.emit({ type: 'configuration', model: this.model, reasoningEffort: this.effort || undefined })
        return turnStart()
      }))
      this.acceptStart(result, launch)
    } catch (error) {
      if (launch !== this.launch || !this.busy) return
      const failure = error instanceof ThreadAgentError ? error.failure : threadFailure({ message: error instanceof Error ? error.message : '' })
      this.fail(failure)
      throw new ThreadAgentError(failure)
    }
  }

  private async waitForNativeEnd(): Promise<void> {
    if (!this.stopping) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([this.stopping.ended, new Promise(resolve => { timer = setTimeout(resolve, STOP_SETTLE_MS) })])
    clearTimeout(timer)
  }

  private acceptStart(result: Record<string, unknown>, launch: number): void {
    if (!this.busy || launch !== this.launch || this.turnId) return
    this.turnId = text(record(result.turn).id)
    if (!this.turnId) return
    this.settledTurns.delete(this.turnId)
    this.emit({ type: 'turn-accepted', nativeTurnId: this.turnId, at: Date.now() })
  }

  private awaitTerminal(turnId: string, requested = false): void {
    if (this.disposed) return
    if (this.stopping) {
      if (requested) this.stopping.requested = true
      return
    }
    let end = (): void => {}
    this.stopping = { turnId, requested, ended: new Promise<void>(resolve => { end = resolve }), end: () => end() }
  }
  private endStop(): void { this.stopping?.end(); this.stopping = undefined }

  /** Codex owns stdio. Reload only a dedicated bridge, once per active turn, never replay a tool. */
  private async recoverPreview(item: Record<string, unknown>, turn: string): Promise<void> {
    const rpc = this.rpc
    if (!rpc || this.fork || !turn || this.previewRecoveryTurn === turn || this.recoveringPreview ||
        item.server !== OXESPACE_BRIDGE_KEY || item.status !== 'failed' ||
        !['oxespace_preview_interact', 'oxespace_open_web_preview', 'oxespace_capture_web_preview'].includes(text(item.tool))) return
    const message = text(record(item.error).message).trim()
    // Only the native transport error counts. Tool content and page text are untrusted.
    if (message !== 'Transport closed' && message !== 'tool call failed for `' + OXESPACE_BRIDGE_KEY + '/' + item.tool + '`: Transport closed') return
    const active = () => this.busy && this.turnId === turn && this.rpc === rpc && !this.stopping &&
      !this.disposed && !this.approvals.size && !this.pendingOauth.size && this.isRuntimeCurrent()
    if (!active()) return
    this.previewRecoveryTurn = turn
    this.recoveringPreview = true
    const thread = this.threadId
    const report = (state: string) => recordRuntime('browser-mcp-reload', { thread, turn, state })
    try {
      report('started')
      // config/mcpServer/reload affects all servers in this app-server. Fail closed on partial discovery.
      const list = record(await rpc.request('mcpServerStatus/list', { threadId: thread, limit: 2, detail: 'toolsAndAuthOnly' }, 2500))
      if (!active() || list.nextCursor || !Array.isArray(list.data) || list.data.length !== 1 ||
          record(list.data[0]).name !== OXESPACE_BRIDGE_KEY) return report('cancelled')
      await rpc.request('config/mcpServer/reload', {}, 5000)
      report('completed')
    } catch { report('failed') }
    finally { this.recoveringPreview = false }
  }

  private settleTurn(status: 'completed' | 'failed' | 'interrupted'): void {
    if (this.stopping?.requested && status !== 'interrupted') {
      recordRuntime('turn-interrupt', { thread: this.threadId, turn: this.turnId, state: status })
    }
    this.endStop()
    if (this.turnId) this.settledTurns.add(this.turnId)
    if (this.settledTurns.size > 32) this.settledTurns.delete(this.settledTurns.values().next().value!)
    this.turnId = ''
    this.busy = false
  }

  private useModel(model: CodexCatalogModel): void {
    const from = this.model
    this.model = model.id
    if (this.effort && model.efforts.length && !model.efforts.includes(this.effort)) this.effort = model.defaultEffort ?? ''
    this.emit(modelFallbackNotice(from, model.id))
  }

  /** Read-only observation. Never starts/resumes a session or retries an input. */
  async observe(nativeTurnId?: string): Promise<import('../../../../shared/types/thread').ThreadProviderObservation> {
    const unknown = (detail: string): import('../../../../shared/types/thread').ThreadProviderObservation => ({ state: 'unknown', source: 'codex-app-server', observedAt: Date.now(), detail, ...(nativeTurnId ? { nativeTurnId } : {}) })
    if (!this.rpc || !this.threadId || this.disposed) return unknown('Provider connection is closed. Execution outcome has not been confirmed.')
    const revision = this.nativeSignalRevision
    this.terminalEvidence = undefined
    try {
      const response = record(await this.rpc.request('thread/read', { threadId: this.threadId, includeTurns: false }))
      const thread = record(response.thread)
      if (thread.id !== this.threadId) return unknown('The provider did not return the expected session.')
      const expected = nativeTurnId || this.turnId
      if (expected) {
        const liveStatus = record(thread.status)
        // Persisted turns may remain interrupted/not yet materialized during a
        // newly acknowledged execution. The active owned runtime is stronger
        // evidence than that journal projection.
        if (this.busy && expected === this.turnId && liveStatus.type === 'active') {
          return { state: activeFlagState(liveStatus.activeFlags), source: 'codex-app-server', observedAt: Date.now(), nativeTurnId: expected, detail: 'The connected provider confirms that the acknowledged turn is active.' }
        }
        const result = record(await this.rpc.request('thread/turns/list', { threadId: this.threadId, limit: 20, sortDirection: 'desc', itemsView: 'notLoaded' }))
        const turn = (Array.isArray(result.data) ? result.data.map(record) : []).find(value => value.id === expected)
        if (!turn) return unknown('The expected turn was not found in the recent provider journal. No input was resent.')
        const status = turn.status
        if (this.busy && expected === this.turnId && (status === 'completed' || status === 'interrupted' || status === 'failed')) {
          if (status === 'interrupted' || liveStatus.type !== 'idle' || this.approvals.size) return unknown('Live execution and persisted history have not converged. The outcome is not confirmed; no input was resent.')
          // Confirm idle again after reading the exact terminal turn. A signal
          // arriving anywhere in this query invalidates the journal evidence.
          const confirmed = record(record(await this.rpc.request('thread/read', { threadId: this.threadId, includeTurns: false })).thread)
          if (this.disposed || revision !== this.nativeSignalRevision || expected !== this.turnId || this.approvals.size || confirmed.id !== this.threadId || record(confirmed.status).type !== 'idle') return unknown('The provider changed during confirmation. No local execution state was changed.')
          this.terminalEvidence = { turnId: expected, state: status, revision }
          return { state: status, source: 'codex-app-server', observedAt: Date.now(), nativeTurnId: expected, detail: 'The connected provider confirms an idle session and this exact terminal turn. Missing output still requires reconciliation; no input was resent.' }
        }
        if (status === 'completed' || status === 'interrupted' || status === 'failed') return { state: status, source: 'codex-app-server', observedAt: Date.now(), nativeTurnId: expected, detail: 'Turn outcome confirmed by the provider. This check does not import missing output.' }
        if (status !== 'inProgress') return unknown('The provider returned an unrecognized turn state.')
        return { state: activeFlagState(record(thread.status).activeFlags), source: 'codex-app-server', observedAt: Date.now(), nativeTurnId: expected, detail: 'The provider confirms that this turn is still active.' }
      }
      if (record(thread.status).type === 'idle') return { state: 'idle', source: 'codex-app-server', observedAt: Date.now(), detail: 'The provider reports an idle session. No pending input was resent.' }
      return unknown('There is no acknowledged turn ID to reconcile with this session.')
    } catch {
      return unknown('The provider state could not be queried. The runtime may not support this operation or the connection may be unavailable. No input was resent.')
    }
  }

  commitRecoveredTurn(nativeTurnId: string, state: 'completed' | 'failed', commit: () => void): boolean {
    const evidence = this.terminalEvidence
    if (this.disposed || !this.busy || this.turnId !== nativeTurnId || this.approvals.size || evidence?.turnId !== nativeTurnId || evidence.state !== state || evidence.revision !== this.nativeSignalRevision) return false
    // No awaits: persistence failure leaves the adapter busy and retryable.
    commit()
    this.settleTurn(state)
    this.turnError = undefined
    this.terminalEvidence = undefined
    this.endReasoning()
    this.clearCommandOutputs()
    return true
  }

  async steer(input: string, attachments: ThreadAttachment[] = []): Promise<void> {
    if (!this.rpc || !this.threadId || !this.turnId || !this.busy) throw Error('There is no active turn to steer')
    await this.rpc.request('turn/steer', { threadId: this.threadId, expectedTurnId: this.turnId, input: buildCodexInput(input, undefined, attachments), clientUserMessageId: randomUUID() })
  }

  async enqueue(item: ThreadQueuedInput, attachments: ThreadAttachment[] = []): Promise<string | undefined> {
    if (!this.rpc || !this.threadId) throw Error('Conversation is not connected')
    const result = record(await this.rpc.request('thread/queue/add', { threadId: this.threadId, clientUserMessageId: item.id, input: buildCodexInput(item.text, undefined, attachments) }))
    return text(result.queuedSubmissionId) || text(record(result.queuedSubmission).id) || undefined
  }

  async startQueued(nativeId?: string): Promise<void> {
    if (this.stopping) await this.waitForNativeEnd()
    if (!this.rpc || this.busy) throw Error('Conversation is not ready to start queued input')
    this.preparing = false
    const launch = ++this.launch
    this.busy = true
    this.turnTokens = undefined
    this.endReasoning()
    this.clearCommandOutputs()
    try {
      const result = record(await this.rpc.request('thread/queue/start', { threadId: this.threadId, queuedSubmissionId: nativeId ?? null }))
      this.acceptStart(result, launch)
    } catch (error) {
      if (launch !== this.launch || !this.busy) return
      this.busy = false
      throw error
    }
  }

  async updateQueued(nativeId: string, item: ThreadQueuedInput, attachments: ThreadAttachment[] = []): Promise<void> {
    if (!this.rpc) throw Error('Conversation is not connected')
    await this.rpc.request('thread/queue/update', { threadId: this.threadId, queuedSubmissionId: nativeId, input: buildCodexInput(item.text, undefined, attachments) })
  }

  async deleteQueued(nativeId: string): Promise<void> {
    if (!this.rpc) throw Error('Conversation is not connected')
    await this.rpc.request('thread/queue/delete', { threadId: this.threadId, queuedSubmissionId: nativeId })
  }

  async reorderQueued(nativeIds: string[]): Promise<void> {
    if (!this.rpc) throw Error('Conversation is not connected')
    await this.rpc.request('thread/queue/reorder', { threadId: this.threadId, queuedSubmissionIds: nativeIds })
  }

  private reply(text: string): void {
    this.busy = false
    this.emit({ type: 'message', id: randomUUID(), role: 'assistant', text })
    this.emit({ type: 'completed', status: 'completed' })
  }

  private async slashCommand(input: string): Promise<boolean> {
    const match = input.trim().match(/^\/(model|status|review)(?:\s+([\s\S]*))?$/)
    if (!match || !this.rpc) return false
    if (match[1] === 'status') {
      this.reply(formatCodexStatusReply({
        model: this.model, effort: this.effort, rootPath: this.rootPath,
        access: this.access, networkAccess: this.networkAccess, approvalPolicy: this.approvalPolicy, threadId: this.threadId
      }))
      return true
    }
    if (match[1] === 'review') {
      const launch = this.launch
      this.preparing = false
      const result = record(await this.rpc.request('review/start', {
        threadId: this.threadId, delivery: 'inline', target: match[2]?.trim() ? { type: 'custom', instructions: match[2].trim() } : { type: 'uncommittedChanges' }
      }))
      this.acceptStart(result, launch)
      return true
    }
    const launch = this.launch
    const models = await codexModelPages(this.rpc, 8000, () => launch === this.launch && this.busy && !this.disposed)
    if (launch !== this.launch || !this.busy || this.disposed) return true
    if (!match[2]?.trim()) {
      this.busy = false
      this.emit({ type: 'model-picker', id: randomUUID(), selectedModel: this.model, selectedEffort: this.effort, models: parseCodexModelPickerModels(models) })
      this.emit({ type: 'completed', status: 'completed' })
      return true
    }
    const [name, effort, extra] = match[2].trim().split(/\s+/)
    const model = models.find(model => model.model === name || model.id === name)
    if (!model || extra) { this.reply('Model unavailable. Use `/model` to see the native model catalog.'); return true }
    const efforts = Array.isArray(model.supportedReasoningEfforts) ? model.supportedReasoningEfforts.map(value => text(record(value).reasoningEffort)) : []
    if (effort && !efforts.includes(effort)) { this.reply(`Unsupported reasoning effort. Available: ${efforts.join(', ') || 'native default'}.`); return true }
    this.model = text(model.model) || text(model.id)
    this.effort = effort || text(model.defaultReasoningEffort)
    this.emit({ type: 'configuration', model: this.model, reasoningEffort: this.effort })
    this.reply(`Model set to **${this.model}**${this.effort ? ` with **${this.effort}** reasoning effort` : ''}.`)
    return true
  }

  async interrupt(): Promise<void> {
    if (!this.busy) return
    if (!this.turnId && this.preparing) {
      this.preparing = false
      this.launch++
      this.settleTurn('interrupted')
      this.emit({ type: 'completed', status: 'interrupted' })
      return
    }
    if (!this.turnId || !this.rpc) throw new Error('Turn has not been acknowledged yet; retry cancellation shortly')
    const turnId = this.turnId
    this.awaitTerminal(turnId, true)
    // app-server may acknowledge turn/start before its execution becomes
    // interruptible. Retry only that explicit race and never follow a new turn.
    for (let attempt = 0; attempt < 5; attempt++) {
      if (this.disposed || !this.busy || this.turnId !== turnId) return
      try {
        await this.rpc.request('turn/interrupt', { threadId: this.threadId, turnId })
        return
      } catch (error) {
        if (!(error instanceof ThreadAgentError) || error.failure.detail !== 'no active turn to interrupt' || attempt === 4) {
          if (this.stopping?.turnId === turnId) this.endStop()
          throw error
        }
        await new Promise(resolve => setTimeout(resolve, 100 * 2 ** attempt))
      }
    }
  }

  async configure(configuration: ThreadConfiguration): Promise<void> {
    if (!this.rpc || this.busy || this.disposed) throw Error('Finish the active turn before applying configuration')
    const access = configuration.access ?? this.access
    const networkAccess = configuration.networkAccess ?? this.networkAccess
    const approvalPolicy = configuration.approvalPolicy ?? this.approvalPolicy
    await this.rpc.request('thread/settings/update', { threadId: this.threadId,
      ...(configuration.model ? { model: configuration.model } : {}),
      effort: configuration.reasoningEffort ?? null,
      ...((configuration.access || configuration.networkAccess !== undefined) ? { sandboxPolicy: buildSandboxPolicy(access, this.rootPath, networkAccess) } : {}),
      ...(configuration.approvalPolicy ? { approvalPolicy } : {}) })
    if (configuration.model) this.model = configuration.model
    this.effort = configuration.reasoningEffort ?? ''
    this.access = configuration.access ?? this.access
    this.networkAccess = networkAccess
    this.approvalPolicy = approvalPolicy
    this.mode = configuration.mode ?? this.mode
    this.emit({ type: 'configuration', model: this.model || undefined, reasoningEffort: this.effort || undefined, access: this.access, networkAccess: this.networkAccess, approvalPolicy: this.approvalPolicy, confirmed: true })
  }

  async command(name: string, argument: string): Promise<ThreadCommandResult> {
    if (!this.rpc || this.disposed) throw Error('Conversation is not connected')
    if (name === 'goal') return codexGoal(this.rpc, this.threadId, argument)
    if (name === 'fast') {
      this.speed.effort = this.effort
      return codexFast(this.rpc, this.threadId, this.model, argument, this.speed)
    }
    if (name === 'rename') { await this.rpc.request('thread/name/set', { threadId: this.threadId, name: argument }); return { kind: 'applied', title: 'Conversation renamed' } }
    if (name === 'archive') { await this.rpc.request('thread/archive', { threadId: this.threadId }); return { kind: 'applied', title: 'Conversation archived' } }
    if (name === 'delete') { await this.rpc.request('thread/delete', { threadId: this.threadId }); return { kind: 'applied', title: 'Conversation deleted' } }
    if (name === 'mcp' && argument) {
      const parsed = parseCodexMcpCommand(argument)
      if (parsed.action === 'reload') {
        await this.rpc.request('config/mcpServer/reload', {})
        return { kind: 'applied', title: 'MCP configuration reloaded' }
      }
      const result = record(await this.rpc.request('mcpServer/oauth/login', { name: parsed.server, threadId: this.threadId }, 60_000))
      const authorizationUrl = text(result.authorizationUrl)
      if (!/^https?:\/\//i.test(authorizationUrl)) throw Error('The MCP server did not return an authorization URL')
      this.pendingOauth.add(parsed.server)
      return { kind: 'panel', title: `Connect ${parsed.server}`, text: 'Continue authorization in your browser. This conversation will receive the provider completion event.', externalUrl: authorizationUrl }
    }
    if (name === 'plugins' && argument) return codexPlugins(this.rpc, argument, this.rootPath)
    if (name === 'apps' && argument) {
      const appId = argument.trim()
      if (!/^[a-z0-9][a-z0-9._:/-]{0,199}$/i.test(appId)) throw Error('Invalid app identifier')
      const result = record(await this.rpc.request('app/read', { appIds: [appId], includeTools: true, threadId: this.threadId }))
      return formatCodexAppReadResult(result, appId)
    }
    if (name === 'apps' || name === 'experimental' || name === 'mcp') {
      const rpc = this.rpc
      return codexIntegrationList(rpc, name, this.threadId, () => this.rpc === rpc && !this.disposed)
    }
    const methods: Record<string, [string, unknown]> = {
      usage: ['account/rateLimits/read', {}],
      plugins: ['plugin/list', { cwds: [this.rootPath] }],
      hooks: ['hooks/list', { cwd: this.rootPath }],
      'debug-config': ['config/read', { cwd: this.rootPath, includeLayers: true }],
      ps: ['thread/backgroundTerminals/list', { threadId: this.threadId }], memories: ['config/read', { cwd: this.rootPath, includeLayers: false }],
      fork: ['thread/fork', { threadId: this.threadId, excludeTurns: true, cwd: this.rootPath, sandbox: this.nativeSandbox, approvalPolicy: this.approvalPolicy }]
    }
    const operation = methods[name]
    if (!operation) throw Error(`/${name} is not supported by this adapter`)
    if (name === 'fork' && this.busy) throw Error('Finish the active turn first')
    if (name === 'usage') return formatCodexUsagePanel(await this.readUsage())
    const result = record(await this.rpc.request(operation[0], operation[1], name === 'plugins' ? 60_000 : undefined))
    if (name === 'fork') return { kind: 'navigate', threadId: text(record(result.thread).id) }
    const panel = formatCodexCommandPanel(name, result)
    if (name === 'plugins') panel.codexPlugins = pluginCatalog(result)
    return panel
  }

  async approve(requestId: string, decision: 'accept' | 'decline'): Promise<void> {
    await this.respondRequest(requestId, { decision })
  }

  async respondRequest(requestId: string, response: ThreadRequestResponse): Promise<void> {
    const pending = this.approvals.get(requestId)
    if (!pending || !this.rpc || this.disposed) throw new Error('Request is no longer pending')
    const { result, kind } = buildCodexRequestResponse(pending.method, response)
    this.rpc.respond(pending.rpcId, result)
    this.approvals.delete(requestId)
    this.emit({ type: 'request-resolved', id: requestId, ...requestOutcome(kind, response), resolvedAt: Date.now() })
    this.emit({ type: 'approval-resolved', id: requestId })
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.endStop()
    if (this.ephemeralUnconfirmed && this.threadId && this.rpc) {
      await this.rpc.request('thread/delete', { threadId: this.threadId }, 2_000).catch(() => {})
    }
    this.emit({ type: 'connection-closed', at: Date.now() })
    this.approvals.clear()
    this.pendingOauth.clear()
    this.endReasoning()
    this.clearCommandOutputs()
    this.rpc?.close()
    await this.transport.close()
  }

  private readUsage(): Promise<ThreadUsage> {
    if (!this.rpc || this.disposed) return Promise.reject(Error('Conversation is not connected'))
    if (this.usageRequest) return this.usageRequest
    const request = this.rpc.request('account/rateLimits/read', {}, 8000).then(result => {
      const usage = parseThreadUsage(result)
      if (!this.disposed) {
        this.usageSnapshots = extractUsageSnapshots(result)
        this.usage = usage
      }
      return usage
    })
    this.usageRequest = request
    void request.finally(() => { if (this.usageRequest === request) this.usageRequest = undefined }).catch(() => {})
    return request
  }

  private fail(error: string | ThreadFailure): void {
    if (!this.busy || this.disposed) return
    const failure = typeof error === 'string' ? threadFailure({ message: error }) : error
    if (typeof error === 'string') failure.usageUnavailable = true
    if (this.usage) failure.usage = this.usage
    this.settleTurn('failed')
    this.endReasoning()
    this.clearCommandOutputs()
    this.approvals.clear()
    this.emitTurnTokens()
    this.emit({ type: 'completed', status: 'failed', error: failure.message, errorCode: failure.code, failure })
    if (failure.code === 'authentication' || failure.code === 'session-busy' || typeof error === 'string') return
    void this.readUsage().then(usage => {
      if (!this.disposed) this.emit({ type: 'failure-details', id: failure.id, usage, usageUnavailable: usage.windows.length === 0 })
    }, () => {
      if (!this.disposed) this.emit({ type: 'failure-details', id: failure.id, usageUnavailable: true })
    })
  }

  private clearCommandOutputs(): void {
    for (const output of this.commandOutputs.values()) clearTimeout(output.timer)
    this.commandOutputs.clear()
  }

  private appendCommandOutput(id: string, turnId: string, delta: string): void {
    const output = this.commandOutputs.get(id) ?? { text: '', truncated: false, done: false, dirty: false, timer: undefined }
    if (output.done) return
    output.truncated ||= output.text.length + delta.length > 65_536
    output.text = (output.text + delta).slice(-65_536)
    output.dirty = true
    this.commandOutputs.set(id, output)
    if (output.timer !== undefined) return

    // RPC frames are decoded synchronously. A slow history write can itself take
    // longer than 750 ms. Only let the event loop reopen the preview gate.
    const publish = () => {
      output.timer = undefined
      if (this.disposed || !this.busy || !output.dirty || output.done || this.commandOutputs.get(id) !== output) return
      output.dirty = false
      this.emit({ type: 'tool', id, name: 'commandExecution', state: 'running', detail: '', output: output.text,
        ...(output.truncated ? { outputTruncated: true } : {}), turnId })
      output.timer = setTimeout(() => {
        try { publish() } catch { this.fail('Could not update command output') }
      }, 750)
      output.timer.unref?.()
    }
    publish()
  }

  private notification(message: AgentRpcMessage): void {
    const params = record(message.params)
    if (this.disposed) return
    if (message.method === 'thread/settings/updated' && params.threadId === this.threadId) {
      const settings = record(params.threadSettings)
      if ('serviceTier' in settings) this.speed.tier = text(settings.serviceTier) || null
      return
    }
    if (message.method === 'account/rateLimits/updated') {
      if (mergeRateLimitUpdate(this.usageSnapshots, record(params.rateLimits))) {
        this.usage = parseThreadUsage({ rateLimitsByLimitId: this.usageSnapshots })
      }
      return
    }
    if (message.method === 'mcpServer/oauthLogin/completed') {
      const name = text(params.name)
      if (!name || !this.pendingOauth.has(name) || params.threadId && params.threadId !== this.threadId) return
      this.pendingOauth.delete(name)
      const success = params.success === true
      this.emit({ type: 'tool', id: `mcp-oauth:${name}:${Date.now()}`, name: 'mcpOAuth', state: success ? 'completed' : 'failed', detail: `${name} authorization`, output: success ? 'Connected' : text(params.error).slice(0, 2000) || 'Authorization failed', completedAt: Date.now() })
      return
    }
    if (params.threadId !== this.threadId) return
    if (this.settledTurns.has(text(params.turnId)) || this.settledTurns.has(text(record(params.turn).id))) {
      // A late item may settle an existing unknown result. Never let it reach
      // live buffers, native activity signals or the current turn's reducer.
      const item = record(params.item)
      if (message.method === 'item/completed' && this.settledTurns.has(text(params.turnId))
        && text(item.id) && CODEX_TOOL_ITEM_TYPES.has(text(item.type))
        && ['completed', 'failed', 'declined'].includes(text(item.status))) {
        const result = parseCodexToolEvent(text(item.id), item, params, false)
        if (result.type === 'tool') this.emit({ ...result, reconcileOnly: true })
      }
      return
    }
    if (params.turnId && this.turnId && params.turnId !== this.turnId) return
    this.nativeSignalRevision++
    if (this.busy && Date.now() - this.lastNativeSignalAt >= 2_000) {
      this.lastNativeSignalAt = Date.now()
      this.emit({ type: 'native-signal', at: this.lastNativeSignalAt })
    }
    if (message.method === 'thread/tokenUsage/updated') {
      const report = normalizeCodexTokenUsage(params.tokenUsage, this.model)
      if (report) this.emit({ type: 'context-usage', report })
      const request = this.busy ? readCodexRequestTokens(record(params.tokenUsage).last) : null
      this.turnTokens = accumulateTurnTokens(this.turnTokens, request)
      return
    }
    if (message.method === 'error') {
      if (this.busy) this.turnError = threadFailure(params.error)
      return
    }
    if (message.method === 'turn/diff/updated') {
      const event = buildTurnDiffEvent(params)
      if (event) this.emit(event)
    }
    else if (message.method === 'item/reasoning/summaryTextDelta' && this.busy) {
      const id = text(params.itemId)
      const delta = text(params.delta)
      if (!id || !delta) return
      this.reasoning.append(`reasoning:${id}`, delta)
      const previous = this.reasoningSummaries.get(id) ?? { text: '', emittedAt: 0 }
      const summary = { text: (previous.text + delta).slice(-3_000), emittedAt: previous.emittedAt }
      const now = Date.now()
      if (now - summary.emittedAt >= 750) {
        summary.emittedAt = now
        this.emit({ type: 'activity', id: `reasoning:${id}`, phase: 'reasoning', at: now, summary: summary.text })
      }
      this.reasoningSummaries.set(id, summary)
    }
    else if (message.method === 'item/commandExecution/outputDelta' && this.busy) {
      const id = text(params.itemId)
      const delta = text(params.delta)
      if (!id || !delta) return
      this.appendCommandOutput(id, text(params.turnId), delta)
    }
    else if (message.method === 'turn/plan/updated') {
      const event = parseCodexPlanEvent({ ...params, turnId: params.turnId || this.turnId })
      if (event) this.emit(event)
    }
    else if (message.method === 'turn/started') {
      if (!this.busy || this.turnId === text(record(params.turn).id)) return
      this.turnId = text(record(params.turn).id)
      if (this.stopping && this.stopping.turnId !== this.turnId) this.endStop()
      if (this.turnId) this.emit({ type: 'turn-accepted', nativeTurnId: this.turnId, at: Date.now() })
    }
    else if (message.method === 'item/agentMessage/delta') {
      markProvider(this, 'delta')
      this.emit({ type: 'delta', id: text(params.itemId), text: text(params.delta) })
    } else if (message.method === 'item/started' || message.method === 'item/completed') {
      const item = record(params.item)
      const id = text(item.id)
      if (item.type === 'reasoning' && id) {
        const summary = this.reasoningSummaries.get(id)?.text
        if (message.method === 'item/started') {
          this.reasoning.begin(`reasoning:${id}`)
          this.emit({ type: 'activity', id: `reasoning:${id}`, phase: 'reasoning', at: Date.now() })
        } else {
          // The completed item carries the whole summary, also when no delta streamed.
          this.reasoning.complete(`reasoning:${id}`, extractReasoningSummaryText(item.summary))
          if (summary) this.emit({ type: 'activity', id: `reasoning:${id}`, phase: 'reasoning', at: Date.now(), summary })
        }
      } else if (item.type === 'agentMessage' && message.method === 'item/completed') {
        this.emit({ type: 'message', id, role: 'assistant', text: text(item.text),
          ...(FINAL_PHASES.has(text(item.phase)) ? { phase: 'final' as const } : item.phase === 'commentary' ? { phase: 'intermediate' as const } : {}) })
        // Show the final text now. Only the native terminal notification can commit success.
        if (FINAL_PHASES.has(text(item.phase)) && this.busy && this.turnId && !this.approvals.size) this.awaitTerminal(this.turnId)
      } else if (item.type === 'collabAgentToolCall') {
        this.emit(parseCodexSubagentEvent(id, item, params, message.method === 'item/started'))
      } else if (CODEX_TOOL_ITEM_TYPES.has(text(item.type))) {
        // Each command carries the directory it ran in; a worktree the agent moved into shows up here.
        if (item.type === 'commandExecution' && message.method === 'item/started' && text(item.cwd)) this.emit({ type: 'location', cwd: text(item.cwd) })
        const output = this.commandOutputs.get(id)
        if (output && message.method === 'item/completed') {
          output.done = true
          clearTimeout(output.timer)
        }
        this.emit(parseCodexToolEvent(id, item, params, message.method === 'item/started', output?.text, output?.truncated))
        if (item.type === 'mcpToolCall' && message.method === 'item/completed' && id)
          void this.recoverPreview(item, text(params.turnId))
      }
    } else if (message.method === 'serverRequest/resolved') {
      const id = [...this.approvals].find(([, pending]) => String(pending.rpcId) === String(params.requestId))?.[0]
      if (id && this.approvals.delete(id)) {
        this.emit({ type: 'request-resolved', id, state: 'resolved' })
        this.emit({ type: 'approval-resolved', id })
      }
    }
    else if (message.method === 'turn/completed') {
      if (!this.busy && !this.stopping) return
      const turn = record(params.turn)
      const status = turn.status
      if (this.turnId && turn.id && turn.id !== this.turnId) return
      if (!this.turnId) this.turnId = text(turn.id) || text(params.turnId)
      if (status !== 'completed' && status !== 'interrupted') {
        this.fail(turn.error ? threadFailure(turn.error) : this.turnError ?? threadFailure({}))
        return
      }
      this.settleTurn(status)
      this.endReasoning()
      this.clearCommandOutputs()
      this.approvals.clear()
      this.emitTurnTokens()
      this.emit({ type: 'completed', status })
    }
  }

  private emitTurnTokens(): void {
    const tokens = this.turnTokens
    this.turnTokens = undefined
    if (tokens) this.emit({ type: 'turn-cost', ...tokens })
  }

  private hostRequest(message: AgentRpcMessage): void {
    if (message.id === undefined || !this.rpc) return
    const params = record(message.params)
    const method = message.method ?? ''
    if (method === 'currentTime/read') {
      this.rpc.respond(message.id, { currentTimeAt: Math.floor(Date.now() / 1000) })
      return
    }
    const legacyThread = params.conversationId
    const belongs = params.threadId === this.threadId || legacyThread === this.threadId
    if (belongs && this.settledTurns.has(text(params.turnId))) {
      this.rpc.rejectRequest(message.id)
      return
    }
    if (belongs) this.nativeSignalRevision++
    if (method === 'item/tool/call' && belongs && this.busy) {
      const tool = text(params.tool) || 'dynamic tool'
      this.rpc.respond(message.id, { success: false, contentItems: [{ type: 'inputText', text: 'This dynamic host tool was not registered by OXESpace Thread.' }] })
      this.emit({ type: 'tool', id: text(params.callId) || `dynamic-tool:${message.id}`, name: tool, state: 'failed', detail: 'Provider requested an unregistered dynamic host tool.', output: 'The call was rejected without executing code.', completedAt: Date.now(), turnId: text(params.turnId) })
      return
    }
    if (!belongs || !this.busy || (params.turnId !== undefined && this.turnId && params.turnId !== this.turnId) || !SUPPORTED_HOST_REQUEST_METHODS.has(method)) {
      this.rpc.rejectRequest(message.id)
      return
    }
    const request = toCodexThreadRequest(String(message.id), method, params)
    if ([...this.approvals.values()].some(pending => pending.rpcId === message.id)) return
    // A late click on an older revision must never address a reused native RPC id.
    const id = request.artifactReview ? randomUUID() : request.id
    request.id = id
    this.approvals.set(id, { rpcId: message.id, method, params })
    this.emit({ type: 'request', id, request })
    if (request.kind === 'approval') this.emit({ type: 'approval', id, title: request.title, detail: request.detail ?? '' })
  }
}
