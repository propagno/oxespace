import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { effectiveAccess } from '../../../../shared/access-ceiling'
import type { ConversationThread } from '../../../../shared/types/thread'
import type { AppDatabase } from '../../db'
import type {
  DelegationCheckpoint,
  DelegationDiffSummary,
  DelegationEvent,
  DelegationInput,
  DelegationReceipt,
  DelegationTask,
  DelegationTaskDetails
} from '../../../../shared/types/delegation'
import type { GitHubWorktreeApi } from '../../../../shared/types/github'
import type { WorkspaceService } from '../workspace.service'
import type { Workspace } from '../../../../shared/types/workspace'
import type { AgentExecution, ExecutionRegistry } from '../execution-registry'
import { projectIdentity } from '../project-identity'
import { TaskCoordinator } from '../coordination/coordinator'
import { collectEvidence } from '../coordination/evidence-bundle'
import { DelegationAdmission, prerequisites } from './delegation-admission'
import { DelegationRepository } from './delegation.repository'
import { DelegationGitPlanner } from './delegation-git-planner'
import { DelegationGitProvisioner } from './delegation-git-provisioner'
import { KnowledgeTransferService, type DelegationEnrichment } from './knowledge-transfer.service'
import { captureDelegationSessions } from './delegation-session-context'
import type { DelegationHostResult, ThreadDelegationHost } from './thread-delegation-host'
import {
  assertIdempotentMatch,
  assertPreviewMatchesCheckout,
  assertPreviewMatchesInput,
  buildCapabilitiesResult,
  buildControlEventText,
  buildEnableSettingsError,
  buildFallbackCheckout,
  buildNewSessionRecoveryContext,
  buildPreflightResult,
  buildPreviewResult,
  canonicalPath,
  canReconnectRequesterScope,
  createPreviewEntry,
  DelegationRequesterLiveError,
  formatProvisionReportEvent,
  GLOBAL_ACTIVE_DELEGATION_LIMIT,
  hashDelegationPayload,
  isActiveDelegationState,
  isDelegatedExecution,
  isExecutionInTaskScope,
  isInboxAccessDenialError,
  isRecoverableDelegationState,
  isRestartInterruptibleState,
  normalizeBoundedUserMessage,
  normalizeDelegationInput,
  parseDiffSummary,
  parseSurfaceOwnerId,
  PROJECT_ACTIVE_DELEGATION_LIMIT,
  prunePreviewCache,
  TERMINAL_DELEGATION_STATES,
  validateBoundedMessage,
  validateCheckpointText,
  validateDelegationInput,
  validateDelegationObjective,
  validateInboxCursor,
  validateProgressUpdate,
  validateSurfaceOwner,
  validateTargetWorkspaceId,
  type DelegationPreviewEntry,
  type DelegationSurfaceOwner
} from './delegation-helpers'
import { execGit } from '../../utils/safe-git'
import { codedMessage, execPersonGit } from '../../utils/safe-git-person'
import { MainMessageError } from '../../ipc/main-message-error'
import { mainMessage } from '../../../../shared/messages'

export { DelegationRequesterLiveError } from './delegation-helpers'

export interface DelegationDependencies {
  workspace: WorkspaceService; git: GitHubWorktreeApi; executions: ExecutionRegistry
  launch(task: DelegationTask): Promise<void>
  stop(paneId: string): void
  changed(workspaceId: string, taskId: string): void
  enrich?(task: DelegationTask): Promise<string | DelegationEnrichment>
  validateAgent(id: string): void
  threadHost?: ThreadDelegationHost
}
export class DelegationApplicationService {
  readonly coordinator: TaskCoordinator
  private readonly repository: DelegationRepository
  private readonly gitPlanner: DelegationGitPlanner
  private readonly gitProvisioner: DelegationGitProvisioner
  private readonly knowledge = new KnowledgeTransferService()
  async capabilities(execution: AgentExecution) {
    const project = await projectIdentity(execution.cwd)
    const child = this.repository.forExecution(execution.id).find(task => task.destinationExecutionId === execution.id || task.paneId === execution.paneId)
    return buildCapabilitiesResult(this.enabled(project), child, this.repository.activeCount(project), this.repository.activeCount())
  }
  ownsPane(paneId: string): boolean { return Boolean(this.repository.forPane(paneId)) }
  private pending = new Map<string, Promise<void>>()
  private recoveries = new Map<string, Promise<void>>()
  private locks = new Map<string, Promise<void>>()
  private closing = false
  private readonly admission: DelegationAdmission
  /** B6.2: refused takeovers already recorded, one event per task and intruding session (a loop cannot flood the timeline). */
  private readonly takeoverRefusals = new Set<string>()
  private previews = new Map<string, DelegationPreviewEntry>()
  constructor(private db: AppDatabase, private deps: DelegationDependencies) {
    this.repository = new DelegationRepository(db)
    this.admission = new DelegationAdmission(db, this.repository,
      task => this.reserveWaiting(task), id => this.schedule(id),
      task => this.event(task, 'admission', task.admission?.reason ?? 'released'),
      task => this.gitProvisioner.includesApprovedCode(task))
    this.gitPlanner = new DelegationGitPlanner(deps.git, (cwd, args) => this.git(cwd, args))
    this.gitProvisioner = new DelegationGitProvisioner(deps.git, this.repository, (cwd, args) => this.git(cwd, args), (task, remote) => this.fetchForPerson(task, remote))
    this.coordinator = new TaskCoordinator(db, deps.workspace, deps.executions, task => this.notifyParticipants(task))
    this.repository.settleRunningUnknown(
      new MainMessageError(mainMessage('delegation.operationUnconfirmed', {}), 'OXESpace restarted before the operation result was confirmed.').message
    )
    // A fresh application has no surviving managed PTYs. Never replay work on boot.
    for (const task of this.all()) if (isRestartInterruptibleState(task.state)) {
      if (task.admission && task.state === 'preparing') {
        task.admission = { ...task.admission, phase: 'held', revision: task.admission.revision + 1,
          reason: this.repository.hasCancelledAncestor(task.id) ? 'unavailable' : 'authorization' }
        this.save(task)
        continue
      }
      task.state = 'interrupted'
      task.error = new MainMessageError(mainMessage('delegation.appRestarted', {}), 'Application restarted. Inspect the preserved worktree before retrying.').message
      this.save(task)
    }
    for (const row of this.db.prepare("SELECT c.data_json FROM conversation_threads c JOIN delegations d ON json_extract(d.payload, '$.destinationThreadId') = c.id").all() as { data_json: string }[]) this.observeThread(JSON.parse(row.data_json))
  }
  private surfaceProject(id: string): Pick<Workspace, 'id' | 'name' | 'rootPath' | 'panes'> | null {
    if (!id.startsWith('thread:')) return this.deps.workspace.get(id)
    const row = this.db.prepare('SELECT id, display_name, root_path FROM thread_projects WHERE id = ? AND hidden = 0')
      .get(id.slice('thread:'.length)) as { id: string; display_name: string; root_path: string } | undefined
    return row ? { id, name: row.display_name, rootPath: row.root_path, panes: [] } : null
  }
  private all(): DelegationTask[] { return this.repository.all() }
  get(id: string): DelegationTask {
    const task = this.repository.get(id)
    if (!task) throw new Error('Delegation not found')
    return task
  }
  private save(task: DelegationTask): void {
    this.repository.save(task)
    this.admission.changed()
  }

