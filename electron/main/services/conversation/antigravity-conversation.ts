import { markChat, markConnection, markProvider } from './chat-timing'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type {
  AgentConversationAdapter, ConversationProtocolEvidence, ThreadAgentInput, ThreadAttachment, ThreadConfiguration,
  ThreadEvent, ThreadFailure, ThreadModel, ThreadPermissionRule, ThreadQueuedInput,
  ThreadRequestResponse
} from '../../../../shared/types/thread'
import { requestOutcome } from '../../../../shared/threadRequestOutcome'
import { THREAD_PROMPT_MAX_CHARS } from '../../../../shared/threadLimits'
import type { ConversationTransport } from './codex-conversation'
import { AgentRpcPeer, type AgentRpcMessage } from './rpc-peer'
import { ReasoningStream } from './reasoning-stream'
import { ThreadAgentError, threadFailure } from './thread-failure'
import {
  buildAntigravitySubagentEvent, deriveAntigravityPersistRules, detectAntigravityBackgroundHoldMs,
  detectAntigravitySubagentKill, evaluateAntigravityPermission, extractAntigravityQuestions, isAntigravityCancellingPromptError,
  resolveAntigravityMode, settleAntigravitySubagents,
  type AntigravityAccess, type AntigravityModeConfiguration, type AntigravityPermissionStore, type AntigravitySubagentTrack
} from './antigravity-acp-policy'
import {
  ANTIGRAVITY_FALLBACK_MODELS, CANCEL_GRACE_MS, MAX_ACP_FRAME_BYTES, MAX_QUEUED_ITEMS, METADATA_UPDATES,
  REACTIVE_END_UPDATES, REACTIVE_IDLE_SETTLE_MS, STEER_CANCEL_GRACE_MS, TERMINATED_BY_ERROR, TURN_TIMEOUT_MS,
  amount, antigravityLaunchArgs, antigravityModels, buildApprovalRequest, buildApprovalRpcResponse,
  buildQuestionRequest, buildQuestionRpcResponse, buildSideChatDeclineResponse, buildToolEvent, errorText,
  formatStatusMessage, hasTurnCost, isAuthRequiredError, isUnsupportedMethodError, isUnsupportedModeError,
  list, mergeToolCall, parseAntigravityModels, parsePermissionOptions, parsePlanSteps, parseTurnCost,
  promptRetryDelayMs, record, reorderQueuedItems, stopReasonFailure, text, toThreadFailure,
  type PendingRequest, type QueuedPrompt, type ToolCall, type TurnCost
} from './antigravity-conversation-helpers'

/** An MCP server as ACP's `session/new` takes it: the environment is a list, not an object. */
export interface AntigravityMcpServer { name: string; command: string; args: string[]; env: { name: string; value: string }[] }
export interface AntigravityAdapterOptions {
  mcpServers?: (access: AntigravityAccess) => AntigravityMcpServer[]
  readImage?: (path: string) => Promise<Buffer>
  permissions?: AntigravityPermissionStore
  /** Strict read-only ephemeral side chat: disables permissions/persistence and auto-declines all host requests. */
  sideChat?: boolean
  reactiveIdleMs?: number
  steerCancelGraceMs?: number
  cancelGraceMs?: number
}

/** The native session mode a conversation's configuration maps to, optionally matched against advertised ACP `availableModes`. */
export function antigravityMode(configuration: AntigravityModeConfiguration, availableModes?: readonly string[]): string {
  return resolveAntigravityMode(configuration, availableModes)
}

export { ANTIGRAVITY_FALLBACK_MODELS, antigravityLaunchArgs, antigravityModels, parseAntigravityModels, resolveAntigravityMode }

/** Antigravity's Agent Client Protocol (v1, JSON-RPC 2.0 over stdio) through `agy acp`. */
export class AntigravityConversationAdapter implements AgentConversationAdapter {
  readonly capabilities: {
    resume: boolean
    approvals: boolean
    attachments: boolean
    modelSelection: boolean
    questions: boolean
    permissions: boolean
    elicitation: boolean
    queue: boolean
    steering: boolean
    redirectsTurn?: boolean
    compact?: boolean
    localQueueOnly?: boolean
    sessionCommands?: readonly string[]
    commandRevision?: string
    nativeSessions: boolean
    stopTasks: boolean
    taskStopScope?: 'tracking'
  }
  readonly evidence: ConversationProtocolEvidence = { transport: 'antigravity-acp-jsonrpc', verified: 'fixture' }
  private connection: { transport: ConversationTransport; rpc: AgentRpcPeer; args: string } | null = null
  private sessionId = ''
  private rootPath = ''
  private access: AntigravityAccess = 'read-only'
  private approvalPolicy: NonNullable<ThreadConfiguration['approvalPolicy']> = 'on-request'
  private mode: ThreadConfiguration['mode'] = 'default'
  private nativeMode = ''
  private availableModes: string[] = []
  private supportsNativeSteer = false
  private model = ''
  private effort = ''
  private models: ThreadModel[] = []
  private busy = false
  private reactiveTurn = false
  private steering = false
  private disposed = false
  /** Set while `session/load` replays the saved history as updates, which the conversation already has. */
  private replaying = false
  /** A local id per turn; ACP has no turn id, and a late answer must not end a newer turn. */
  private turn = ''
  private promptDone: Promise<void> | null = null
  private reactiveTimer: ReturnType<typeof setTimeout> | null = null
  private cancelTimer: ReturnType<typeof setTimeout> | null = null
  private pendingBackgroundUntil = 0
  private scheduledDuringTurn = false
  private lastNativeSignalAt = 0
  private segment: { kind: 'message' | 'thought'; id: string; text: string } | null = null
  private readonly tools = new Map<string, ToolCall>()
  private readonly subagents = new Map<string, AntigravitySubagentTrack>()
  private readonly approvals = new Map<string, PendingRequest>()
  private readonly queued: QueuedPrompt[] = []
  private readonly sessionRules: ThreadPermissionRule[] = []
  private readonly sessionTools = new Set<string>()
  private emit: (event: ThreadEvent) => void = () => {}
  private readonly reasoning = new ReasoningStream(event => this.emit(event))

