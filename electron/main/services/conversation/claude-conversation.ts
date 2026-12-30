import { markChat, markProvider } from './chat-timing'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { AgentConversationAdapter, ThreadMcpServerStatus, ConversationProtocolEvidence, ThreadAgentInput, ThreadEvent, ThreadConfiguration, ThreadFileChange, ThreadAttachment, ThreadRequest, ThreadRequestResponse, ThreadContextReport } from '../../../../shared/types/thread'
import type { ConversationTransport } from './codex-conversation'
import { JsonLinesDecoder } from './json-lines'
import { CLAUDE_THREAD_ARGS, claudeRuntimeCatalog } from './claude-command-catalog'
import { threadFailure } from './thread-failure'
import { normalizeClaudeContext } from './thread-context'
import { readClaudeResultCost, stepFromProcessTotal } from './thread-cost'
import { createApiRetryTracker } from './claude-api-retry'
import { describePermissionRequest } from './claude-permission-request'
import { toolResultOutput, toolResultText } from './tool-result-text'
import { ReasoningStream } from './reasoning-stream'

/** How long a cooperative interrupt may take before the process is ended instead. */
const INTERRUPT_GRACE_MS = 2_000
import { requestOutcome } from '../../../../shared/threadRequestOutcome'
import { THREAD_PROMPT_MAX_CHARS } from '../../../../shared/threadLimits'

const DISPOSED = 'Agent connection disposed'

/** A single protocol line: a large file read or an inline image can exceed 1 MiB (Codex allows the same 32 MiB). */
const MAX_PROTOCOL_LINE_BYTES = 32 * 1024 * 1024

type PrintTransport = ConversationTransport & { endInput(): void }
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** Official persistent print+stream-json transport, explicit resume after disconnection. */
export class ClaudeConversationAdapter implements AgentConversationAdapter {
  readonly capabilities: import('../../../../shared/types/thread').ConversationCapabilities = { resume: true, approvals: true, attachments: true, modelSelection: true, questions: true, permissions: false, elicitation: false, queue: false, steering: true, nativeSessions: true, stopTasks: true }
  readonly evidence: ConversationProtocolEvidence = { transport: 'claude-print-stream-json', verified: 'fixture' }
  private context: ({ rootPath: string; nativeSessionId: string | null } & ThreadConfiguration) | null = null
  private approvals = new Map<string, { input: Record<string, unknown>; toolName: string; questions?: Map<string, string>; suggestions?: unknown[]; toolUseId?: string; taskId?: string }>()
  private emit: (event: ThreadEvent) => void = () => {}
  private transport: PrintTransport | null = null
  private modelDiscovery: PrintTransport | null = null
  private initialized: { resolve(): void; reject(error: Error): void } | null = null
  private completed = true
  private lastTurnSucceeded = false
  private answerShown = false
  private authenticationFailed = false
  private authRetryInProgress = false
  private currentTurn: { text: string; skill?: ThreadAgentInput['skill']; attachments: ThreadAttachment[]; reusedTransport: boolean; authRetried: boolean } | null = null
  private diagnostic = ''
  private lastNativeSignalAt = 0
  private selectedModel: string | undefined
  private localPlanId = ''
  private tasks = new Map<string, Extract<ThreadEvent, { type: 'subagent' }>>()
  private toolTasks = new Map<string, Extract<ThreadEvent, { type: 'subagent' }>>()
  private nativeTaskIdMap = new Map<string, string>()
  private nativeToolUseIds = new Set<string>()
  private readonly apiRetries = createApiRetryTracker(() => `claude-retry:${randomUUID()}`)
  /** A protocol interrupt is in flight: the turn's result is an interruption, not a failure. */
  private interruptRequested = false
  private preparing = false
  private generation = 0
  private observedWork = false
  private readonly artifactTools = new Set<string>()
  private readonly artifactLinks = new Set<string>()
  private readonly shownArtifacts = new Set<string>()