  private reserveWaiting(task: DelegationTask): void {
    const requester = this.deps.executions.forPane(task.originPaneId)
    const origin = task.originWorkspaceId ?? task.workspaceId
    if (this.closing || requester?.id !== task.originExecutionId || requester.workspaceId !== origin ||
      !this.surfaceProject(origin) || !this.surfaceProject(task.workspaceId)) throw Error('Requester unavailable')
    this.active(task.id)
    this.deps.validateAgent(task.agentProfileId)
    const ceilingFor = (id: string) => id.startsWith('thread:') ? undefined : this.deps.workspace.get(id)?.accessCeiling
    const ceiling = effectiveAccess(ceilingFor(origin), ceilingFor(task.workspaceId))
    if (requester.access === 'read-only' || ceiling === 'read-only') throw Error('Read-only requester')
    this.deps.executions.budget?.reserve(requester, 'delegation:' + task.id, ceiling)
  }
  observeThread(thread: ConversationThread): void {
    const row = this.db.prepare("SELECT id FROM delegations WHERE json_extract(payload, '$.destinationThreadId') = ? LIMIT 1").get(thread.id) as { id: string } | undefined
    if (!row) return
    const task = this.get(row.id)
    if (canonicalPath(task.path) !== canonicalPath(thread.rootPath) || task.workspaceId !== thread.workspaceId) return
    if (task.nativeSession && (task.nativeSession.provider !== thread.provider ||
      task.nativeSession.nativeSessionId !== thread.nativeSessionId)) return
    let changed = false
    // A delegation binds Claude, Codex, and Antigravity sessions (delegation_session_bindings).
    if (thread.nativeSessionId && !task.nativeSession) {
      task.nativeSession = { provider: thread.provider, nativeSessionId: thread.nativeSessionId, canonicalRoot: task.path, generation: this.repository.runningAttempt(task.id) ?? 1, observedAt: Date.now(), resumable: true }
      changed = true
    }
    if (isActiveDelegationState(task.state) && ['failed', 'interrupted'].includes(thread.status)) {
      task.state = 'interrupted'
      task.error = new MainMessageError(
        mainMessage('delegation.conversationStopped', {}),
        'The delegated conversation stopped. Open it to inspect the error or resume its exact session.'
      ).message
      changed = true
    }
    if (changed) { this.save(task); this.event(task, 'session-observed', 'Native conversation binding updated') }
  }
  private event(task: DelegationTask, kind: string, text: string): number {
    const result = this.db.prepare('INSERT INTO delegation_events(task_id,kind,text,created_at) VALUES(?,?,?,?)').run(task.id, kind, text, Date.now())
    this.notifyParticipants(task)
    return Number(result.lastInsertRowid)
  }
  private notifyParticipants(task: DelegationTask): void {
    this.deps.changed(task.workspaceId, task.id)
    if (task.originWorkspaceId && task.originWorkspaceId !== task.workspaceId) this.deps.changed(task.originWorkspaceId, task.id)
  }
  async status(workspaceId: string, cursor?: string, limit = 100) {
    const ws = this.surfaceProject(workspaceId)
    if (!ws) throw new Error('Workspace not found')
    const project = await projectIdentity(ws.rootPath)
    const page = this.repository.byProject(project, workspaceId, limit, cursor)
    return { enabled: this.enabled(project), targets: this.coordinator.targets(project), tasks: page.tasks, nextCursor: page.nextCursor }
  }
  private enabled(project: string): boolean {
    return !!(this.db.prepare('SELECT enabled FROM delegation_settings WHERE project=?').get(project) as { enabled: number } | undefined)?.enabled
  }
  async configure(workspaceId: string, enabled: boolean): Promise<void> {
    if (typeof enabled !== 'boolean') throw new Error('enabled must be a boolean')
    const ws = this.surfaceProject(workspaceId)
    if (!ws) throw new Error('Workspace not found')
    const project = await projectIdentity(ws.rootPath)
    this.db.prepare('INSERT INTO delegation_settings(project,enabled) VALUES(?,?) ON CONFLICT(project) DO UPDATE SET enabled=excluded.enabled').run(project, Number(enabled))
  }
  async preview(workspaceId: string, objective: string, branchIntent?: DelegationInput['branchIntent']) {
    const trimmedObjective = validateDelegationObjective(objective)
    const target = this.surfaceProject(workspaceId)
    if (!target) throw new Error('Target workspace not found')
    const project = await projectIdentity(target.rootPath)
    const previewId = randomUUID()
    const checkout = await this.gitPlanner.plan({ rootPath: target.rootPath, objective: trimmedObjective, taskId: previewId, branchIntent })
    prunePreviewCache(this.previews)
    this.previews.set(previewId, createPreviewEntry(workspaceId, trimmedObjective, branchIntent, checkout))
    return buildPreviewResult(previewId, workspaceId, target.name, checkout, this.enabled(project))
  }
  validatePlanEntry(origin: AgentExecution, project: string, profile: string, dependencies: string[]): void {
    this.deps.executions.authenticate(origin.id, origin.token, origin.workspaceId)
    this.deps.validateAgent(profile)
    for (const id of dependencies) this.repository.prerequisite(id, origin.id, origin.workspaceId, project)
  }