  get closed(): boolean { return this.disposed }

  /** True while a reactive wakeup turn runs or a scheduled timer / async subagent wakeup is still pending. */
  hasPendingBackground(now = Date.now()): boolean {
    if (this.disposed) return false
    return this.reactiveTurn || now < this.pendingBackgroundUntil
  }

  /** `mcpServers` are attached when the session opens: `agy acp` takes them in `session/new`, not on the command line. */
  constructor(
    private readonly createTransport: (args: string[], cwd: string) => ConversationTransport,
    private readonly options: AntigravityAdapterOptions = {}
  ) {
    this.capabilities = options.sideChat
      ? { resume: false, approvals: false, attachments: false, modelSelection: true, questions: false, permissions: false, elicitation: false, queue: false, steering: false, nativeSessions: false, stopTasks: false }
      : { resume: true, approvals: true, attachments: true, modelSelection: true, questions: true, permissions: true, elicitation: false, queue: true, steering: true, nativeSessions: true, stopTasks: true, taskStopScope: 'tracking' }
  }

  async start(context: { rootPath: string; nativeSessionId: string | null } & ThreadConfiguration, emit: (event: ThreadEvent) => void): Promise<void> {
    if (this.connection || this.disposed) throw new Error('Conversation adapter cannot be started twice')
    this.emit = emit
    this.rootPath = context.rootPath
    this.access = this.options.sideChat ? 'read-only' : (context.access ?? 'read-only')
    this.approvalPolicy = this.options.sideChat ? 'on-request' : (context.approvalPolicy ?? 'on-request')
    this.mode = this.options.sideChat ? 'default' : (context.mode ?? 'default')
    this.model = context.model ?? ''
    this.effort = context.reasoningEffort ?? ''
    try {
      await this.connect(this.options.sideChat ? null : context.nativeSessionId)
      emit({ type: 'session', nativeSessionId: this.sessionId })
      this.emitConfiguration()
    } catch (error) {
      await this.dispose()
      throw error
    }
  }

  private emitConfiguration(): void {
    this.emit({ type: 'configuration', model: this.model || undefined, reasoningEffort: this.effort || undefined, access: this.access, networkAccess: false, approvalPolicy: this.approvalPolicy, confirmed: true })
  }