  // Only take canonical links returned by the artifact tool. Never send or open an artifact here.
  private collectArtifactLinks(text: string, links: Set<string>): void {
    if (!text.includes('claude.ai/')) return
    const pattern = /(?:^|[\s"'(<])(https:\/\/claude\.ai(?::443)?\/(?:code\/artifact|public\/artifacts|artifacts?)\/[\w-]{1,128}\/?(?:[?#][^\s"'<>()\\]*)?)(?=$|[\s"')>.,!])/g
    for (const match of text.matchAll(pattern)) {
      if (links.size >= 32) break
      if (match[1].length > 2048) continue
      const link = match[1].replace(/[.,!]+$/, '')
      if (/[\u0000-\u001f\u007f]/.test(link)) continue
      links.add(link)
    }
  }
  private interruptWaiter: (() => void) | null = null
  private readonly seenMessages = new Set<string>()
  private streamMessageId = ''
  /** Thinking blocks of the streaming message by content index, and the messages whose thinking streamed. */
  private readonly thinkingBlocks = new Map<number, string>()
  private readonly streamedThinking = new Set<string>()
  private readonly reasoning = new ReasoningStream(event => this.emit(event))
  private disposed = false
  /** `total_cost_usd` of the last `result` of the running process; `result` reports a process total. */
  private processCostUsd = 0
  private busy = false
  private pendingContext = new Map<string, { resolve: (report: ThreadContextReport | null) => void; timer: ReturnType<typeof setTimeout> }>()
  private pendingControl = new Map<string, { resolve: (error: string | null) => void; timer: ReturnType<typeof setTimeout> }>()
  private fileTools = new Map<string, ThreadFileChange[]>()
  private todoTools = new Map<string, Extract<ThreadEvent, { type: 'plan' }>['steps']>()
  private worktreeTools = new Map<string, 'EnterWorktree' | 'ExitWorktree'>()

  /**
   * `fork` (side chat, B1.2): the first launch resumes the session as a copy under `sessionId`, which OXESpace
   * created, so the original is never written; `args` are extra launch flags. Later launches resume the copy.
   */
  constructor(private readonly createTransport: (args: string[], cwd: string) => PrintTransport,
    private readonly fork?: { sessionId: string; args: readonly string[] },
    private readonly settingsCurrent: () => boolean = () => true) {}

  canReuse(): boolean { return this.hasPendingBackground() || this.settingsCurrent() }
  async start(context: { rootPath: string; nativeSessionId: string | null } & ThreadConfiguration, emit: (event: ThreadEvent) => void): Promise<void> {
    if (this.context || this.disposed) throw new Error('Conversation adapter cannot be started twice')
    this.context = { ...context }
    this.emit = emit
  }

  /**
   * Adds a message to the running turn. Claude Code reads stream-json input while it works and applies a
   * message that arrives mid-turn to that same turn (verified live with 2.1.301: one result, both requests
   * answered). A message that lands just after the turn ended starts a native continuation, which the
   * adapter already reports as such.
   */
  async steer(text: string, attachments: ThreadAttachment[] = []): Promise<void> {
    if (!this.context || this.disposed || !this.transport || !this.busy || this.completed) throw new Error('There is no active turn to steer')
    if (!text.trim() || text.length > THREAD_PROMPT_MAX_CHARS) throw new Error('Invalid conversation input')
    const sessionId = this.context.nativeSessionId
    if (!sessionId) throw new Error('The turn has not started yet; try again in a moment')
    const generation = this.generation
    const content = await userContent(text, attachments)
    if (generation !== this.generation || !this.busy || this.disposed || this.interruptRequested) throw Error('Turn ended before steering')
    this.observedWork = true
    this.transport.write(JSON.stringify({ type: 'user', session_id: sessionId, parent_tool_use_id: null, message: { role: 'user', content } }) + '\n')
  }

  async send(text: string, _skill?: ThreadAgentInput['skill'], attachments: ThreadAttachment[] = []): Promise<void> {
    if (!this.context || this.disposed) throw new Error('Conversation is not connected')
    if (this.busy) throw new Error('A conversation turn is already running')
    if (!text.trim() || text.length > THREAD_PROMPT_MAX_CHARS) throw new Error('Invalid conversation input')
    this.busy = true
    const generation = ++this.generation
    this.observedWork = false
    this.fileTools.clear()
    this.artifactTools.clear()
    this.artifactLinks.clear()
    this.shownArtifacts.clear()
    this.todoTools.clear()
    if (text.trim() === '/model') {
      try {
        const discovery = this.modelDiscovery = this.createTransport([...CLAUDE_THREAD_ARGS, '--no-session-persistence'], this.context.rootPath)
        const catalog = await claudeRuntimeCatalog(discovery)
        if (generation !== this.generation || this.disposed) return
        this.emit({ type: 'model-picker', id: randomUUID(), models: catalog.models, selectedModel: this.context.model })
        this.emit({ type: 'completed', status: 'completed' })
      } catch (error) {
        if (generation === this.generation && !this.disposed) throw error
      } finally {
        if (generation === this.generation) {
          const discovery = this.modelDiscovery
          this.modelDiscovery = null
          this.busy = false
          await discovery?.close()
        }
      }
      return
    }
    const sessionId = this.context.nativeSessionId ?? this.fork?.sessionId ?? randomUUID()
    const localPlanId = randomUUID()
    const writable = this.context.access === 'workspace-write' || this.context.access === 'full-access'
    const permissionMode = this.context.mode === 'plan' ? 'plan' : this.context.access === 'full-access' ? 'bypassPermissions'
      : this.context.mode === 'acceptEdits' && this.context.access === 'workspace-write' ? 'acceptEdits' : 'default'
    const settings = !writable
      ? '{"disableAllHooks":true,"disableSkillShellExecution":true}'
      : this.context.hooksEnabled ? undefined : '{"disableAllHooks":true}'
    // Read-only is a restricted tool surface, not a claim of OS sandboxing.
    // Exclude shell, skills, agents and external MCPs that could mutate state.
    // Without --thinking-display the CLI streams thinking blocks with empty text; "summarized" carries the summary.
    // With full access, plan mode must be able to hand over to bypass once the plan is approved
    // (see respondRequest); the CLI refuses that switch unless the session allowed it at launch.
    const runtimeArgs = ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--thinking-display', 'summarized', '--permission-mode', permissionMode, ...(this.context.access === 'full-access' ? ['--allow-dangerously-skip-permissions'] : []), '--permission-prompts', 'host', '--permission-prompt-tool', 'stdio', '--tools', writable ? 'default' : 'Read,Glob,Grep,AskUserQuestion', ...(!writable ? ['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'] : []), ...(settings ? ['--settings', settings] : [])]
    const args = [...runtimeArgs,
      ...(this.context.model ? ['--model', this.context.model] : []),
      ...(this.context.reasoningEffort ? ['--effort', this.context.reasoningEffort] : []),
      ...(this.context.nativeSessionId ? ['--resume', sessionId] : ['--session-id', sessionId]),
      ...(this.fork && this.context.nativeSessionId && sessionId !== this.fork.sessionId ? ['--fork-session', '--session-id', this.fork.sessionId] : []),
      ...(this.fork?.args ?? [])]
    this.completed = false
    this.lastTurnSucceeded = false
    this.answerShown = false
    this.authenticationFailed = false
    this.diagnostic = ''
    this.streamMessageId = ''
    this.thinkingBlocks.clear()
    this.streamedThinking.clear()
    this.reasoning.clear()
    this.localPlanId = localPlanId
    this.selectedModel = text.trim().match(/^\/model\s+([a-z0-9][a-z0-9._:/\[\]-]*)$/i)?.[1]
    const reusedTransport = Boolean(this.transport)
    const authRetried = this.authRetryInProgress
    this.authRetryInProgress = false
    this.preparing = true
    this.currentTurn = { text, skill: _skill, attachments: [...attachments], reusedTransport, authRetried }
    try {
      const fresh = !this.transport
      if (fresh) {
        this.processCostUsd = 0
        this.capabilities.artifacts = undefined
        this.capabilities.sessionCommands = undefined
        this.capabilities.commandRevision = undefined
      }
      const transport = this.transport ??= this.createTransport(args, this.context.rootPath)
      if (fresh) {
      const decoder = new JsonLinesDecoder(value => this.receive(value, transport), MAX_PROTOCOL_LINE_BYTES)
      transport.onData(chunk => {
        if (this.disposed || this.transport !== transport) return
        if (Date.now() - this.lastNativeSignalAt >= 2_000) {
          this.lastNativeSignalAt = Date.now()
          this.emit({ type: 'native-signal', at: this.lastNativeSignalAt })
        }
        try { decoder.push(chunk) } catch { this.diagnostic = 'Invalid agent protocol stream'; this.finish('failed'); void transport.close() }
      })
      transport.onClose(() => {
        if (this.transport !== transport) return
        this.initialized?.reject(Error('Agent connection closed during initialization'))
        this.endBackgroundPrompts()
        if (!this.completed && !this.disposed) {
          try { decoder.finish() } catch { /* incomplete stream */ }
          if (!this.completed) { this.diagnostic ||= 'Agent connection closed before the turn completed'; this.finish('failed') }
        }
        if (this.transport === transport) this.transport = null
        this.endRunningTasks()
        if (!this.disposed) this.emit({ type: 'connection-closed', at: Date.now() })
      })
      }
      if (fresh) markChat('initializing')
      if (fresh) await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { this.initialized?.reject(Error('Agent initialization timed out')); void transport.close() }, 30_000)
        this.initialized = {
          resolve: () => { clearTimeout(timer); this.initialized = null; resolve() },
          reject: error => { clearTimeout(timer); this.initialized = null; reject(error) }
        }
        try { transport.write(JSON.stringify({ type: 'control_request', request_id: 'initialize', request: { subtype: 'initialize', hooks: {} } }) + '\n') }
        catch (error) { this.initialized.reject(error instanceof Error ? error : Error('Agent initialization failed')) }
      })
      if (this.disposed || this.transport !== transport) throw Error('Agent connection ended before input could be sent')
      if (fresh) markChat('initialized')
      const content = await userContent(text, attachments)
      if (generation !== this.generation || !this.busy || this.disposed || this.transport !== transport) return
      this.preparing = false
      markProvider(this, 'turnRequest')
      transport.write(JSON.stringify({ type: 'user', session_id: this.context.nativeSessionId ?? sessionId, parent_tool_use_id: null, message: { role: 'user', content } }) + '\n')
    } catch (error) {
      if (generation !== this.generation) return
      this.preparing = false
      this.diagnostic = error instanceof Error ? error.message : this.diagnostic
      this.finish('failed')
      throw error
    }
  }

  /** Idle-only: a control request during a turn would race the stream, so it reports nothing instead. */
  contextUsage(): Promise<ThreadContextReport | null> {
    const transport = this.transport
    if (!transport || this.disposed || this.busy || this.initialized) return Promise.resolve(null)
    const requestId = `context:${randomUUID()}`
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.pendingContext.delete(requestId); resolve(null) }, 5_000)
      this.pendingContext.set(requestId, { resolve, timer })
      try { transport.write(JSON.stringify({ type: 'control_request', request_id: requestId, request: { subtype: 'get_context_usage' } }) + '\n') }
      catch { clearTimeout(timer); this.pendingContext.delete(requestId); resolve(null) }
    })
  }

  /**
   * Stops one background task with the CLI's own `stop_task` control request and
   * waits for its answer. The task's terminal state still arrives through the
   * normal task events; this only reports whether the CLI accepted the request.
   */
  stopTask(taskId: string): Promise<void> {
    const transport = this.transport
    if (!transport || this.disposed) return Promise.reject(Error('The provider session is not connected'))
    if (!/^[\w.:-]{1,200}$/.test(taskId)) return Promise.reject(Error('Invalid task identifier'))
    const requestId = `stop-task:${randomUUID()}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pendingControl.delete(requestId); reject(Error('The provider did not confirm the stop request')) }, 5_000)
      this.pendingControl.set(requestId, { timer, resolve: error => {
        if (error === DISPOSED) { reject(Error(error)); return }
        if (error) {
          if (/^no such task\b/i.test(error)) this.markTaskUnknown(taskId)
          else { reject(Error('The provider refused the stop request')); return }
        }
        resolve()
      } })
      try { transport.write(JSON.stringify({ type: 'control_request', request_id: requestId, request: { subtype: 'stop_task', task_id: taskId } }) + '\n') }
      catch (error) { clearTimeout(timer); this.pendingControl.delete(requestId); reject(error instanceof Error ? error : Error(String(error))) }
    })
  }

  private settleControl(requestId: string, error: string | null): boolean {
    const pending = this.pendingControl.get(requestId)
    if (!pending) return false
    clearTimeout(pending.timer)
    this.pendingControl.delete(requestId)
    pending.resolve(error)
    return true
  }

  private settleContext(requestId: string, report: ThreadContextReport | null): boolean {
    const pending = this.pendingContext.get(requestId)
    if (!pending) return false
    clearTimeout(pending.timer)
    this.pendingContext.delete(requestId)
    pending.resolve(report)
    return true
  }

  private finish(requested: 'completed' | 'failed' | 'interrupted'): void {
      if (this.completed || this.disposed) return
      // The CLI reports a cooperative interrupt as an errored result; the person asked for it.
      const status = this.interruptRequested ? 'interrupted' : requested
      this.preparing = false
      if (status === 'completed') {
        for (const link of this.artifactLinks) {
          if (!this.shownArtifacts.has(link)) this.emit({ type: 'message', id: randomUUID(), role: 'assistant', text: link })
        }
      }
      this.lastTurnSucceeded = status === 'completed'
      this.interruptRequested = false
      this.completed = true
      this.apiRetries.reset()
      this.interruptWaiter?.()
      this.busy = false
      this.currentTurn = null
      this.authRetryInProgress = false
      // A background agent's prompt outlives the turn: its agent still runs and waits for the person (OXE-585).
      for (const [requestId, pending] of this.approvals) if (!pending.taskId) this.approvals.delete(requestId)
      if (status === 'completed' && this.selectedModel) {
        this.context!.model = this.selectedModel
        this.emit({ type: 'configuration', model: this.selectedModel })
      }
      this.reasoning.completeAll()
      const authFailed = status === 'failed' && this.authenticationFailed
      if (authFailed && this.transport) {
        // Recycle the CLI process after an auth failure so a subsequent Try again / Reconnect reads fresh OAuth credentials from disk.
        const stale = this.transport
        this.transport = null
        void stale.close()
      }
      const failure = status === 'failed' ? threadFailure({ message: this.diagnostic, ...(this.authenticationFailed ? { codexErrorInfo: 'authentication_failed' } : {}) }) : undefined
      this.emit({ type: 'completed', status, ...(failure ? { error: failure.message, errorCode: failure.code, failure } : {}) })
    }

  private receive(value: unknown, transport: PrintTransport): void {
        const event = record(value)
        if (event.type === 'control_response' && record(event.response).request_id === 'initialize') {
          const response = record(event.response)
          if (response.subtype === 'error') this.initialized?.reject(Error(typeof response.error === 'string' ? response.error : 'Agent initialization failed'))
          else {
            const init = record(response.response)
            if (Array.isArray(init.commands)) {
              this.capabilities.sessionCommands = init.commands.slice(0, 512)
                .map(command => record(command).name).filter((name): name is string => typeof name === 'string' && /^[a-z0-9][a-z0-9_:-]{0,99}$/i.test(name))
              this.capabilities.commandRevision = randomUUID()
            }
            this.initialized?.resolve()
          }
          return
        }
        if (event.type === 'control_response') {
          const response = record(event.response)
          if (typeof response.request_id === 'string' && this.settleContext(response.request_id, response.subtype === 'success' ? normalizeClaudeContext(response.response) : null)) return
          if (typeof response.request_id === 'string' && this.settleControl(response.request_id, response.subtype === 'success' ? null : typeof response.error === 'string' ? response.error.slice(0, 500) : 'The provider refused the request')) return
        }
        if (typeof event.uuid === 'string') {
          if (this.seenMessages.has(event.uuid)) return
          this.seenMessages.add(event.uuid)
          if (this.seenMessages.size > 4096) this.seenMessages.delete(this.seenMessages.values().next().value!)
        }
        // A tool, a permission or even a partial reply proves that this request may have had effects.
    if (this.busy && (['user', 'stream_event', 'control_request'].includes(String(event.type)) ||
      (event.type === 'assistant' && event.error !== 'authentication_failed' &&
        Array.isArray(record(event.message).content) && (record(event.message).content as unknown[]).some(block => record(block).type !== 'text')) ||
      (event.type === 'system' && String(event.subtype).startsWith('task_')))) this.observedWork = true
    // A provider retry is not a failure; it is one line revised per attempt.
        const retry = this.apiRetries.observe(event)
        if (retry) {
          this.emit({ type: 'activity', id: retry.id, phase: 'connecting', at: Date.now(), summary: retry.summary })
          return
        }
        if (event.type === 'system' && ['task_started', 'task_progress', 'task_notification', 'task_updated'].includes(String(event.subtype)) && typeof event.task_id === 'string') {
          const patch = event.subtype === 'task_updated' ? record(event.patch) : {}
          const nativeStatus = patch.status ?? event.status
          if (typeof event.tool_use_id === 'string' && event.tool_use_id) {
            this.nativeToolUseIds.add(event.tool_use_id)
            const toolTask = this.toolTasks.get(event.tool_use_id)
            if (toolTask) {
              this.nativeTaskIdMap.set(event.task_id, toolTask.id)
              this.tasks.set(toolTask.id, toolTask)
              this.toolTasks.delete(event.tool_use_id)
            }
          }
          const id = this.nativeTaskIdMap.get(event.task_id) ?? `claude-task:${this.context!.nativeSessionId}:${event.task_id}`
          const previous = this.tasks.get(id)
          const terminal = event.subtype === 'task_notification' || ['completed', 'failed', 'stopped', 'killed'].includes(String(nativeStatus))
          // A delayed progress event must not resurrect a finished task, though unknown can recover (HML-709-2).
          if (!terminal && previous && previous.state !== 'running' && previous.state !== 'unknown') return
          const status = nativeStatus === 'completed' ? 'completed' : nativeStatus === 'failed' ? 'failed' : ['stopped', 'killed'].includes(String(nativeStatus)) ? 'interrupted' : 'unknown'
          const state = terminal ? status : 'running'
          const rawDescription = typeof event.description === 'string' ? event.description.trim().slice(0, 2000) : ''
          // Preserve the task's original title across `task_progress` updates so the row never freezes on
          // "Running ..." after completion and `withoutSpawnEcho` stays matched to the spawning Agent tool.
          const description = event.subtype === 'task_progress'
            ? (previous?.prompt || rawDescription || undefined)
            : (event.subtype === 'task_started' ? (rawDescription || previous?.prompt) : (previous?.prompt || rawDescription || undefined))
          // A finished task's own result (2.1.3xx: `result.content`) is its answer; `summary` may only repeat its description.
          const result = event.subtype === 'task_notification' && Array.isArray(record(event.result).content) ? toolResultText(record(event.result).content, 12000).trim() : ''
          const message = result || (typeof event.summary === 'string' && event.summary ? event.summary.slice(0, 12000) : previous?.agents[0]?.message)
          const now = Date.now()
          const task: Extract<ThreadEvent, { type: 'subagent' }> = { type: 'subagent', id, action: typeof event.task_type === 'string' && /bash|shell/i.test(event.task_type) ? 'Background command' : previous?.action ?? 'Background agent', state,
            receiverThreadIds: [event.task_id], agents: [{ threadId: event.task_id, status: state, ...(message ? { message } : {}) }], prompt: description,
            startedAt: previous?.startedAt ?? now, signalAt: now, ...(terminal ? { completedAt: now } : {}) }
          this.tasks.set(id, task)
          if (this.tasks.size > 512) {
            const settled = [...this.tasks].find(([key, value]) => key !== id && value.state !== 'running')
            if (settled) this.tasks.delete(settled[0])
          }
          this.emit(task)
          return
        }
        // Child output (including tool_result `user` frames) is owned by its task, not the parent conversation turn.
        if (typeof event.parent_tool_use_id === 'string' && ['assistant', 'user', 'stream_event', 'result'].includes(String(event.type))) return
        if (event.type === 'control_cancel_request' && typeof event.request_id === 'string') {
          if (this.approvals.delete(event.request_id)) this.emit({ type: 'request-resolved', id: event.request_id, state: 'cancelled', resolution: 'unknown', resolvedAt: Date.now() })
          return
        }
        if (this.completed && (event.type === 'assistant' || event.type === 'stream_event')) {
          // Native task notifications can trigger a provider-owned follow-up.
          this.artifactTools.clear()
          this.artifactLinks.clear()
          this.shownArtifacts.clear()
          this.completed = false
          this.busy = true
          this.answerShown = false
          this.authenticationFailed = false
          this.diagnostic = ''
          this.selectedModel = undefined
          this.localPlanId = randomUUID()
          this.emit({ type: 'continuation-started', id: this.localPlanId, at: Date.now() })
        }
        if (event.type === 'control_request' && typeof event.request_id === 'string') {
          const request = record(event.request)
          if (request.subtype === 'can_use_tool') {
            const input = record(request.input), toolName = String(request.tool_name || 'tool')
            const permission = describePermissionRequest(request, toolName, input)
            // A subagent's prompt names its agent, which is also its task id: it belongs to that background task, not to the turn.
            const taskId = typeof request.agent_id === 'string' && /^[\w.:-]{1,200}$/.test(request.agent_id) ? request.agent_id : undefined
            this.approvals.set(event.request_id, { input, toolName, suggestions: permission.suggestions, toolUseId: permission.toolUseId, ...(taskId ? { taskId } : {}) })
            if (toolName === 'AskUserQuestion') {
              const nativeQuestions = new Map<string, string>()
              const questions = (Array.isArray(input.questions) ? input.questions : []).slice(0, 20).map(value => {
                const question = record(value)
                const id = typeof question.id === 'string' ? question.id : randomUUID()
                if (typeof question.question === 'string') nativeQuestions.set(id, question.question)
                return { id, header: typeof question.header === 'string' ? question.header.slice(0, 80) : undefined,
                  question: typeof question.question === 'string' ? question.question.slice(0, 2000) : '', multiple: question.multiSelect === true,
                  options: (Array.isArray(question.options) ? question.options : []).slice(0, 20).map(value => ({ value: String(record(value).label || ''), label: String(record(value).label || '').slice(0, 200), description: String(record(value).description || '').slice(0, 500) })) }
              }).filter(question => question.question)
              this.approvals.set(event.request_id, { input, toolName, questions: nativeQuestions, ...(taskId ? { taskId } : {}) })
              this.emit({ type: 'request', id: event.request_id, request: { id: event.request_id, nativeId: event.request_id, nativeMethod: 'can_use_tool:AskUserQuestion', kind: 'question', title: 'Claude needs your input', generation: 0, createdAt: Date.now(), state: 'pending', questions, ...(taskId ? { taskId } : {}) } })
            } else {
              // The command and target files let OXESpace's permission rules answer the prompt.
              const command = toolName === 'Bash' && typeof input.command === 'string' ? input.command.slice(0, 12000) : undefined
              const paths = [input.file_path, input.notebook_path].filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 4096)
              this.emit({ type: 'request', id: event.request_id, request: { id: event.request_id, nativeId: event.request_id, nativeMethod: `can_use_tool:${toolName}`, kind: 'approval', title: permission.title, detail: permission.detail, generation: 0, createdAt: Date.now(), state: 'pending', availableDecisions: permission.decisions, toolName, ...(taskId ? { taskId } : {}), ...(toolName === 'ExitPlanMode' ? { planModes: planModesFor(this.context?.access) } : {}), ...(command ? { command } : {}), ...(paths.length ? { paths } : {}) } })
              this.emit({ type: 'approval', id: event.request_id, title: permission.title, detail: permission.detail })
            }
          } else transport.write(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: event.request_id, error: 'Unsupported host request' } }) + '\n')
        } else if (event.type === 'system' && event.subtype === 'init' && typeof event.session_id === 'string') {
          const providerVersion = typeof event.claude_code_version === 'string' ? event.claude_code_version : typeof event.version === 'string' ? event.version : ''
          if (providerVersion) this.evidence.providerVersion = providerVersion.slice(0, 120)
          if (Array.isArray(event.tools)) this.capabilities.artifacts = event.tools.some(name => typeof name === 'string' && /^(?:Artifact$|mcp__claude-artifacts__)/i.test(name))
          this.evidence.protocolVersion = 'stream-json'
          this.evidence.verified = 'native'
          this.context!.nativeSessionId = event.session_id
          // The init message names the model the process really started with, whatever "default" resolved to.
          const sessionModel = typeof event.model === 'string' && /^[a-z0-9][a-z0-9._:/\[\]-]{0,119}$/i.test(event.model) ? event.model : undefined
          this.emit({ type: 'session', nativeSessionId: event.session_id, ...(Array.isArray(event.mcp_servers) ? { mcpServers: mcpServerStatuses(event.mcp_servers) } : {}), ...(sessionModel ? { model: sessionModel } : {}) })
          if (typeof event.cwd === 'string') this.emit({ type: 'location', cwd: event.cwd })
        } else if (event.type === 'stream_event') {
          const streamed = record(event.event)
          if (streamed.type === 'message_start') {
            this.streamMessageId = typeof record(streamed.message).id === 'string' ? String(record(streamed.message).id) : randomUUID()
            this.thinkingBlocks.clear()
          }
          const index = typeof streamed.index === 'number' ? streamed.index : 0
          if (streamed.type === 'content_block_start' && record(streamed.content_block).type === 'thinking') {
            if (!this.streamMessageId) this.streamMessageId = randomUUID()
            const id = `thinking:${this.streamMessageId}:${index}`
            this.thinkingBlocks.set(index, id)
            this.streamedThinking.add(this.streamMessageId)
            this.reasoning.begin(id)
          }
          if (streamed.type === 'content_block_delta' && record(streamed.delta).type === 'thinking_delta' && typeof record(streamed.delta).thinking === 'string') {
            const id = this.thinkingBlocks.get(index)
            if (id) this.reasoning.append(id, String(record(streamed.delta).thinking))
          }
          if (streamed.type === 'content_block_stop' && this.thinkingBlocks.has(index)) {
            this.reasoning.complete(this.thinkingBlocks.get(index)!)
            this.thinkingBlocks.delete(index)
          }
          if (streamed.type === 'content_block_delta' && record(streamed.delta).type === 'text_delta' && typeof record(streamed.delta).text === 'string') {
            if (!this.streamMessageId) this.streamMessageId = randomUUID()
            markProvider(this, 'delta')
            this.emit({ type: 'delta', id: this.streamMessageId, text: String(record(streamed.delta).text) })
          }
          if (streamed.type === 'content_block_start') {
            const block = record(streamed.content_block)
            if (block.type === 'thinking' || block.type === 'text') this.emit({ type: 'activity', id: `claude:${this.localPlanId}:${block.type}`, phase: block.type === 'thinking' ? 'reasoning' : 'responding', at: Date.now() })
          }
        } else if (event.type === 'assistant') {
          const content = record(event.message).content
          if (!Array.isArray(content)) return
          const answer = content.filter(block => record(block).type === 'text').map(block => record(block).text).filter(value => typeof value === 'string').join('\n')
          if (event.error === 'authentication_failed' || /^Failed to authenticate:|^OAuth token (?:has expired|revoked)/i.test(answer)) {
            this.authenticationFailed = true
            this.diagnostic = answer
            return
          }
          // Without partial messages the thinking arrives only here, whole.
          const messageId = typeof record(event.message).id === 'string' ? record(event.message).id as string : ''
          if (messageId && !this.streamedThinking.has(messageId)) content.map(record).forEach((block, position) => {
            if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) this.reasoning.complete(`thinking:${messageId}:${position}`, block.thinking)
          })
          if (answer) this.collectArtifactLinks(answer, this.shownArtifacts)
          if (answer) { this.answerShown = true; this.emit({ type: 'message', id: typeof record(event.message).id === 'string' ? record(event.message).id as string : randomUUID(), role: 'assistant', text: answer }) }
          for (const block of content.map(record)) {
            if (block.type === 'tool_use' && typeof block.id === 'string') {
              const input = record(block.input), path = typeof input.file_path === 'string' ? input.file_path : ''
              if (typeof block.name === 'string' && /^(?:Artifact$|mcp__claude-artifacts__)/i.test(block.name)) this.artifactTools.add(block.id)
              if (block.name === 'TodoWrite' && Array.isArray(input.todos)) this.todoTools.set(block.id, input.todos.slice(0, 100).map(value => {
                const todo = record(value)
                return { ...(typeof todo.id === 'string' && todo.id ? { id: todo.id } : {}), label: typeof todo.content === 'string' ? todo.content.slice(0, 2000) : '', status: todo.status === 'failed' || todo.status === 'blocked' || todo.status === 'skipped' ? todo.status as 'failed' | 'blocked' | 'skipped' : todo.status === 'completed' ? 'completed' as const : todo.status === 'in_progress' ? 'inProgress' as const : 'pending' as const }
              }).filter(todo => Boolean(todo.label)))
              if (block.name === 'EnterWorktree' || block.name === 'ExitWorktree') this.worktreeTools.set(block.id, block.name)
              const files: ThreadFileChange[] = path && ['Edit', 'Write', 'MultiEdit'].includes(String(block.name)) ? [{ path, kind: 'update', source: 'tool-input', authorship: 'indeterminate', state: 'running', patch: JSON.stringify(input, null, 2) }] : []
              if (files.length) this.fileTools.set(block.id, files)
              this.emit({ type: 'tool', id: block.id, name: typeof block.name === 'string' ? block.name : 'Tool', state: 'running', detail: JSON.stringify(block.input ?? {}, null, 2).slice(0, 12000), startedAt: Date.now(), ...(files.length ? { files } : {}) })
              const isAgentTool = block.name === 'Agent' || block.name === 'Task'
              const isBackgroundBash = block.name === 'Bash' && input.run_in_background === true
              if ((isAgentTool || isBackgroundBash) && !this.nativeToolUseIds.has(block.id)) {
                const now = Date.now()
                const promptText = (typeof input.description === 'string' && input.description.trim()
                  ? input.description
                  : isBackgroundBash && typeof input.command === 'string'
                    ? input.command
                    : typeof input.prompt === 'string'
                      ? input.prompt
                      : '').trim().slice(0, 2000) || undefined
                const toolTask: Extract<ThreadEvent, { type: 'subagent' }> = {
                  type: 'subagent',
                  id: `claude-tool:${this.context!.nativeSessionId || 'session'}:${block.id}`,
                  action: isBackgroundBash ? 'Background command' : 'Background agent',
                  state: 'running',
                  receiverThreadIds: [block.id],
                  agents: [{ threadId: block.id, status: 'running' }],
                  ...(promptText ? { prompt: promptText } : {}),
                  startedAt: now,
                  signalAt: now
                }
                this.toolTasks.set(block.id, toolTask)
                this.emit(toolTask)
              }
            }
          }
        } else if (event.type === 'user') {
          const content = record(event.message).content
          if (Array.isArray(content)) for (const block of content.map(record)) {
            if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
              const files = this.fileTools.get(block.tool_use_id)?.map(file => ({ ...file, state: block.is_error ? 'failed' as const : 'completed' as const }))
              const result = toolResultOutput(block.content)
              if (this.artifactTools.delete(block.tool_use_id) && !block.is_error) this.collectArtifactLinks(result.text, this.artifactLinks)
              this.emit({ type: 'tool', id: block.tool_use_id, name: 'Tool result', state: block.is_error ? 'failed' : 'completed', detail: '', output: result.text, ...(result.truncated ? { outputTruncated: true } : {}), completedAt: Date.now(), ...(files ? { files } : {}) })
              this.fileTools.delete(block.tool_use_id)
              const toolTask = this.toolTasks.get(block.tool_use_id)
              if (toolTask && !this.nativeToolUseIds.has(block.tool_use_id)) {
                const now = Date.now()
                const nextState = block.is_error ? 'failed' as const : 'completed' as const
                const message = result.text.trim().slice(0, 12_000) || undefined
                const finished: Extract<ThreadEvent, { type: 'subagent' }> = {
                  ...toolTask,
                  state: nextState,
                  agents: [{ threadId: block.tool_use_id, status: nextState, ...(message ? { message } : {}) }],
                  signalAt: now,
                  completedAt: now
                }
                this.toolTasks.delete(block.tool_use_id)
                this.emit(finished)
              }
              // Claude's own worktree tools move the session; the orchestrator checks the reported directory.
              const worktreeTool = this.worktreeTools.get(block.tool_use_id)
              this.worktreeTools.delete(block.tool_use_id)
              if (worktreeTool && !block.is_error) {
                const cwd = worktreeTool === 'ExitWorktree' ? this.context!.rootPath : enteredWorktreePath(toolResultText(block.content))
                if (cwd) this.emit({ type: 'location', cwd })
              }
              const steps = this.todoTools.get(block.tool_use_id)
              if (steps && !block.is_error) this.emit({ type: 'plan', id: `plan:${this.localPlanId}`, steps })
              this.todoTools.delete(block.tool_use_id)
            }
          }
        } else if (event.type === 'result') {
          this.diagnostic = [typeof event.result === 'string' && (event.is_error || this.authenticationFailed) ? event.result : '', ...(Array.isArray(event.errors) ? event.errors.filter(value => typeof value === 'string').slice(0, 10) : [])].filter(Boolean).join('\n').slice(0, 12000) || this.diagnostic
          if (typeof event.result === 'string' && /^Failed to authenticate:|^OAuth token (?:has expired|revoked)|^Not logged in/i.test(event.result)) this.authenticationFailed = true
          if (typeof event.session_id === 'string' && event.session_id !== this.context!.nativeSessionId) {
            this.context!.nativeSessionId = event.session_id
            this.emit({ type: 'session', nativeSessionId: event.session_id })
          }
          // A long-lived Claude CLI process holds its in-memory OAuth token and can fail with
          // "OAuth session expired and could not be refreshed" after another process rotated the
          // single-use refresh token on disk. Recycle once onto a fresh `--resume` process before failing.
          if (this.authenticationFailed && this.currentTurn?.reusedTransport && !this.currentTurn.authRetried && !this.observedWork && !this.answerShown && !this.interruptRequested && !this.disposed) {
            const turn = this.currentTurn
            this.currentTurn = null
            this.transport = null
            this.authenticationFailed = false
            this.diagnostic = ''
            this.completed = true
            this.busy = false
            this.authRetryInProgress = true
            void transport.close()
            void this.send(turn.text, turn.skill, turn.attachments).catch(() => { /* send() already finished with failure */ })
            return
          }
          if (!this.answerShown && !this.authenticationFailed && !event.is_error && typeof event.result === 'string' && event.result) {
            this.collectArtifactLinks(event.result.slice(0, 65536), this.shownArtifacts)
            this.emit({ type: 'message', id: randomUUID(), role: 'assistant', text: event.result.slice(0, 65536) })
          }
          const turnCost = readClaudeResultCost(event)
          if (turnCost) {
            if (turnCost.usd !== undefined) {
              const step = stepFromProcessTotal(this.processCostUsd, turnCost.usd)
              this.processCostUsd = step.total
              turnCost.usd = step.turnUsd
            }
            this.emit({ type: 'turn-cost', ...turnCost })
          }
          this.finish(this.authenticationFailed || event.is_error === true || event.subtype !== 'success' ? 'failed' : 'completed')
        }
  }

  /**
   * Asks the CLI to stop the turn itself. Unlike killing the process this keeps
   * the session, its background tasks and the native turn intact. Resolves true
   * only when the turn actually ended; any doubt falls back to the kill path.
   */
  private requestProtocolInterrupt(transport: ConversationTransport): Promise<boolean> {
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.interruptWaiter = null; resolve(false) }, INTERRUPT_GRACE_MS)
      this.interruptWaiter = () => { clearTimeout(timer); this.interruptWaiter = null; resolve(true) }
      this.interruptRequested = true
      try { transport.write(JSON.stringify({ type: 'control_request', request_id: `interrupt:${randomUUID()}`, request: { subtype: 'interrupt', cancel_queued: true } }) + '\n') }
      catch { clearTimeout(timer); this.interruptWaiter = null; resolve(false) }
    })
  }

  async interrupt(): Promise<void> {
    if (this.modelDiscovery) {
      const discovery = this.modelDiscovery
      this.modelDiscovery = null
      this.generation++
      this.busy = false
      this.emit({ type: 'completed', status: 'interrupted' })
      await discovery.close()
      return
    }
    if (!this.transport) return
    const transport = this.transport
    this.generation++
    if (this.preparing) {
      this.preparing = false
      const starting = this.initialized
      starting?.reject(Error('Agent initialization cancelled'))
      if (starting) this.transport = null
      this.finish('interrupted')
      if (starting) await transport.close()
      return
    }
    if (this.busy && !this.completed && !this.disposed) {
      if (await this.requestProtocolInterrupt(transport)) return
      this.interruptRequested = false
    }
    this.initialized?.reject(Error('Agent initialization cancelled'))
    // Windows process-tree termination can truncate the native turn. Preserve
    // the native ID and explicitly label local state interrupted, never success.
    this.busy = false
    this.currentTurn = null
    this.authRetryInProgress = false
    this.transport = null
    this.endBackgroundPrompts()
    this.approvals.clear()
    this.completed = true
    this.endRunningTasks()
    this.emit({ type: 'completed', status: 'interrupted' })
    await transport.close()
  }
  async configure(configuration: ThreadConfiguration): Promise<void> {
    if (!this.context || this.busy || this.disposed) throw Error('Finish the active turn before applying configuration')
    if (this.hasPendingBackground()) throw Error('Finish or stop background work before changing this session configuration.')
    // Reapplying settings after a successful turn needs only the confirmation below.
    // Compare every supplied key so new settings also invalidate the process by default.
    const context = this.context
    const keys = Object.keys(configuration) as (keyof ThreadConfiguration)[]
    // A side chat must restart on configure and resume its own fork with its restricted launch arguments.
    if (this.fork || !this.lastTurnSucceeded || keys.some(key => configuration[key] !== context[key])) {
      const transport = this.transport
      this.transport = null
      await transport?.close()
      this.context = { ...context, ...configuration }
    }
    this.emit({ type: 'configuration', model: this.context.model, reasoningEffort: this.context.reasoningEffort, access: this.context.access ?? 'read-only', networkAccess: this.context.networkAccess ?? false, approvalPolicy: this.context.approvalPolicy ?? 'on-request', hooksEnabled: this.context.hooksEnabled ?? false, confirmed: true })
  }
  async approve(requestId: string, decision: 'accept' | 'decline'): Promise<void> {
    await this.respondRequest(requestId, { decision })
  }
  async respondRequest(requestId: string, response: ThreadRequestResponse): Promise<void> {
    const pending = this.approvals.get(requestId)
    if (!pending || !this.transport) throw Error('Request is no longer pending')
    const answers = Object.entries(response.answers ?? {}).map(([id, values]) => {
      const question = pending.questions?.get(id)
      if (!question) throw Error('Unknown question. Reopen the active request.')
      // AskUserQuestion takes one string per question: the chosen labels, or the person's own text, joined like the CLI does.
      return [question, values.map(value => value.trim()).filter(Boolean).join(', ')]
    })
    if (pending.questions && response.answers && [...pending.questions.keys()].some(id => !response.answers![id]?.some(value => value.trim()))) throw Error('Answer every question before sending.')
    const updatedInput = pending.toolName === 'AskUserQuestion'
      ? { ...pending.input, answers: Object.fromEntries(answers) }
      : response.updatedInput
        ? { ...pending.input, ...response.updatedInput }
        : pending.input
    const accept = response.decision ? ['accept', 'acceptForSession'].includes(response.decision) : Boolean(response.answers)
    // OXE-530: how an approved plan runs. Accepting edits is the CLI's acceptEdits mode, only with workspace access (as
    // configure allows it); otherwise the plan is refused here, still pending, rather than run in another mode.
    const planMode = accept && pending.toolName === 'ExitPlanMode' ? response.planMode : undefined
    if (planMode === 'acceptEdits' && this.context?.access !== 'workspace-write') throw Error('Accepting edits needs workspace access in this conversation')
    // An approved plan leaves plan mode for the CLI's default mode, which asks before every
    // command. With full access the conversation goes back to bypass, as it was before planning.
    const afterPlan = pending.toolName === 'ExitPlanMode' && this.context?.access === 'full-access'
      ? [{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }]
      : planMode === 'acceptEdits' ? [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] : []
    const updatedPermissions = [...(!response.updatedInput && response.decision === 'acceptForSession' ? pending.suggestions ?? [] : []), ...afterPlan]
    this.transport.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response: accept ? { behavior: 'allow', updatedInput, ...(updatedPermissions.length ? { updatedPermissions } : {}), ...(pending.toolUseId ? { toolUseID: pending.toolUseId } : {}) } : { behavior: 'deny', message: response.reason?.slice(0, 8000) || (response.decision === 'cancel' ? 'Cancelled by the user' : 'Declined by the user') } } }) + '\n')
    this.approvals.delete(requestId)
    // The CLI left plan mode when the plan was approved. The conversation says so too: the switch stayed on Plan
    // while the agent edited files, and a later process would have started in plan mode again (CHAT-9).
    if (accept && pending.toolName === 'ExitPlanMode' && this.context?.mode === 'plan') {
      const next = planMode === 'acceptEdits' ? 'acceptEdits' : 'default'
      this.context = { ...this.context, mode: next }
      this.emit({ type: 'configuration', mode: next, confirmed: true })
    }
    this.emit({ type: 'request-resolved', id: requestId, ...requestOutcome(pending.toolName === 'AskUserQuestion' ? 'question' : 'approval', response), resolvedAt: Date.now() })
    this.emit({ type: 'approval-resolved', id: requestId })
  }
  /** The CLI can own work after result, even after its event leaves the loaded timeline. */
  hasPendingBackground(): boolean {
    if (this.disposed) return false
    if (this.toolTasks.size) return true
    for (const task of this.tasks.values()) if (task.state === 'running') return true
    return false
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.generation++
    const discovery = this.modelDiscovery
    this.modelDiscovery = null
    this.initialized?.reject(Error('Agent connection disposed'))
    for (const requestId of [...this.pendingContext.keys()]) this.settleContext(requestId, null)
    for (const requestId of [...this.pendingControl.keys()]) this.settleControl(requestId, DISPOSED)
    this.busy = false
    this.currentTurn = null
    this.authRetryInProgress = false
    this.approvals.clear()
    await Promise.all([discovery?.close(), this.transport?.close()])
    this.transport = null
  }

  private markTaskUnknown(taskId: string): void {
    for (const [id, task] of this.tasks) if (task.state === 'running' && task.receiverThreadIds.includes(taskId)) {
      const now = Date.now()
      const unknown = { ...task, state: 'unknown' as const, completedAt: now, signalAt: now, agents: task.agents.map(agent => ({ ...agent, status: 'unknown' as const })) }
      this.tasks.set(id, unknown)
      this.emit(unknown)
    }
  }

  /**
   * The CLI process ended: its background tasks ended with it (the CLI itself calls them orphaned on resume), so
   * none may keep its spinner, timer or Stop button. A task that already reported its end keeps that state.
   */
  private endRunningTasks(): void {
    for (const [id, task] of this.tasks) if (task.state === 'running') {
      const now = Date.now()
      const ended = { ...task, state: 'interrupted' as const, completedAt: now, signalAt: now,
        agents: task.agents.map(agent => ({ ...agent, status: 'interrupted' as const, message: agent.message || 'Ended with the agent process before it reported a result.' })) }
      this.tasks.set(id, ended)
      this.emit(ended)
    }
    for (const [toolUseId, task] of [...this.toolTasks]) if (task.state === 'running') {
      const now = Date.now()
      const ended = { ...task, state: 'interrupted' as const, completedAt: now, signalAt: now,
        agents: task.agents.map(agent => ({ ...agent, status: 'interrupted' as const, message: agent.message || 'Ended with the agent process before it reported a result.' })) }
      this.toolTasks.delete(toolUseId)
      this.emit(ended)
    }
  }

  /**
   * The CLI process ended, so the background agents whose prompts were still open ended with it: their prompts can no
   * longer be answered and close as lost with the connection, like the tasks themselves (OXE-585).
   */
  private endBackgroundPrompts(): void {
    for (const [requestId, pending] of this.approvals) if (pending.taskId) {
      this.approvals.delete(requestId)
      this.emit({ type: 'request-resolved', id: requestId, state: 'cancelled', resolution: 'connection-lost', resolvedAt: Date.now() })
    }
  }
}

/**
 * OXE-530: the ways an approved plan can run in this conversation, as the CLI's permission modes: with full access it goes
 * back to bypass; with workspace access the person approves each edit (default) or the CLI accepts them (acceptEdits);
 * read-only offers no mode, since nothing can be edited.
 */
export function planModesFor(access: string | undefined): NonNullable<ThreadRequest['planModes']> {
  return access === 'full-access' ? ['bypassPermissions'] : access === 'workspace-write' ? ['default', 'acceptEdits'] : []
}

const MCP_STATUSES = new Set(['connected', 'failed', 'needs-auth', 'pending', 'disabled'])
/** `system/init` lists each configured MCP server with its startup status. */
export function mcpServerStatuses(value: unknown[]): ThreadMcpServerStatus[] {
  return value.slice(0, 100).flatMap(item => {
    const entry = record(item)
    const name = typeof entry.name === 'string' ? entry.name.slice(0, 120) : ''
    const status = typeof entry.status === 'string' && MCP_STATUSES.has(entry.status) ? entry.status as ThreadMcpServerStatus['status'] : 'unknown'
    return name ? [{ name, status }] : []
  })
}

/**
 * The directory named in an EnterWorktree result. Claude Code 2.1 writes "Created worktree at <path> on branch
 * <name>. …"; that path is read whole, spaces included (a profile such as C:\Users\Jane Doe). Other wording
 * falls back to the first absolute path. The orchestrator keeps the result only if it is an existing checkout.
 */
export function enteredWorktreePath(text: string): string | null {
  // The path is sometimes quoted ("…", “…”, `…`): the wording varies between runs of the same version.
  const unquote = (value: string): string => value.trim().replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, '')
  const stated = /worktree at (.+?) on branch /i.exec(text)
  if (stated) return unquote(stated[1])
  const match = /([A-Za-z]:[\\/][^\s"'`“”‘’<>|]+|(?<![\w.])\/[^\s"'`“”‘’<>|]+)/.exec(text)
  return match ? match[1].replace(/[.,;:)\]]+$/, '') : null
}

/** A user message's content: plain text, or text followed by images read from their stored files. */
async function userContent(text: string, attachments: ThreadAttachment[]): Promise<unknown> {
  if (!attachments.length) return text
  return [{ type: 'text', text }, ...(await Promise.all(attachments.map(async attachment => {
    if (!attachment.path) throw Error('Attachment is unavailable')
    return { type: 'image', source: { type: 'base64', media_type: attachment.mimeType, data: (await readFile(attachment.path)).toString('base64') } }
  })))]
}