  /** Only a person in the delegation dialog can request a remote fetch. */
  async create(origin: AgentExecution, input: DelegationInput, fromPerson = false): Promise<DelegationTask> {
    origin = this.deps.executions.authenticate(origin.id, origin.token, origin.workspaceId)
    validateDelegationInput(input)
    const originProject = await projectIdentity(origin.cwd)
    const targetId = input.targetWorkspaceId ?? origin.workspaceId
    if (targetId.startsWith('thread:') && input.surface === 'terminal') throw Error('A Code terminal requires an explicit Code workspace destination')
    const target = this.surfaceProject(targetId)
    if (!target) throw new Error('Target workspace not found')
    const cwd = targetId === origin.workspaceId ? origin.cwd : target.rootPath
    const project = cwd === origin.cwd ? originProject : await projectIdentity(cwd)
    this.coordinator.requireRoute(originProject, targetId, project, !!input.evidenceFiles?.length)
    if (!this.enabled(originProject) || !this.enabled(project)) {
      const originWs = this.surfaceProject(origin.workspaceId)
      const disabledName = !this.enabled(originProject) ? originWs?.name : target.name
      throw buildEnableSettingsError(disabledName, 'Enable Agent delegation in both source and destination Workspace settings first')
    }
    if (this.repository.forExecution(origin.id).some(t => t.paneId === origin.paneId || t.destinationExecutionId === origin.id)) throw new Error('Recursive delegation is disabled')
    this.deps.validateAgent(input.agentProfileId)
    const localChanges = (await this.git(cwd, ['status', '--short'])).slice(0,8000)
    // Recheck after awaits: concurrent identical requests must converge.
    const normalized = normalizeDelegationInput(input, targetId)
    const payloadHash = hashDelegationPayload(normalized)
    const request = this.db.prepare('SELECT task_id AS id, payload_hash AS hash FROM coordination_requests WHERE origin_pane=? AND request_key=?')
      .get(origin.paneId, input.key) as { id: string; hash: string } | undefined
    const existing = request ? this.get(request.id) : this.all().find(t => t.originExecutionId === origin.id && t.key === input.key)
    if (existing) {
      assertIdempotentMatch(existing, input, targetId, payloadHash, request, origin.id)
      return existing
    }
    const sessionContext = input.sourceThreadIds?.length ? await captureDelegationSessions(this.db, input.sourceThreadIds, originProject) : []
    const evidence = input.evidenceFiles?.length ? await collectEvidence(origin.cwd, input.evidenceFiles) : []
    // Evidence reading can yield; serialize the final creation through the durable key.
    const concurrent = this.db.prepare('SELECT task_id AS id, payload_hash AS hash FROM coordination_requests WHERE origin_pane=? AND request_key=?').get(origin.paneId, input.key) as { id: string; hash: string } | undefined
    if (concurrent) {
      if (concurrent.hash !== payloadHash) throw new Error('Idempotency key already used with different input')
      return this.get(concurrent.id)
    }
    this.deps.executions.authenticate(origin.id, origin.token, origin.workspaceId)
    this.coordinator.requireRoute(originProject, targetId, project, !!evidence.length)
    if (!normalized.dependsOn?.length) {
      if (this.repository.activeCount() >= GLOBAL_ACTIVE_DELEGATION_LIMIT) throw new Error('Global delegation limit reached (12)')
      if (this.repository.activeCount(project) >= PROJECT_ACTIVE_DELEGATION_LIMIT) throw new Error('This project already has four active delegations')
    }
    let id = randomUUID()
    if (input.previewId !== undefined) {
      const preview = typeof input.previewId === 'string' ? this.previews.get(input.previewId) : undefined
      assertPreviewMatchesInput(preview, targetId, input.objective, normalized.branchIntent)
      id = input.previewId as `${string}-${string}-${string}-${string}-${string}`
    }
    const checkout = await this.gitPlanner.plan({ rootPath: cwd, objective: input.objective, taskId: id, branchIntent: normalized.branchIntent })
    const preview = input.previewId ? this.previews.get(input.previewId) : undefined
    assertPreviewMatchesCheckout(preview, checkout)
    // Revalidate after Git inspection: a caller cannot keep an expired lease
    // alive by holding preflight work open.
    this.deps.executions.authenticate(origin.id, origin.token, origin.workspaceId)
    this.coordinator.requireRoute(originProject, targetId, project, !!evidence.length)
    const afterPlan = this.db.prepare('SELECT task_id AS id, payload_hash AS hash FROM coordination_requests WHERE origin_pane=? AND request_key=?')
      .get(origin.paneId, input.key) as { id: string; hash: string } | undefined
    if (afterPlan) {
      if (afterPlan.hash !== payloadHash) throw new Error('Idempotency key already used with different input')
      return this.get(afterPlan.id)
    }
    if (!normalized.dependsOn?.length) {
      if (this.repository.activeCount() >= GLOBAL_ACTIVE_DELEGATION_LIMIT) throw new Error('Global delegation limit reached (12)')
      if (this.repository.activeCount(project) >= PROJECT_ACTIVE_DELEGATION_LIMIT) throw new Error('This project already has four active delegations')
    }
    if (this.db.prepare("SELECT task_id FROM delegation_task_index WHERE project = ? AND branch = ? AND state NOT IN ('approved', 'cancelled') LIMIT 1").get(project, checkout.branch)) {
      throw new MainMessageError(
        mainMessage('delegation.branchOwnedByDelegation', { branch: checkout.branch }),
        'BRANCH_OWNED_BY_DELEGATION: open the existing task instead'
      )
    }
    const task: DelegationTask = { ...normalized, id, workspaceId: targetId, originPaneId: origin.paneId, originExecutionId: origin.id,
      originWorkspaceId: origin.workspaceId, originProjectId: originProject, originCwd: origin.cwd, evidence, sessionContext,
      project, cwd, branch: checkout.branch, path: checkout.path, checkout,
      baseSha: checkout.baseSha, localChanges, state: 'preparing', createdAt: Date.now(), updatedAt: Date.now() }
    this.db.transaction(() => {
      const requester = this.deps.executions.authenticate(origin.id, origin.token, origin.workspaceId)
      const ceilingFor = (workspace: string) => workspace.startsWith('thread:') ? undefined : this.deps.workspace.get(workspace)?.accessCeiling
      const ceiling = effectiveAccess(ceilingFor(origin.workspaceId), ceilingFor(targetId))
      if (!fromPerson && (requester.access === 'read-only' || ceiling === 'read-only')) throw new Error('Read-only executions cannot launch delegated work.')
      if (task.dependsOn?.length) {
        if (this.repository.waitingCount() >= GLOBAL_ACTIVE_DELEGATION_LIMIT) throw Error('Delegation waiting queue full')
        const states = task.dependsOn.map(dep => this.repository.prerequisite(dep, origin.id, targetId, project))
        task.admission = { version: 1, phase: 'waiting', reason: 'dependency', revision: 1,
          pendingCount: states.filter(state => state !== 'approved').length }
      } else this.deps.executions.budget?.reserve(requester, 'delegation:' + id, ceiling)
      this.save(task); this.coordinator.initialize(task)
      this.db.prepare('INSERT INTO coordination_requests VALUES (?, ?, ?, ?)').run(origin.paneId, input.key, payloadHash, id)
      this.coordinator.receipt(id, 'queued')
    })()
    try { await this.coordinator.bind(task, 'requester', origin) }
    catch (error) {
      this.deps.executions.budget?.release('delegation:' + id)
      if (this.get(id).state === 'cancelled') throw error
      task.state = 'failed'; task.error = 'Origin authorization expired before launch. Reconnect the task from settings.'
      this.save(task); this.event(task, 'failed', task.error); throw error
    }
    this.event(task, 'created', 'Delegation queued')
    if (fromPerson && task.checkout?.fetchBase) this.personFetches.add(task.id)
    if (task.admission) this.admission.wait(task.id)
    else this.schedule(task.id)
    return this.get(task.id)
  }
  async createFromSurface(workspaceId: string, owner: DelegationSurfaceOwner, input: DelegationInput): Promise<DelegationTask> {
    validateSurfaceOwner(owner)
    const workspace = this.surfaceProject(workspaceId)
    if (!workspace) throw new Error('Origin workspace not found')
    let execution = this.deps.executions.forOwner(owner)
    if (owner.kind === 'thread') {
      if (!this.deps.threadHost) throw new Error('Thread delegation unavailable')
      const origin = await this.deps.threadHost.origin(owner.id, workspaceId)
      execution = this.deps.executions.forOwner(owner)
      if (!execution) {
        this.deps.executions.register({ owner, workspaceId, cwd: origin.cwd })
        execution = this.deps.executions.forOwner(owner)
      }
    } else if (!workspace.panes.some(pane => pane.id === owner.id)) throw new Error('Origin terminal belongs to another workspace')
    if (!execution || execution.workspaceId !== workspaceId) throw new Error('Start the origin agent before delegating')
    return this.create(execution, input, true)
  }
  private schedule(id: string): void {
    if (this.pending.has(id) || this.closing) return
    const task = this.get(id)
    const lockKey = `${task.project}:${task.branch}`
    const prior = this.locks.get(lockKey) ?? Promise.resolve()
    const next = prior.catch(() => {}).then(() => this.provision(id)).finally(() => {
      this.deps.executions.budget?.release('delegation:' + id)
      this.pending.delete(id)
      if (this.locks.get(lockKey) === next) this.locks.delete(lockKey)
    })
    this.pending.set(id, next); this.locks.set(lockKey, next)
  }
  private active(id: string): DelegationTask {
    const t = this.get(id)
    if (this.closing || TERMINAL_DELEGATION_STATES.has(t.state)) throw new Error('Delegation cancelled')
    if (prerequisites(t)) throw Error('Delegation prerequisites have not been approved')
    if (t.dependsOn?.length && this.deps.executions.forPane(t.originPaneId)?.id !== t.originExecutionId) {
      throw Error('Requester changed before dependent launch')
    }
    if (!this.enabled(t.project)) throw new Error('Agent delegation has been disabled')
    if (t.originProjectId && !this.enabled(t.originProjectId)) throw new Error('Origin delegation has been disabled')
    this.coordinator.checkTask(t)
    return t
  }
  private confirmThread(task: DelegationTask, result: DelegationHostResult): AgentExecution {
    const execution = this.deps.executions.forOwner({ kind: 'thread', id: result.threadId })
    if (!execution || execution.id !== result.executionId || execution.generation !== result.generation ||
      execution.workspaceId !== task.workspaceId || (task.destinationThreadId && task.destinationThreadId !== result.threadId) ||
      (task.nativeSession && (task.nativeSession.provider !== result.provider || task.nativeSession.nativeSessionId !== result.nativeSessionId))) {
      throw Error('Thread execution registration failed')
    }
    return execution
  }
  private ignoreLateResult(id: string, operation: 'provider-start' | 'provider-resume', generation: number,
    result?: DelegationHostResult): boolean {
    const task = this.get(id)
    const current = this.repository.runningAttempt(id) === generation
    if (current && !this.closing && !TERMINAL_DELEGATION_STATES.has(task.state)) return false
    if (current) {
      this.repository.journal(id, operation, generation, 'unknown', undefined, 'Operation ended before confirmation')
      if (result && task.destinationThreadId === result.threadId && task.state === 'cancelled') {
        this.stopOwned({ ...task, destinationExecutionId: result.executionId })
      }
    }
    this.event(task, 'late-result', operation + ' #' + generation)
    return true
  }
  private stopOwned(task: DelegationTask): void {
    if (task.surface === 'thread' && this.deps.threadHost) {
      void this.deps.threadHost.stop(task).catch(() => {})
      return
    }
    if (!task.paneId) return
    const execution = this.deps.executions.forPane(task.paneId)
    if (execution && execution.id === task.destinationExecutionId) this.deps.stop(task.paneId)
  }
  /**
   * Tasks the person created with "Fetch remote", this launch: an agent's delegate_task never fetches (its fetchBase
   * fails with FETCH_NEEDS_PERSON), and after a restart the person asks again.
   */
  private readonly personFetches = new Set<string>()
  private async fetchForPerson(task: DelegationTask, remote: string): Promise<void> {
    if (!this.personFetches.has(task.id)) {
      throw new Error(codedMessage("FETCH_NEEDS_PERSON: The agent needs the latest version of the remote branch, but agents can't reach the network through Git. Fetch it yourself in the Git panel or the terminal, then let the agent continue.", mainMessage('git.fetch.needsPerson', {})))
    }
    await execPersonGit(task.cwd, ['fetch', '--', remote], { reason: 'delegation-dialog:fetch-base' }, { timeout: 120_000 })
  }
  private async git(cwd: string, args: string[]): Promise<string> {
    return (await execGit(cwd, args, { timeout: 15000, maxBuffer: 128 * 1024 })).stdout.trim()
  }
  private async provision(id: string): Promise<void> {
    let launchGeneration: number | undefined
    try {
      let t = this.active(id)
      // Revalidate at launch. Identical paths share only this probe, never a previous admission.
      const destination = await projectIdentity(t.cwd)
      if (destination !== t.project) throw new Error('Origin checkout identity changed')
      if (t.originCwd && (t.originCwd === t.cwd ? destination : await projectIdentity(t.originCwd)) !== t.originProjectId) {
        throw new Error('Source checkout identity changed')
      }
      if (!t.checkout) {
        // Lazy upgrade for v1 tasks persisted before migration 57.
        t.checkout = buildFallbackCheckout(t)
        this.save(t)
      }
      this.active(id)
      const provisionReport = await this.gitProvisioner.apply(t, () => { this.active(id) })
      t = this.active(id)
      const provisionSummary = formatProvisionReportEvent(provisionReport)
      if (provisionSummary) this.event(t, 'worktree-provision', provisionSummary)
      this.coordinator.receipt(id, 'worktree-verified')
      t = this.active(id)
      const workspace = this.surfaceProject(t.workspaceId)
      if (!workspace) throw new Error('Workspace not found')
      if (t.surface !== 'thread' && (!t.paneId || !workspace.panes.some(pane => pane.id === t.paneId))) {
        // Synchronous DB operations: no renderer can launch a partially configured pane.
        this.db.transaction(() => {
          t.paneId = this.deps.workspace.createPane(t.workspaceId).paneId
          this.deps.workspace.setPaneRootPath(t.paneId, t.path)
          this.deps.workspace.setPaneAgent(t.paneId, t.agentProfileId, 'Delegated agent')
          this.deps.workspace.updatePaneName(t.paneId, t.objective.slice(0,80))
          this.save(t)
        })()
      }
      if (t.surface !== 'thread') this.coordinator.receipt(id, 'pane-prepared')
      if (!t.context) {
        let extra: string | DelegationEnrichment = ''
        if (this.deps.enrich) {
          let timer: ReturnType<typeof setTimeout> | undefined
          try { extra = await Promise.race([this.deps.enrich(t), new Promise<DelegationEnrichment>(resolve => { timer = setTimeout(() => resolve({}), 5000) })]) }
          catch { extra = {} }
          finally { clearTimeout(timer) }
        }
        t = this.active(id)
        t.knowledgeBundle = this.knowledge.build(t, extra)
        t.context = t.knowledgeBundle.context
        this.save(t)
      }
      t = this.active(id)
      launchGeneration = this.repository.beginProviderAttempt(t, 'provider-start')
      this.coordinator.receipt(id, 'launch-requested')
      if (t.surface === 'thread' && this.deps.threadHost) {
        if (t.destinationThreadId) this.deps.executions.budget?.bindDelegation(id, { kind: 'thread', id: t.destinationThreadId })
        const result = await this.deps.threadHost.start(t, threadId => {
          const current = this.active(id)
          if (this.repository.runningAttempt(id) !== launchGeneration) throw Error('Provider attempt changed')
          this.deps.executions.budget?.bindDelegation(id, { kind: 'thread', id: threadId })
          current.destinationThreadId = threadId
          this.save(current)
          this.coordinator.receipt(id, 'thread-created')
        })
        if (this.ignoreLateResult(id, 'provider-start', launchGeneration, result)) return
        t = this.active(id)
        const execution = this.confirmThread(t, result)
        t.destinationThreadId = result.threadId
        t.destinationExecutionId = result.executionId
        t.nativeSession = { provider: result.provider, nativeSessionId: result.nativeSessionId,
          canonicalRoot: t.path, generation: launchGeneration, observedAt: Date.now(), resumable: true }
        this.save(t)
        t = this.active(id)
        if (t.originWorkspaceId) {
          await this.coordinator.bind(t, 'executor', execution)
          if (this.ignoreLateResult(id, 'provider-start', launchGeneration)) return
          this.confirmThread(this.get(id), result)
        }
        this.repository.journal(id, 'provider-start', launchGeneration, 'succeeded', { threadId: result.threadId,
          provider: result.provider, nativeSessionId: result.nativeSessionId, canonicalRoot: t.path })
        this.coordinator.receipt(id, 'execution-registered')
        this.event(t, 'starting', 'Chat conversation started and bound to its native provider session.')
        return
      }
      this.deps.executions.budget?.bindDelegation(id, { kind: 'pane', id: t.paneId! })
      await this.deps.launch(t)
      // Capture the launched execution before checking cancellation so a
      // cancellation during start can stop that process, not an unrelated one.
      if (this.repository.runningAttempt(id) !== launchGeneration) return
      t = this.get(id)
      t.destinationExecutionId = this.deps.executions.forPane(t.paneId!)?.id
      if (!t.destinationExecutionId) throw new Error('Agent execution registration failed')
      this.save(t)
      t = this.active(id)
      if (t.originWorkspaceId) {
        await this.coordinator.bind(t, 'executor', this.deps.executions.forPane(t.paneId!)!)
        if (this.ignoreLateResult(id, 'provider-start', launchGeneration)) return
        t = this.active(id)
        if (this.deps.executions.forPane(t.paneId!)?.id !== t.destinationExecutionId) throw Error('Terminal execution changed')
      }
      this.repository.journal(id, 'provider-start', launchGeneration, 'succeeded', { paneId: t.paneId, executionId: t.destinationExecutionId })
      this.coordinator.receipt(id, 'execution-registered')
      this.save(t); this.event(t, 'starting', 'Terminal started. Awaiting agent acceptance; open it if login or trust is required.')
    } catch (error) {
      const t = this.get(id)
      if (launchGeneration !== undefined && this.ignoreLateResult(id, 'provider-start', launchGeneration)) {
        if (t.state === 'cancelled' && t.paneId) this.stopOwned(t)
        return
      }
      if (t.state === 'cancelled') return
      t.state = this.closing ? 'interrupted' : 'failed'; t.error = error instanceof Error ? error.message : 'Provisioning failed'
      if (launchGeneration !== undefined) this.repository.journal(id, 'provider-start', launchGeneration, 'failed', undefined, t.error)
      this.save(t); this.event(t, 'failed', t.error)
    }
  }
  private async reconnectRequester(task: DelegationTask, execution: AgentExecution, project: string): Promise<void> {
    if (!canReconnectRequesterScope(task, execution, project)) {
      throw new Error('Delegation is outside this execution scope')
    }
    // B6.2: reconnecting by itself is only for the requester's own owner (the same pane, or the same conversation),
    // whose session ended (its CLI quit, an app restart). While the requester runs, nobody takes its control; another
    // owner of the same checkout never does by itself, even once it ended: that is the person's `adopt` (SECURITY #196).
    if (task.admission || execution.paneId !== task.originPaneId || this.deps.executions.isLive(task.originExecutionId)) {
      this.refuseTakeover(task, execution)
    }
    this.coordinator.checkTask(task)
    // Checked and claimed in one synchronous step, on the task as read now: two sessions racing cannot both pass, and
    // nothing written while an await ran is overwritten. The binding comes after; if it fails, the claim is undone.
    const previous = task.originExecutionId
    task.originExecutionId = execution.id
    this.save(task)
    try {
      await this.coordinator.bind(task, 'requester', execution)
    } catch (error) {
      const current = this.get(task.id)
      if (current.originExecutionId === execution.id) { current.originExecutionId = previous; this.save(current) }
      throw error
    }
    this.event(task, 'origin-reconnected', 'Requester control moved to a live session in the original checkout')
  }
  private refuseTakeover(task: DelegationTask, execution: AgentExecution): never {
    const key = `${task.id}\0${execution.id}`
    if (!this.takeoverRefusals.has(key)) {
      if (this.takeoverRefusals.size >= 1024) this.takeoverRefusals.clear()
      this.takeoverRefusals.add(key)
      this.event(task, 'origin-takeover-refused', 'Another session tried to take over requester control; refused.')
    }
    throw new DelegationRequesterLiveError()
  }
  async authorize(execution: AgentExecution, id: string, options?: { reconnectRequester?: boolean }): Promise<DelegationTask> {
    try { execution = this.deps.executions.authenticate(execution.id, execution.token, execution.workspaceId) }
    catch { throw new Error('Delegation is outside this execution scope: live execution required') }
    const project = await projectIdentity(execution.cwd)
    const t = this.get(id)
    if (execution.id !== t.originExecutionId && execution.id !== t.destinationExecutionId && options?.reconnectRequester) {
      await this.reconnectRequester(t, execution, project)
    }
    const isOrigin = execution.id === t.originExecutionId
    if (!isExecutionInTaskScope(t, execution, project, isOrigin)) throw new Error('Delegation is outside this execution scope')
    const expectedDestination = isDelegatedExecution(t, execution)
    // Registration is visible before the asynchronous consent binding finishes.
    // The exact live destination may finish that binding itself; never rebind a
    // different execution or expand requester scope during this startup window.
    if (t.state === 'starting' && expectedDestination && (!t.destinationExecutionId || t.destinationExecutionId === execution.id)) {
      if (t.originWorkspaceId) await this.coordinator.bind(t, 'executor', execution)
      if (!t.destinationExecutionId) { t.destinationExecutionId = execution.id; this.save(t) }
    }
    if (execution.id !== t.originExecutionId && execution.id !== t.destinationExecutionId) throw new Error('Delegation is outside this execution scope')
    if (t.originWorkspaceId) await this.coordinator.authorize(t, execution, 'read')
    return t
  }
  async update(execution: AgentExecution, id: string, state: string, text: string): Promise<void> {
    let t = await this.authorize(execution, id)
    if (t.originWorkspaceId) await this.coordinator.authorize(t, execution, 'report')
    t = this.get(id)
    if (execution.id !== t.destinationExecutionId || !isActiveDelegationState(t.state)) throw new Error('Only the active delegated execution can report progress')
    const nextState = validateProgressUpdate(state, text)
    this.db.transaction(() => {
      t.state = nextState; t.lastReport = text; this.save(t)
      if (nextState === 'review') this.coordinator.result(t.id, text)
      this.event(t, nextState, text)
    })()
  }
  async message(execution: AgentExecution, id: string, text: string, eventId?: string) {
    let t = await this.authorize(execution,id)
    if (t.originWorkspaceId) await this.coordinator.authorize(t, execution, 'message')
    t = this.get(id)
    validateBoundedMessage(text)
    this.deps.executions.authenticate(execution.id, execution.token, execution.workspaceId)
    if (execution.id !== t.originExecutionId && execution.id !== t.destinationExecutionId) throw new Error('Delegation is outside this execution scope')
    const append = () => {
      t.lastMessage = text
      this.save(t)
      return this.event(t, execution.id === t.originExecutionId ? 'origin-message' : 'agent-message', text)
    }
    if (eventId !== undefined) return this.coordinator.deliverOnce(t, execution, eventId, text, append)
    append()
  }
  async checkpoint(execution: AgentExecution, id: string, text: string): Promise<void> {
    let task = await this.authorize(execution, id)
    if (task.originWorkspaceId) await this.coordinator.authorize(task, execution, 'report')
    task = this.get(id)
    if (execution.id !== task.destinationExecutionId || !isActiveDelegationState(task.state)) throw new Error('Only the active delegated execution can checkpoint progress')
    const summary = validateCheckpointText(text)
    this.db.transaction(() => {
      task.lastReport = summary
      task.knowledgeBundle = this.knowledge.build(task, task.context ?? '')
      task.context = task.knowledgeBundle.context
      this.save(task); this.event(task, 'checkpoint', summary)
    })()
  }
  async inbox(execution: AgentExecution, after?: number): Promise<DelegationEvent[]> {
    validateInboxCursor(after)
    this.deps.executions.authenticate(execution.id, execution.token, execution.workspaceId)
    const permitted: Record<string, number> = Object.create(null)
    for (const task of this.repository.forExecution(execution.id)) {
      const role = task.originExecutionId === execution.id ? 'requester' : 'executor'
      const cursor = after ?? this.coordinator.cursor(task, role)
      try {
        await this.authorize(execution, task.id)
        permitted[task.id] = cursor
      } catch (error) {
        if (!isInboxAccessDenialError(error)) {
          throw new Error('DELEGATION_INBOX_UNAVAILABLE: could not verify project identity; retry when Git is available', { cause: error })
        }
      }
    }
    return this.db.prepare(`SELECT e.cursor, e.task_id AS taskId, e.kind, e.text, e.created_at AS createdAt
      FROM json_each(?) allowed JOIN delegation_events e ON e.task_id=allowed.key AND e.cursor>allowed.value
      JOIN delegations d ON d.id=e.task_id
      WHERE d.origin_execution=? OR json_extract(d.payload, '$.destinationExecutionId')=?
      ORDER BY e.cursor LIMIT 50`).all(JSON.stringify(permitted), execution.id, execution.id) as DelegationEvent[]
  }
  async control(workspaceId: string, id: string, action: string): Promise<void> {
    if (!['resume', 'new-session'].includes(action)) return this.controlTask(workspaceId, id, action)
    if (this.recoveries.has(id) || this.pending.has(id)) throw new Error('Recovery is already in progress')
    const operation = this.controlTask(workspaceId, id, action)
    this.recoveries.set(id, operation)
    try { await operation } finally { this.recoveries.delete(id) }
  }
  private async isOriginWorkspace(workspaceId: string, task: DelegationTask): Promise<boolean> {
    if ((task.originWorkspaceId ?? task.workspaceId) === workspaceId) return true
    const ws = this.surfaceProject(workspaceId)
    if (!ws) return false
    const callerProject = await projectIdentity(ws.rootPath).catch(() => '')
    return Boolean(callerProject) && callerProject === (task.originProjectId ?? task.project)
  }
  private async canViewWorkspace(workspaceId: string, task: DelegationTask): Promise<boolean> {
    if (task.workspaceId === workspaceId || task.originWorkspaceId === workspaceId) return true
    const ws = this.surfaceProject(workspaceId)
    if (!ws) return false
    const callerProject = await projectIdentity(ws.rootPath).catch(() => '')
    return Boolean(callerProject) && (callerProject === task.project || callerProject === task.originProjectId)
  }
  private async controlTask(workspaceId: string, id: string, action: string): Promise<void> {
    let t = this.get(id)
    if (!(await this.isOriginWorkspace(workspaceId, t))) throw new Error('Only the origin workspace can control this task')
    t = this.get(id)
    if (['retry', 'new-session', 'resume'].includes(action) && prerequisites(t)) throw Error('Delegation prerequisites have not been approved')
    if (action === 'cancel') {
      if (t.state === 'cancelled') return
      if (t.state === 'approved') throw new Error('Task already approved')
      t.state = 'cancelled'; this.save(t)
      this.stopOwned(t)
      this.deps.executions.revokeBranch?.('delegation:' + id)
    } else if (action === 'approve') {
      if (t.state !== 'review') throw new Error('Task has no result awaiting review')
      const sha = await this.gitProvisioner.approvedRevision(t)
      const current = this.get(id)
      if (current.state !== 'review' || current.updatedAt !== t.updatedAt || current.lastReport !== t.lastReport ||
        current.destinationExecutionId !== t.destinationExecutionId) throw Error('Review changed during approval')
      t = current
      t.approvedSha = sha
      t.state = 'approved'; this.save(t)
    } else if (action === 'retry') {
      if (!isRecoverableDelegationState(t.state) || this.pending.has(id)) throw new Error('Task is not ready for retry')
      if (t.nativeSession?.resumable) throw new Error('A native session is available. Use Resume to continue it; Retry is only for provisioning failures.')
      if (!this.enabled(t.project)) {
        const ws = this.surfaceProject(t.workspaceId)
        throw buildEnableSettingsError(ws?.name, 'Enable Agent delegation before retrying')
      }
      this.coordinator.checkTask(t)
      if (this.repository.activeCount(t.project) >= PROJECT_ACTIVE_DELEGATION_LIMIT) throw new Error('This project already has four active delegations')
      if (this.repository.activeCount() >= GLOBAL_ACTIVE_DELEGATION_LIMIT) throw new Error('Global delegation limit reached (12)')
      if (t.paneId) {
        const current = this.deps.executions.forPane(t.paneId)
        if (current && current.id !== t.destinationExecutionId) throw new Error('Destination terminal belongs to another execution. Close it before retrying.')
        this.stopOwned(t)
      }
      const replaceClosedPane = !!t.paneId && !this.surfaceProject(t.workspaceId)?.panes.some(pane => pane.id === t.paneId)
      if (replaceClosedPane) this.deps.executions.revokeBranch?.('delegation:' + id)
      this.deps.executions.budget?.retryDelegation(id, replaceClosedPane)
      t.state = 'preparing'; t.destinationExecutionId = undefined; this.save(t); this.schedule(id)
    } else if (action === 'new-session') {
      t = await this.replaceSession(id)
    } else if (action === 'resume') {
      if (!isRecoverableDelegationState(t.state) || this.pending.has(id)) throw new Error('Task is not ready to resume')
      if (!this.deps.threadHost || t.surface !== 'thread' || !t.nativeSession?.resumable) throw new Error('This task has no resumable native Chat session')
      if (!this.enabled(t.project) || (t.originProjectId && !this.enabled(t.originProjectId))) {
        const ws = this.surfaceProject(t.workspaceId)
        throw buildEnableSettingsError(ws?.name, 'Enable Agent delegation before resuming')
      }
      this.coordinator.checkTask(t)
      if (this.repository.activeCount() >= GLOBAL_ACTIVE_DELEGATION_LIMIT || this.repository.activeCount(t.project) >= PROJECT_ACTIVE_DELEGATION_LIMIT) throw new Error('Delegation concurrency limit reached')
      const resumeGeneration = this.db.transaction(() => {
        this.deps.executions.budget?.retryDelegation(id)
        return this.repository.beginProviderAttempt(t, 'provider-resume')
      })()
      try {
        await this.gitProvisioner.apply(t, () => { this.active(id) })
        t = this.active(id)
        if (this.ignoreLateResult(id, 'provider-resume', resumeGeneration)) return
        const result = await this.deps.threadHost.resume(t)
        if (this.ignoreLateResult(id, 'provider-resume', resumeGeneration, result)) return
        t = this.active(id)
        const execution = this.confirmThread(t, result)
        t.destinationExecutionId = result.executionId
        t.nativeSession = { provider: result.provider, nativeSessionId: result.nativeSessionId, canonicalRoot: t.path, resumable: true, generation: resumeGeneration, observedAt: Date.now() }
        this.save(t)
        t = this.active(id)
        if (t.originWorkspaceId) {
          await this.coordinator.bind(t, 'executor', execution)
          if (this.ignoreLateResult(id, 'provider-resume', resumeGeneration)) return
          this.confirmThread(this.get(id), result)
        }
        this.repository.journal(id, 'provider-resume', resumeGeneration, 'succeeded', { threadId: result.threadId,
          nativeSessionId: result.nativeSessionId, canonicalRoot: t.path })
      } catch (error) {
        if (this.ignoreLateResult(id, 'provider-resume', resumeGeneration)) return
        t = this.get(id)
        t.state = 'failed'; t.error = error instanceof Error ? error.message : 'Resume failed'; this.save(t)
        this.repository.journal(id, 'provider-resume', resumeGeneration, 'failed', undefined, t.error); throw error
      } finally {
        this.deps.executions.budget?.release('delegation:' + id)
      }
    } else if (action === 'open' || action === 'continue') {
      if (!t.destinationThreadId && !t.paneId) throw new Error('Delegation has no destination to open')
    } else throw new Error('Unknown control action')
    this.event(t, action, buildControlEventText(action))
  }
  private async replaceSession(id: string): Promise<DelegationTask> {
    // Preparing without an admission ticket counts as active. Claim the slot before awaiting
    // the host, but keep the old binding for cancellation, crash recovery and a failed stop.
    const previous = this.db.transaction(() => {
      const task = this.active(id)
      if (!isRecoverableDelegationState(task.state) || this.pending.has(id)) throw Error('Task is not ready for a new session')
      if (this.repository.activeCount() >= GLOBAL_ACTIVE_DELEGATION_LIMIT ||
        this.repository.activeCount(task.project) >= PROJECT_ACTIVE_DELEGATION_LIMIT) throw Error('Delegation concurrency limit reached')
      this.save({ ...task, state: 'preparing' })
      return task
    }).immediate()
    try {
      if (previous.destinationThreadId) {
        if (!this.deps.threadHost) throw Error('Chat is unavailable')
        await this.deps.threadHost.stop(previous)
      }
      const task = this.active(id)
      if (task.state !== 'preparing' || task.admission || task.destinationThreadId !== previous.destinationThreadId ||
        task.destinationExecutionId !== previous.destinationExecutionId || task.originExecutionId !== previous.originExecutionId ||
        task.nativeSession?.nativeSessionId !== previous.nativeSession?.nativeSessionId ||
        task.nativeSession?.generation !== previous.nativeSession?.generation) throw Error('Delegation destination changed')
      const receipt = { threadId: task.destinationThreadId, nativeSession: task.nativeSession }
      task.destinationThreadId = undefined; task.destinationExecutionId = undefined; task.nativeSession = undefined
      const bundle = this.knowledge.build(task, buildNewSessionRecoveryContext(task))
      bundle.revision = (task.knowledgeBundle?.revision ?? 0) + 1
      task.knowledgeBundle = bundle; task.context = bundle.context; task.error = undefined
      this.deps.executions.revokeBranch?.('delegation:' + id)
      this.deps.executions.budget?.retryDelegation(id, true)
      this.db.transaction(() => {
        this.repository.journal(id, 'session-replaced', Date.now(), 'succeeded', receipt)
        this.save(task)
      })()
      this.schedule(id)
      return task
    } catch (error) {
      const current = this.get(id)
      if (current.state === 'preparing' && !current.admission) {
        current.state = previous.state
        this.save(current)
        this.event(current, 'recovery-failed', 'Could not replace the delegated session.')
      }
      throw error
    }
  }
  async configureTarget(workspaceId: string, path: string, enabled: boolean, evidence: boolean): Promise<void> {
    await this.coordinator.configureTarget(workspaceId, path, enabled, evidence)
  }
  async sendUserMessage(workspaceId: string, taskId: string, text: string): Promise<void> {
    const trimmed = normalizeBoundedUserMessage(text)
    let t = this.get(taskId)
    if (!(await this.isOriginWorkspace(workspaceId, t))) throw new Error('Only the origin workspace can message this task')
    const latest = this.get(taskId)
    if (latest.destinationExecutionId !== t.destinationExecutionId || latest.destinationThreadId !== t.destinationThreadId) throw Error('Delegation destination changed')
    const chat = latest.surface === 'thread' && !TERMINAL_DELEGATION_STATES.has(latest.state)
    if (chat) {
      try {
        if (!latest.destinationThreadId || !this.deps.threadHost || this.recoveries.has(taskId)) throw Error('Chat unavailable')
        await this.deps.threadHost.sendMessage(latest, trimmed)
      } catch {
        // The UI retains the draft. Do not publish an undelivered instruction to the inbox
        // or retry an ambiguous outcome automatically. Host acceptance is not a read receipt.
        const reason = 'Chat delivery was not confirmed. Check the conversation before retrying.'
        this.event(latest, 'message-delivery-failed', reason)
        throw Error(reason)
      }
    }
    t = this.get(taskId)
    if (t.destinationExecutionId !== latest.destinationExecutionId || t.destinationThreadId !== latest.destinationThreadId) {
      this.event(latest, 'message-delivery-unknown', 'Delegation destination changed during submission.')
      throw Error('Delegation destination changed. Check the previous conversation before retrying.')
    }
    this.db.transaction(() => {
      t.lastMessage = trimmed
      this.save(t)
      this.event(t, 'origin-message', trimmed)
      if (chat) this.event(t, 'message-submitted', 'Chat host accepted the message.')
    })()
  }
  async readDetails(workspaceId: string, taskId: string): Promise<DelegationTaskDetails> {
    const task = this.get(taskId)
    if (!(await this.canViewWorkspace(workspaceId, task))) throw new Error('Delegation is outside this workspace scope')
    const events = (this.db.prepare(
      'SELECT cursor, task_id AS taskId, kind, text, created_at AS createdAt FROM delegation_events WHERE task_id = ? ORDER BY cursor DESC LIMIT 100'
    ).all(taskId) as DelegationEvent[]).reverse()
    // (taskId, cursor) matches the MCP receipt. Never expose the sender's retry key.
    const executorCursor = this.coordinator.cursor(task, 'executor')
    const requesterCursor = this.coordinator.cursor(task, 'requester')
    for (const event of events) {
      if (event.kind === 'origin-message') event.consumed = executorCursor >= event.cursor
      if (event.kind === 'agent-message') event.consumed = requesterCursor >= event.cursor
    }
    const checkpoints = this.db.prepare(
      "SELECT cursor, text, created_at AS createdAt FROM delegation_events WHERE task_id = ? AND kind = 'checkpoint' ORDER BY cursor DESC LIMIT 50"
    ).all(taskId) as DelegationCheckpoint[]
    const receipts = this.coordinator.receipts(taskId) as DelegationReceipt[]
    let diffSummary: DelegationDiffSummary | null = null
    if (task.path && existsSync(task.path)) {
      try {
        const baseTarget = task.baseSha || 'HEAD'
        const shortstat = await this.git(task.path, ['diff', '--shortstat', baseTarget])
          .catch(() => this.git(task.path, ['diff', '--shortstat', 'HEAD']))
        const statusOut = await this.git(task.path, ['status', '--short']).catch(() => '')
        diffSummary = parseDiffSummary(shortstat, statusOut)
      } catch {
        diffSummary = null
      }
    }
    return { task, events, checkpoints, receipts, diffSummary }
  }
  async preflight(execution: AgentExecution, options?: string | { targetWorkspaceId?: string; objective?: string; branchIntent?: DelegationInput['branchIntent'] }) {
    const origin = this.deps.executions.authenticate(execution.id, execution.token, execution.workspaceId)
    const originProject = await projectIdentity(origin.cwd)
    const targetWorkspaceId = typeof options === 'string' ? options : options?.targetWorkspaceId
    const id = targetWorkspaceId ?? origin.workspaceId
    validateTargetWorkspaceId(id)
    // Do not probe arbitrary foreign paths for an unapproved caller.
    if (id !== origin.workspaceId && !this.coordinator.targets(originProject).some(t => t.workspaceId === id)) {
      throw new MainMessageError(mainMessage('delegation.crossProjectConsentRequired', {}), 'CROSS_PROJECT_CONSENT_REQUIRED')
    }
    const target = this.surfaceProject(id)
    if (!target) throw new Error('Target workspace not found')
    const cwd = id === origin.workspaceId ? origin.cwd : target.rootPath
    const project = cwd === origin.cwd ? originProject : await projectIdentity(cwd)
    this.coordinator.requireRoute(originProject, id, project, false)
    const checkout = await this.gitPlanner.plan({ rootPath: cwd, objective: typeof options === 'object' ? options.objective?.trim() || 'delegated-task' : 'delegated-task',
      taskId: 'preview0', branchIntent: typeof options === 'object' ? options.branchIntent : undefined })
    this.deps.executions.authenticate(origin.id, origin.token, origin.workspaceId)
    this.coordinator.requireRoute(originProject, id, project, false)
    return buildPreflightResult(id, target.name, checkout, this.enabled(originProject), this.enabled(project))
  }
  async adopt(workspaceId: string, taskId: string, paneId: string): Promise<void> {
    let task = this.get(taskId)
    if ((task.originWorkspaceId ?? task.workspaceId) !== workspaceId) throw new Error('Only the origin can reconnect a task')
    const owner = parseSurfaceOwnerId(paneId)
    if (owner.kind === 'thread') {
      if (!this.deps.threadHost) throw new Error('Thread delegation unavailable')
      const source = await this.deps.threadHost.origin(owner.id, workspaceId)
      if (!this.deps.executions.forOwner(owner)) this.deps.executions.register({ owner, workspaceId, cwd: source.cwd })
      if (this.db.prepare("SELECT id FROM delegations WHERE json_extract(payload, '$.destinationThreadId') = ? LIMIT 1").get(owner.id)) throw new Error('A delegated executor cannot adopt an origin role')
    }
    const execution = this.deps.executions.forOwner(owner)
    if (!execution || execution.workspaceId !== workspaceId) throw new Error('Select a running agent in the origin workspace')
    if (this.ownsPane(paneId)) throw new Error('A delegated executor cannot adopt an origin role')
    const requests = this.db.prepare('SELECT request_key, payload_hash FROM coordination_requests WHERE task_id=?')
      .all(taskId) as { request_key: string; payload_hash: string }[]
    const checkRequestAliases = () => {
      for (const request of requests) {
        const existing = this.db.prepare('SELECT task_id FROM coordination_requests WHERE origin_pane=? AND request_key=?')
          .get(paneId, request.request_key) as { task_id: string } | undefined
        if (existing && existing.task_id !== taskId) throw new Error('This terminal already uses the request key for another task; choose another terminal')
      }
    }
    checkRequestAliases()
    const project = await projectIdentity(execution.cwd)
    if (project !== (task.originProjectId ?? task.project)) throw new Error('Wrong project')
    this.coordinator.checkTask(task)
    this.coordinator.initialize(task, ['requester'])
    await this.coordinator.bind(task, 'requester', execution)
    task = this.get(taskId)
    task.originExecutionId = execution.id
    task.originPaneId = execution.paneId
    this.db.transaction(() => {
      checkRequestAliases()
      for (const request of requests) this.db.prepare('INSERT OR IGNORE INTO coordination_requests VALUES (?, ?, ?, ?)')
        .run(paneId, request.request_key, request.payload_hash, taskId)
      this.save(task); this.event(task, 'adopted', 'Origin reconnected with explicit user consent')
    })()
    if (task.admission) this.admission.wait(task.id)
  }
  async details(execution: AgentExecution, id: string) {
    const task = await this.authorize(execution, id)
    return { task, operationId: id, receipts: this.coordinator.receipts(id), results: this.coordinator.results(id),
      checkpoints: this.db.prepare("SELECT cursor, text, created_at AS createdAt FROM delegation_events WHERE task_id = ? AND kind = 'checkpoint' ORDER BY cursor DESC LIMIT 50").all(id),
      operations: this.db.prepare('SELECT operation, generation, state, receipt_json AS receipt, error, started_at AS startedAt, finished_at AS finishedAt FROM delegation_operation_journal WHERE task_id = ? ORDER BY started_at DESC LIMIT 50').all(id),
      cursor: this.coordinator.cursor(task, execution.id === task.originExecutionId ? 'requester' : 'executor') }
  }
  exited(paneId: string): void {
    const task = this.repository.forPane(paneId)
    for (const t of task ? [task] : []) if (isActiveDelegationState(t.state)) {
      t.state = 'interrupted'; this.save(t); this.event(t,'interrupted','Agent process exited without a submitted result.')
    }
  }
  async stop(): Promise<void> { this.closing = true; this.admission.stop(); await Promise.allSettled([...this.pending.values(), ...this.recoveries.values()]) }
}