  /** Starts `agy acp` with the flags of the current access level, then opens or resumes the session. */
  private async connect(nativeSessionId: string | null): Promise<void> {
    const args = antigravityLaunchArgs({ access: this.access, approvalPolicy: this.approvalPolicy })
    const transport = this.createTransport(args, this.rootPath)
    // Some ACP servers announce commands before session/new resolves. Buffer only
    // validated names, then consume the list for the confirmed session alone.
    const earlyCommands = new Map<string, string[]>()
    let opening = true
    const rpc = new AgentRpcPeer(line => transport.write(line), message => {
      if (opening && message.method === 'session/update') {
        const params = record(message.params), update = record(params.update)
        if (update.sessionUpdate === 'available_commands_update') {
          const id = text(params.sessionId)
          if (id && id.length <= 512 && (earlyCommands.size < 4 || earlyCommands.has(id))) {
            earlyCommands.set(id, this.commandNames(update))
          }
          return
        }
      }
      this.notification(message)
    }, message => this.hostRequest(message), 30_000, MAX_ACP_FRAME_BYTES)
    const connection = this.connection = { transport, rpc, args: args.join(' ') }
    transport.onData(chunk => {
      if (this.connection !== connection || this.disposed) return
      try { rpc.push(chunk) } catch {
        if (this.connection !== connection) return
        this.fail('Invalid agent protocol stream')
        void this.dispose()
      }
    })
    transport.onClose(() => {
      rpc.close()
      // A relaunch for new access flags closes the old process on purpose.
      if (this.connection !== connection) return
      if (!this.disposed && this.busy) this.fail('Agent connection closed during the turn')
      void this.dispose()
    })
    markChat('initializing')
    const handshake = record(await this.request(rpc, 'initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }))
    markChat('initialized')
    const agent = record(handshake.agentInfo)
    if (text(agent.version)) this.evidence.providerVersion = text(agent.version).slice(0, 120)
    if (handshake.protocolVersion !== undefined) this.evidence.protocolVersion = String(handshake.protocolVersion).slice(0, 80)
    const agentCaps = record(handshake.agentCapabilities)
    this.supportsNativeSteer = agentCaps.steer === true || record(agentCaps.promptCapabilities).steer === true
    this.capabilities.redirectsTurn = this.supportsNativeSteer === false && this.capabilities.steering
    this.capabilities.localQueueOnly = true
    this.capabilities.compact = false
    this.capabilities.sessionCommands = undefined
    this.capabilities.commandRevision = undefined
    if (!this.options.sideChat) this.capabilities.attachments = record(agentCaps.promptCapabilities).image !== false
    this.evidence.verified = 'native'
    const mcpServers = this.options.mcpServers?.(this.access) ?? []
    let session: Record<string, unknown>
    markConnection('sessionRequest')
    if (!nativeSessionId) session = record(await this.request(rpc, 'session/new', { cwd: this.rootPath, mcpServers }))
    else {
      try { session = record(await this.request(rpc, 'session/resume', { sessionId: nativeSessionId, cwd: this.rootPath, mcpServers })) }
      catch (error) {
        if (!isUnsupportedMethodError(error)) throw error
        // An older server only loads: it replays the history, which is dropped here.
        this.replaying = true
        try { session = record(await this.request(rpc, 'session/load', { sessionId: nativeSessionId, cwd: this.rootPath, mcpServers })) }
        finally { this.replaying = false }
      }
    }
    if (nativeSessionId && text(session.sessionId) && text(session.sessionId) !== nativeSessionId) throw Error('Antigravity resumed a different session')
    this.sessionId = text(session.sessionId) || nativeSessionId || ''
    if (!this.sessionId) throw new Error('Agent did not return a conversation identifier')
    opening = false
    const commands = earlyCommands.get(this.sessionId)
    earlyCommands.clear()
    if (commands) {
      this.capabilities.commandRevision = randomUUID()
      this.capabilities.sessionCommands = commands
      this.capabilities.compact = commands.includes('compact')
    }
    markChat('session')
    const available = list(record(session.models).availableModels).map(value => ({ id: text(record(value).modelId), label: text(record(value).name) }))
    if (available.length) this.models = antigravityModels(available)
    const modesInfo = record(session.modes)
    this.nativeMode = text(modesInfo.currentModeId)
    this.availableModes = list(modesInfo.availableModes).map(value => text(record(value).id)).filter(Boolean)
    // Changing models can reset thought_level. Never silently discard a rejected selection.
    await this.setModelOptions(rpc, this.model, this.effort)
    await this.applyMode(rpc)
  }

  private async applyMode(rpc: AgentRpcPeer): Promise<void> {
    const wanted = resolveAntigravityMode({ access: this.access, approvalPolicy: this.approvalPolicy, mode: this.mode }, this.availableModes)
    if (!wanted || wanted === this.nativeMode) return
    try {
      await this.request(rpc, 'session/set_mode', { sessionId: this.sessionId, modeId: wanted })
      this.nativeMode = wanted
    } catch (error) {
      if (this.availableModes.length > 0 || !isUnsupportedModeError(error)) {
        throw error
      }
    }
  }

  /** A request whose refusal for a missing sign-in reads as an authentication failure, whatever words the server used. */
  private async request(rpc: AgentRpcPeer, method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    try { return await rpc.request(method, params, timeoutMs) }
    catch (error) {
      const detail = errorText(error)
      if (isAuthRequiredError(detail)) throw new ThreadAgentError(threadFailure({ message: detail, httpStatusCode: 401 }))
      throw error
    }
  }

  private async buildPrompt(input: string, attachments: ThreadAttachment[] = []): Promise<Record<string, unknown>[]> {
    if (attachments.length && !this.capabilities.attachments) throw Error('This Antigravity session does not accept image attachments')
    return [{ type: 'text', text: input }, ...await Promise.all(attachments.map(async attachment => {
      if (!attachment.path) throw Error('Attachment is unavailable')
      return { type: 'image', mimeType: attachment.mimeType, data: (await (this.options.readImage ?? readFile)(attachment.path)).toString('base64') }
    }))]
  }

  private dispatchPrompt(rpc: AgentRpcPeer, turn: string, prompt: Record<string, unknown>[], attempt = 0): void {
    if (this.disposed || !this.busy || this.turn !== turn || this.connection?.rpc !== rpc || this.cancelTimer) return
    let resolveDone!: () => void
    const settled = new Promise<void>(resolve => { resolveDone = resolve })
    const priorDone = this.promptDone
    this.promptDone = settled
    markProvider(this, 'turnRequest')
    void this.request(rpc, 'session/prompt', { sessionId: this.sessionId, prompt }, TURN_TIMEOUT_MS).then(result => {
      resolveDone(); if (this.promptDone === settled) this.promptDone = null; this.finish(turn, record(result))
    }, error => {
      resolveDone(); if (this.promptDone === settled) this.promptDone = null; if (this.turn !== turn) return
      const msg = errorText(error)
      if (!this.disposed && this.connection?.rpc === rpc && attempt < 20 && isAntigravityCancellingPromptError(msg)) {
        const delay = new Promise<void>(resolve => setTimeout(resolve, promptRetryDelayMs(attempt)))
        void (priorDone && priorDone !== settled ? Promise.race([priorDone, delay]) : delay).then(() => {
          if (!this.disposed && this.busy && this.turn === turn && this.connection?.rpc === rpc) this.dispatchPrompt(rpc, turn, prompt, attempt + 1)
        })
        return
      }
      this.fail(toThreadFailure(error))
    })
    if (attempt === 0) this.emit({ type: 'turn-accepted', nativeTurnId: turn, at: Date.now() })
  }

  async send(input: string, skill?: ThreadAgentInput['skill'], attachments: ThreadAttachment[] = []): Promise<void> {
    const rpc = this.connection?.rpc
    if (!rpc || !this.sessionId || this.disposed) throw new Error('Conversation is not connected')
    if (this.busy) throw new Error('A conversation turn is already running')
    if (!input.trim() || input.length > THREAD_PROMPT_MAX_CHARS) throw new Error('Invalid conversation input')
    this.clearReactiveTimer()
    this.busy = true
    this.reactiveTurn = false
    this.scheduledDuringTurn = false
    this.reset()
    const turn = this.turn = randomUUID()
    try {
      if (/^\/compact(?:\s|$)/.test(input.trim()) && !this.capabilities.compact) throw Error('This Antigravity session did not offer /compact')
      if (!skill && await this.slashCommand(rpc, input)) return
      const prompt = await this.buildPrompt(input, attachments)
      this.dispatchPrompt(rpc, turn, prompt)
    } catch (error) {
      if (this.turn !== turn || this.disposed) return
      const failure = toThreadFailure(error)
      this.fail(failure)
      if (!skill && /^\/model\s/.test(input.trim())) await this.dispose()
      throw new ThreadAgentError(failure)
    }
  }

  async enqueue(item: ThreadQueuedInput, attachments: ThreadAttachment[] = []): Promise<string | undefined> {
    const rpc = this.connection?.rpc
    if (!rpc || !this.sessionId || this.disposed) throw new Error('Conversation is not connected')
    if (!item.text.trim() || item.text.length > THREAD_PROMPT_MAX_CHARS) throw new Error('Invalid conversation input')
    if (this.queued.length >= MAX_QUEUED_ITEMS) throw new Error('Conversation queue is full')
    const nativeId = `agy-q:${randomUUID()}`
    this.queued.push({ nativeId, text: item.text, attachments: [...attachments] })
    return nativeId
  }

  async startQueued(nativeId?: string): Promise<void> {
    const rpc = this.connection?.rpc
    if (!rpc || !this.sessionId || this.disposed) throw new Error('Conversation is not connected')
    if (this.busy) throw new Error('Conversation is not ready to start queued input')
    const index = nativeId ? this.queued.findIndex(entry => entry.nativeId === nativeId) : 0
    if (index < 0 || index >= this.queued.length) throw new Error('Queued input is unavailable')
    const [entry] = this.queued.splice(index, 1)
    await this.send(entry.text, undefined, entry.attachments)
  }

  async updateQueued(nativeId: string, item: ThreadQueuedInput, attachments: ThreadAttachment[] = []): Promise<void> {
    if (!this.connection?.rpc || this.disposed) throw new Error('Conversation is not connected')
    if (!item.text.trim() || item.text.length > THREAD_PROMPT_MAX_CHARS) throw new Error('Invalid conversation input')
    const entry = this.queued.find(candidate => candidate.nativeId === nativeId)
    if (!entry) return
    entry.text = item.text
    entry.attachments = [...attachments]
  }

  async deleteQueued(nativeId: string): Promise<void> {
    if (!this.connection?.rpc || this.disposed) throw new Error('Conversation is not connected')
    const index = this.queued.findIndex(candidate => candidate.nativeId === nativeId)
    if (index < 0) throw new Error('Queued input is unavailable')
    this.queued.splice(index, 1)
  }

  async reorderQueued(nativeIds: string[]): Promise<void> {
    if (!this.connection?.rpc || this.disposed) throw new Error('Conversation is not connected')
    this.queued.splice(0, this.queued.length, ...reorderQueuedItems(this.queued, nativeIds))
  }

  /**
   * Steers an active Antigravity turn without losing session context. Uses native `session/steer` when
   * advertised; otherwise cleanly cancels the superseded prompt (without closing the active OXESpace turn)
   * and immediately dispatches the steered instruction on the same ACP session.
   */
  async steer(input: string, attachments: ThreadAttachment[] = []): Promise<void> {
    const rpc = this.connection?.rpc
    if (!rpc || !this.sessionId || this.disposed || !this.busy) throw new Error('There is no active turn to steer')
    if (!input.trim() || input.length > THREAD_PROMPT_MAX_CHARS) throw new Error('Invalid conversation input')
    const active = this.turn
    const prompt = await this.buildPrompt(input, attachments)
    if (!this.busy || this.turn !== active || this.disposed || this.connection?.rpc !== rpc || this.cancelTimer || this.steering) throw Error('Turn ended before steering')
    if (this.supportsNativeSteer) {
      try { await this.request(rpc, 'session/steer', { sessionId: this.sessionId, prompt }); return } catch (error) {
        if (!isUnsupportedMethodError(error)) throw error
        this.supportsNativeSteer = false
        this.capabilities.redirectsTurn = true
        this.emitConfiguration()
        throw Error('Native steering unavailable. Queue your message or explicitly interrupt and redirect.', { cause: error })
      }
    }
    this.clearReactiveTimer()
    this.reactiveTurn = false
    this.closeSegment()
    this.cancelOpenApprovals(rpc)
    const previousDone = this.promptDone
    const nextTurn = this.turn = randomUUID()
    this.tools.clear()
    this.steering = true
    try {
      rpc.notify('session/cancel', { sessionId: this.sessionId })
      if (previousDone) await Promise.race([previousDone, new Promise<void>(resolve => setTimeout(resolve, this.options.steerCancelGraceMs ?? STEER_CANCEL_GRACE_MS))])
    } finally { this.steering = false }
    if (this.disposed || !this.busy || this.turn !== nextTurn || this.connection?.rpc !== rpc) return
    this.dispatchPrompt(rpc, nextTurn, prompt)
    this.emit({ type: 'activity', id: `steer:${nextTurn}`, phase: 'responding', at: Date.now() })
  }

  private reply(message: string): void {
    this.busy = false
    this.turn = ''
    this.emit({ type: 'message', id: randomUUID(), role: 'assistant', text: message })
    this.emit({ type: 'completed', status: 'completed' })
  }

  /** `/model` and `/status` answer from the session itself; nothing is sent to the model. */
  private async setModelOptions(rpc: AgentRpcPeer, model?: string, effort?: string, turn?: string): Promise<void> {
    const set = async (configId: string, value: string) => {
      const result = record(await this.request(rpc, 'session/set_config_option', { sessionId: this.sessionId, configId, value }))
      const options = list(result.configOptions).map(record)
      const current = options.find(entry => entry.id === configId)?.currentValue
      if (typeof current === 'string' && current !== value) throw Error('Antigravity did not confirm ' + configId)
      return options
    }
    const options = model ? await set('model', model) : []
    if (!effort || this.disposed || (turn && (this.turn !== turn || this.cancelTimer))) return
    const levels = list(options.find(entry => entry.id === 'thought_level')?.options).map(entry => text(record(entry).value)).filter(Boolean)
    if (levels.length && !levels.includes(effort)) throw Error('Unsupported reasoning effort. Available: ' + levels.join(', '))
    await set('thought_level', effort)
  }

  private async slashCommand(rpc: AgentRpcPeer, input: string): Promise<boolean> {
    const match = input.trim().match(/^\/(model|status)(?:\s+([\s\S]*))?$/)
    if (!match) return false
    if (match[1] === 'status') {
      this.reply(formatStatusMessage({
        model: this.model, effort: this.effort, rootPath: this.rootPath, access: this.access,
        approvalPolicy: this.approvalPolicy, nativeMode: this.nativeMode, sessionId: this.sessionId
      }))
      return true
    }
    if (!match[2]?.trim()) {
      this.busy = false
      this.turn = ''
      this.emit({ type: 'model-picker', id: randomUUID(), selectedModel: this.model, selectedEffort: this.effort, models: this.models })
      this.emit({ type: 'completed', status: 'completed' })
      return true
    }
    const [name, effort, extra] = match[2].trim().split(/\s+/)
    const model = this.models.find(entry => entry.id === name)
    if (!model || extra) { this.reply('Model unavailable. Use `/model` to see the native model catalog.'); return true }
    if (effort && !model.efforts.includes(effort)) { this.reply(`Unsupported reasoning effort. Available: ${model.efforts.join(', ') || 'native default'}.`); return true }
    const chosen = effort || model.defaultEffort || ''
    const turn = this.turn
    await this.setModelOptions(rpc, model.id, chosen, turn)
    if (turn !== this.turn || this.disposed || this.cancelTimer) return true
    this.model = model.id
    this.effort = chosen
    this.emit({ type: 'configuration', model: this.model, reasoningEffort: this.effort || undefined })
    this.reply(`Model set to **${this.model}**${this.effort ? ` with **${this.effort}** reasoning effort` : ''}.`)
    return true
  }

  private finish(turn: string, result: Record<string, unknown>): void {
    if (this.turn !== turn || this.disposed) return
    const cost = parseTurnCost(record(result.usage))
    const reason = text(result.stopReason)
    if (reason !== 'end_turn' && reason !== 'cancelled') {
      this.fail(stopReasonFailure(reason), cost)
      return
    }
    // Antigravity reports a run of its own that broke as an ordinary answer, "⚠ Agent execution terminated due to
    // error.", and then ends the turn as finished (measured with a real account, 2026-11-12). A turn whose last
    // words are only that did not finish: it fails, and the sentence stays in the conversation as the agent's.
    if (reason === 'end_turn' && this.segment?.kind === 'message' && TERMINATED_BY_ERROR.test(this.segment.text.trim())) {
      this.fail({ ...threadFailure({ message: 'Antigravity stopped its own run with an error and gave no reason.' }), providerCode: 'agent_execution_terminated', usageUnavailable: true }, cost)
      return
    }
    const rescheduled = this.scheduledDuringTurn
    this.settle()
    if (reason === 'cancelled') this.settleAsyncSubagents('interrupted')
    else if (!rescheduled) this.settleAsyncSubagents('completed')
    if (hasTurnCost(cost)) this.emit({ type: 'turn-cost', ...cost })
    this.emit({ type: 'completed', status: reason === 'cancelled' ? 'interrupted' : 'completed' })
  }

  private settleAsyncSubagents(status: 'completed' | 'interrupted', targetIds?: ReadonlySet<string>): void {
    for (const event of settleAntigravitySubagents(this.subagents, status, Date.now(), targetIds)) this.emit(event)
  }

  /** Legacy adapter operation only. Never route a native cancellation request here. */
  async stopTask(taskId: string): Promise<void> {
    if (this.disposed) throw new Error('The provider session is not connected')
    this.settleAsyncSubagents('interrupted', new Set([taskId]))
    let anyRunning = false
    for (const track of this.subagents.values()) {
      if (track.asyncRunning) { anyRunning = true; break }
    }
    if (!anyRunning) {
      this.pendingBackgroundUntil = 0
      this.scheduledDuringTurn = false
    }
  }

  /** Opens a synthetic continuation turn when reactive updates arrive after `schedule` or async subagents. */
  private startReactiveTurn(): void {
    this.clearReactiveTimer()
    this.busy = true
    this.reactiveTurn = true
    this.scheduledDuringTurn = false
    this.reset()
    this.turn = randomUUID()
    this.emit({ type: 'continuation-started', id: this.turn, at: Date.now() })
  }

  private finishReactiveTurn(reason = 'end_turn'): void {
    if (!this.reactiveTurn || !this.busy || this.disposed) return
    const rescheduled = this.scheduledDuringTurn
    this.settle()
    if (reason === 'cancelled') this.settleAsyncSubagents('interrupted')
    else if (!rescheduled) { this.pendingBackgroundUntil = 0; this.settleAsyncSubagents('completed') }
    this.emit({ type: 'completed', status: reason === 'cancelled' ? 'interrupted' : 'completed' })
  }

  private clearReactiveTimer(): void {
    if (!this.reactiveTimer) return
    clearTimeout(this.reactiveTimer)
    this.reactiveTimer = null
  }

  private clearCancelTimer(): void {
    if (!this.cancelTimer) return
    clearTimeout(this.cancelTimer)
    this.cancelTimer = null
  }

  private hasRunningTools(): boolean {
    for (const tool of this.tools.values()) {
      if (tool.status !== 'completed' && tool.status !== 'failed' && tool.status !== 'cancelled') return true
    }
    return false
  }

  private armReactiveSettleTimer(): void {
    this.clearReactiveTimer()
    if (!this.reactiveTurn || !this.busy || this.disposed) return
    if (this.approvals.size > 0 || this.hasRunningTools()) return
    const turn = this.turn
    this.reactiveTimer = setTimeout(() => {
      this.reactiveTimer = null
      if (this.turn !== turn || !this.reactiveTurn || !this.busy || this.disposed) return
      if (this.approvals.size > 0 || this.hasRunningTools()) return
      this.finishReactiveTurn('end_turn')
    }, this.options.reactiveIdleMs ?? REACTIVE_IDLE_SETTLE_MS)
    this.reactiveTimer.unref?.()
  }

  /** Closes the open message and thought, and ends the turn's local state. */
  private settle(): void {
    this.clearReactiveTimer()
    this.clearCancelTimer()
    this.closeSegment()
    this.reasoning.completeAll()
    this.busy = false
    this.reactiveTurn = false
    this.turn = ''
    this.tools.clear()
    // Requests the turn left open get no answer any more; the provider drops them with the turn.
    this.approvals.clear()
  }

  private reset(): void {
    this.segment = null
    this.reasoning.completeAll()
    this.tools.clear()
  }

  private fail(error: string | ThreadFailure, cost?: TurnCost): void {
    if (!this.busy || this.disposed) return
    const failure = typeof error === 'string' ? { ...threadFailure({ message: error }), usageUnavailable: true } : error
    this.settle()
    if (hasTurnCost(cost)) this.emit({ type: 'turn-cost', ...cost })
    this.emit({ type: 'completed', status: 'failed', error: failure.message, errorCode: failure.code, failure })
  }

  private cancelOpenApprovals(rpc: AgentRpcPeer): void {
    for (const [id, pending] of [...this.approvals]) {
      this.approvals.delete(id)
      rpc.respond(pending.rpcId, pending.method === 'session/request_permission' ? { outcome: { outcome: 'cancelled' } } : { cancelled: true, answers: {} })
      this.emit({ type: 'request-resolved', id, state: 'cancelled', resolution: 'interrupted', resolvedAt: Date.now() })
      this.emit({ type: 'approval-resolved', id })
    }
  }

  async interrupt(): Promise<void> {
    const rpc = this.connection?.rpc
    this.pendingBackgroundUntil = 0
    this.scheduledDuringTurn = false
    this.settleAsyncSubagents('interrupted')
    if (!this.busy || !rpc) return
    this.clearReactiveTimer()
    const interruptedTurn = this.turn
    const pendingDone = this.promptDone
    // The protocol asks the client to cancel what it was asked before the turn answers `cancelled`.
    this.cancelOpenApprovals(rpc)
    rpc.notify('session/cancel', { sessionId: this.sessionId })
    if (this.reactiveTurn || this.steering || !pendingDone) {
      this.steering = false
      this.settle()
      this.emit({ type: 'completed', status: 'interrupted' })
      return
    }
    this.clearCancelTimer()
    const graceMs = this.options.cancelGraceMs ?? CANCEL_GRACE_MS
    // If `agy acp` ignores or stalls on `session/cancel`, force-settle locally after the grace window and recycle
    // the wedged process so the next turn reconnects and resumes `this.sessionId` cleanly.
    this.cancelTimer = setTimeout(() => {
      this.cancelTimer = null
      if (!this.busy || this.turn !== interruptedTurn || this.disposed) return
      this.settle()
      this.emit({ type: 'completed', status: 'interrupted' })
      void this.dispose()
    }, graceMs)
    this.cancelTimer.unref?.()
  }

  async configure(configuration: ThreadConfiguration): Promise<void> {
    const current = this.connection
    if (this.busy) throw Error('Finish the active turn before applying configuration')
    if (!current || this.disposed) throw Error('Antigravity adapter is not connected')
    this.access = this.options.sideChat ? 'read-only' : (configuration.access ?? this.access)
    this.approvalPolicy = this.options.sideChat ? 'on-request' : (configuration.approvalPolicy ?? this.approvalPolicy)
    this.mode = this.options.sideChat ? 'default' : (configuration.mode ?? this.mode)
    if (configuration.model) this.model = configuration.model
    this.effort = configuration.reasoningEffort ?? ''
    if (antigravityLaunchArgs({ access: this.access, approvalPolicy: this.approvalPolicy }).join(' ') !== current.args) {
      // The sandbox is a launch flag: the process is replaced and the same session resumed in it.
      this.connection = null
      current.rpc.close()
      await current.transport.close()
      try { await this.connect(this.sessionId) } catch (error) { await this.dispose(); throw error }
    } else {
      try {
        await this.setModelOptions(current.rpc, configuration.model, this.effort)
        await this.applyMode(current.rpc)
      } catch (error) {
        // The server may have applied only part of the configuration. Reconnect from the saved settings.
        await this.dispose()
        throw error
      }
    }
    this.emitConfiguration()
  }

  async approve(requestId: string, decision: 'accept' | 'decline'): Promise<void> {
    await this.respondRequest(requestId, { decision })
  }

  async respondRequest(requestId: string, response: ThreadRequestResponse): Promise<void> {
    const pending = this.approvals.get(requestId), rpc = this.connection?.rpc
    if (!pending || !rpc || this.disposed) throw new Error('Request is no longer pending')

    if (pending.kind === 'question') {
      rpc.respond(pending.rpcId, buildQuestionRpcResponse(pending, response))
      this.approvals.delete(requestId)
      this.emit({ type: 'request-resolved', id: requestId, ...requestOutcome('question', response), resolvedAt: Date.now() })
      this.emit({ type: 'approval-resolved', id: requestId })
      if (this.reactiveTurn) this.armReactiveSettleTimer()
      return
    }

    const decision = response.decision ?? 'decline'
    rpc.respond(pending.rpcId, buildApprovalRpcResponse(pending, response))
    this.approvals.delete(requestId)
    if (decision === 'acceptForSession') this.persistAlwaysAllow(pending)
    this.emit({ type: 'request-resolved', id: requestId, ...requestOutcome('approval', response), resolvedAt: Date.now() })
    this.emit({ type: 'approval-resolved', id: requestId })
    if (this.reactiveTurn) this.armReactiveSettleTimer()
  }

  private persistAlwaysAllow(pending: PendingRequest): void {
    if (this.options.sideChat || pending.guarded) return
    const derived = deriveAntigravityPersistRules(this.rootPath, pending.request)
    for (const rule of derived) {
      let stored: ThreadPermissionRule | undefined
      try {
        stored = this.options.permissions?.add({ projectRoot: this.rootPath, kind: rule.kind, pattern: rule.pattern, decision: 'allow' })
      } catch {
        stored = undefined
      }
      if (!this.sessionRules.some(entry => entry.kind === rule.kind && entry.pattern === rule.pattern && entry.decision === 'allow')) {
        this.sessionRules.push(stored ?? { id: `session:${rule.kind}:${rule.pattern}`, projectRoot: this.rootPath, kind: rule.kind, pattern: rule.pattern, decision: 'allow', createdAt: Date.now() })
      }
    }
    if (!derived.length && !pending.request.command && !pending.request.paths?.length && pending.request.toolName) {
      this.sessionTools.add(pending.request.toolName)
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.clearReactiveTimer()
    this.clearCancelTimer()
    this.pendingBackgroundUntil = 0
    this.scheduledDuringTurn = false
    this.queued.length = 0
    this.emit({ type: 'connection-closed', at: Date.now() })
    this.approvals.clear()
    this.reasoning.completeAll()
    this.tools.clear()
    this.subagents.clear()
    const connection = this.connection
    connection?.rpc.close()
    await connection?.transport.close()
  }

  private commandNames(update: Record<string, unknown>): string[] {
    return this.options.sideChat ? [] : list(update.availableCommands).slice(0, 256)
      .map(item => text(record(item).name)).filter(name => /^[a-z0-9][a-z0-9_:-]{0,99}$/i.test(name))
  }

  private notification(message: AgentRpcMessage): void {
    if (this.disposed || this.replaying || message.method !== 'session/update') return
    const params = record(message.params), update = record(params.update)
    if (params.sessionId !== this.sessionId) return
    const kind = text(update.sessionUpdate)
    if (kind === 'available_commands_update') {
      const commands = this.commandNames(update)
      const prior = this.capabilities.sessionCommands
      if (prior && prior.length === commands.length && commands.every((name, i) => name === prior[i])) return
      this.capabilities.sessionCommands = commands
      this.capabilities.commandRevision = randomUUID()
      this.capabilities.compact = commands.includes('compact')
      this.emitConfiguration()
      return
    }
    if (kind === 'usage_update') {
      const used = amount(update.used), size = amount(update.size)
      if (used !== undefined && size) this.emit({ type: 'context-usage', report: { ...(this.model ? { model: this.model } : {}), usedTokens: used, windowTokens: size, percentage: Math.min(100, Math.round(used / size * 100)), categories: [], capturedAt: Date.now(), source: 'antigravity-usage' } })
      return
    }
    if (kind === 'current_mode_update') {
      const modeId = text(update.currentModeId) || text(update.modeId)
      if (modeId) this.nativeMode = modeId
      return
    }
    if (METADATA_UPDATES.has(kind)) return
    if (REACTIVE_END_UPDATES.has(kind) || text(update.stopReason)) {
      if (this.reactiveTurn) this.finishReactiveTurn(text(update.stopReason) || 'end_turn')
      else if (this.busy && this.turn) this.finish(this.turn, { ...update, stopReason: text(update.stopReason) || 'end_turn' })
      return
    }
    const isChunk = kind === 'agent_message_chunk' || kind === 'agent_thought_chunk'
    const isTool = kind === 'tool_call' || kind === 'tool_call_update'
    const isPlan = kind === 'plan'
    if (!isChunk && !isTool && !isPlan) return

    if (!this.busy) {
      const hasContent = isChunk ? Boolean(text(record(update.content).text))
        : isTool ? Boolean(text(update.toolCallId))
          : list(update.entries).length > 0
      if (!hasContent) return
      this.startReactiveTurn()
    }

    if (Date.now() - this.lastNativeSignalAt >= 2_000) {
      this.lastNativeSignalAt = Date.now()
      this.emit({ type: 'native-signal', at: this.lastNativeSignalAt })
    }
    if (isChunk) {
      const delta = text(record(update.content).text)
      if (!delta) return
      const wanted = kind === 'agent_message_chunk' ? 'message' as const : 'thought' as const
      if (this.segment?.kind !== wanted) {
        this.closeSegment()
        this.segment = { kind: wanted, id: `${wanted === 'message' ? 'agy-message' : 'reasoning'}:${randomUUID()}`, text: '' }
        if (wanted === 'thought') {
          this.reasoning.begin(this.segment.id)
          this.emit({ type: 'activity', id: this.segment.id, phase: 'reasoning', at: Date.now() })
        }
      }
      this.segment.text += delta
      if (wanted === 'message') {
        markProvider(this, 'delta')
        this.emit({ type: 'delta', id: this.segment.id, text: delta })
      }
      else this.reasoning.append(this.segment.id, delta)
    } else if (isTool) {
      this.closeSegment()
      const holdMs = detectAntigravityBackgroundHoldMs(update)
      if (holdMs > 0) {
        this.scheduledDuringTurn = true
        this.pendingBackgroundUntil = Math.max(this.pendingBackgroundUntil, Date.now() + holdMs)
      }
      const call = mergeToolCall(this.tools, update)
      if (!call && text(update.toolCallId) && this.tools.size >= 500) {
        this.emit({ type: 'tool', id: 'acp:overflow:' + this.turn, turnId: this.turn, name: 'Tool result', state: 'unknown', detail: 'Concurrent tool limit reached. Some operations could not be tracked.' })
      }
      if (call) {
        this.emit(buildToolEvent(call, this.turn))
        const sub = buildAntigravitySubagentEvent({ sessionId: this.sessionId, update, call, existing: this.subagents.get(call.id) })
        if (sub) { this.subagents.set(call.id, sub.track); this.emit(sub.event) }
        const killed = call.status === 'completed' ? detectAntigravitySubagentKill(update, call.title) : null
        if (killed) this.settleAsyncSubagents('interrupted', killed.all ? undefined : killed.ids)
      }
    } else if (isPlan) {
      this.emit({ type: 'plan', id: `plan:${this.turn}`, turnId: this.turn, steps: parsePlanSteps(list(update.entries)) })
    }
    if (this.reactiveTurn) this.armReactiveSettleTimer()
  }

  /** A message is saved whole when something else starts; a thought is closed the same way. */
  private closeSegment(): void {
    const segment = this.segment
    this.segment = null
    if (!segment) return
    if (segment.kind === 'thought') this.reasoning.complete(segment.id)
    else if (segment.text.trim()) this.emit({ type: 'message', id: segment.id, role: 'assistant', text: segment.text })
  }

  private hostRequest(message: AgentRpcMessage): void {
    const rpc = this.connection?.rpc
    if (message.id === undefined || !rpc) return
    const params = record(message.params)
    const method = message.method ?? ''
    const supported = method === 'session/request_permission' || method === 'session/request_user_input' || method === 'session/ask_question' || method === 'session/questions'
    if (!supported || params.sessionId !== this.sessionId || this.disposed || this.replaying) {
      rpc.rejectRequest(message.id)
      return
    }
    if (!this.busy) this.startReactiveTurn()

    const call = record(params.toolCall)
    const options = parsePermissionOptions(params.options)

    // Strict read-only side chat (OXE-466): auto-decline every approval or question immediately, with zero persistence.
    if (this.options.sideChat) {
      rpc.respond(message.id, buildSideChatDeclineResponse(method, options))
      if (this.reactiveTurn) this.armReactiveSettleTimer()
      return
    }

    const known = this.tools.get(text(call.toolCallId))
    const questions = extractAntigravityQuestions(method, call, params, known?.rawInput)
    if (questions.length) {
      this.closeSegment()
      this.clearReactiveTimer()
      const id = String(message.id)
      const request = buildQuestionRequest(id, method, call, this.turn, questions)
      this.approvals.set(id, { rpcId: message.id, method, kind: 'question', options, request, guarded: false, questions })
      this.emit({ type: 'request', id, request })
      return
    }

    if (method !== 'session/request_permission') {
      rpc.rejectRequest(message.id)
      return
    }

    const kind = text(call.kind) || known?.kind || 'other'
    const id = String(message.id)
    const request = buildApprovalRequest(id, call, kind, options, this.turn, known)
    const verdict = evaluateAntigravityPermission({
      rootPath: this.rootPath,
      access: this.access,
      approvalPolicy: this.approvalPolicy,
      mode: this.mode ?? 'default',
      nativeMode: this.nativeMode,
      kind,
      request,
      options,
      permissions: this.options.permissions,
      sessionRules: this.sessionRules,
      sessionTools: this.sessionTools
    })
    if (verdict.action === 'reject') {
      rpc.respond(message.id, { outcome: verdict.optionId ? { outcome: 'selected', optionId: verdict.optionId } : { outcome: 'cancelled' } })
      if (this.reactiveTurn) this.armReactiveSettleTimer()
      return
    }
    if (verdict.action === 'approve') {
      rpc.respond(message.id, { outcome: { outcome: 'selected', optionId: verdict.optionId } })
      if (this.reactiveTurn) this.armReactiveSettleTimer()
      return
    }

    if (verdict.guarded && request.availableDecisions) {
      request.availableDecisions = request.availableDecisions.filter(decision => decision !== 'acceptForSession')
    }
    this.closeSegment()
    this.clearReactiveTimer()
    this.approvals.set(id, { rpcId: message.id, method, kind: 'approval', options, request, guarded: verdict.guarded })
    this.emit({ type: 'request', id, request })
    this.emit({ type: 'approval', id, title: request.title, detail: request.detail ?? '' })
  }
}
