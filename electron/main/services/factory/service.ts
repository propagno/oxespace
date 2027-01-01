import { FactoryEngine, proofs } from './engine'
import type { ResolveIdentity } from './identity'
import { control, isEffect, runtimeActions, type FactoryHost, type Target } from './runtime'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db'
import type { FactoryAction, FactoryChanged, FactoryEvent, FactoryReceipt, FactorySnapshot } from '../../../../shared/types/factory'
import { digest, ensure, id, validatePlan } from './policy'
import { GLOBAL_ACTIVE_DELEGATION_LIMIT, PROJECT_ACTIVE_DELEGATION_LIMIT } from '../delegation/delegation-helpers'

export interface Scope { workspaceId: string; root: string; owner: string; user: boolean; host?: FactoryHost; confirmed?: Target }
type Input = Record<string, unknown>
const validId = new RegExp(id.pattern)
function key(value: unknown): string {
  ensure(typeof value === 'string' && validId.test(value), 'INVALID_ID')
  return value
}
function fields(input: Input, ...allowed: string[]) {
  ensure(Object.keys(input).every(k => allowed.includes(k) || k === 'workspaceId'), 'INVALID_FIELDS')
}
function actions(s: FactorySnapshot, scope: Scope, owner: string, runtime: boolean) {
  const list: FactoryAction[] = []
  if (scope.user || owner === scope.owner) {
    if (s.state === 'proposed') list.push('request_approval')
    if (s.state === 'awaiting_approval' && scope.user) list.push('approve')
    if (['proposed', 'awaiting_approval'].includes(s.state) || (s.state === 'paused' && ['APPROVED', 'EXECUTION_DISABLED'].includes(s.queue.reasonCode ?? ''))) list.push('revise', 'cancel')
  }
  const base = list.map(action => ({ action, targetId: s.runId, available: true, confirmationRequired: action === 'approve' }))
  return runtime && (scope.user || owner === scope.owner)
    ? [...base, ...runtimeActions(s, scope.user, !!scope.host)] : base
}
export class FactoryService {
  private engine?: FactoryEngine
  get enabled() { return !!this.engine }
  enable() {
    if (this.engine) return
    this.engine = new FactoryEngine(this.db, this.changed, this.supports, this.resolveIdentity)
    this.engine.recover()
  }
  async stop() { await this.engine?.stop() }
  constructor(private db: AppDatabase, private supports: (profile: string, provider: string, model: string) => boolean,
    private changed: (change: FactoryChanged) => void, private resolveIdentity?: ResolveIdentity) {}

  private plan(input: unknown, workspaceId: string) {
    const plan = validatePlan(input, this.supports)
    for (const role of plan.roles) {
      if (role.executor !== 'agent') continue
      ensure(!role.persona || this.resolveIdentity, 'PERSONA_UNAVAILABLE')
      if (this.resolveIdentity) role.briefingHash = this.resolveIdentity(role, workspaceId).hash
    }
    return plan
  }

  private load(scope: Scope, runId: string): FactorySnapshot {
    const row = this.db.prepare('SELECT snapshot,owner FROM factory_runs WHERE id=? AND workspace=? AND root_hash=?')
      .get(runId, scope.workspaceId, digest(scope.root)) as { snapshot: string; owner: string } | undefined
    ensure(row, 'RUN_NOT_FOUND')
    const s: FactorySnapshot = JSON.parse(row.snapshot)
    s.allowedActions = actions(s, scope, row.owner, this.enabled)
    return s
  }

  call(scope: Scope, method: string, input: Input) {
    ensure(input && typeof input === 'object' && key(input.workspaceId) === scope.workspaceId, 'INVALID_SCOPE')
    const json = JSON.stringify(input)
    ensure(Buffer.byteLength(json) <= 16000 && !/(?:gh[pousr]_|github_pat_|sk-|Bearer )[a-zA-Z0-9_-]{16,}|PRIVATE KEY-----|(?:[A-Za-z]:\\\\|\/(?:home|Users)\/)/i.test(json), 'UNSAFE_INPUT')
    if (method === 'validate') {
      fields(input, 'plan')
      const plan = this.plan(input.plan, scope.workspaceId)
      return { valid: true, nodes: plan.nodes.length, roles: plan.roles.length,
        execution: false, missingCheckBindings: plan.nodes.filter(n => n.kind === 'check' && !n.check).map(n => n.id) }
    }
    if (method === 'template') {
      fields(input, 'name')
      const row = this.db.prepare('SELECT plan FROM factory_templates WHERE workspace=? AND root_hash=? AND name=?')
        .get(scope.workspaceId, digest(scope.root), key(input.name)) as { plan: string } | undefined
      ensure(row, 'TEMPLATE_NOT_FOUND')
      return { plan: JSON.parse(row.plan) }
    }
    if (method === 'save_template') {
      fields(input, 'name', 'runId', 'planRevision', 'expectedRevision')
      const run = this.load(scope, key(input.runId))
      ensure(scope.user && run.revision === input.expectedRevision && run.planRevision === input.planRevision, 'STALE_OR_DENIED')
      const name = key(input.name)
      const record = this.db.prepare('SELECT plan FROM factory_plans WHERE run=? AND version=?')
        .get(run.runId, run.planRevision) as { plan: string }
      const plan = JSON.parse(record.plan)
      for (const role of plan.roles) delete role.briefingHash
      const stored = JSON.stringify(plan)
      const params = [scope.workspaceId, digest(scope.root), name]
      this.db.prepare('INSERT OR IGNORE INTO factory_templates VALUES(?,?,?,?)').run(...params, stored)
      const existing = this.db.prepare('SELECT plan FROM factory_templates WHERE workspace=? AND root_hash=? AND name=?')
        .get(...params) as { plan: string }
      ensure(existing.plan === stored, 'TEMPLATE_NAME_CONFLICT')
      return { name, saved: true }
    }
    if (method === 'command') {
      const result = this.db.transaction(() => this.command(scope, input))()
      if (result.fresh) {
        const { workspaceId, runId, revision } = result.receipt
        this.changed({ workspaceId, runId, revision })
        const action = String(input.action)
        if (['start', 'resume', 'retry', 'request_correction', 'cancel', 'reconcile'].includes(action) || isEffect(action)) {
          this.engine?.wake(runId, scope.host, isEffect(action) ? action : undefined)
        }
      }
      return result.receipt
    }
    if (method === 'get') {
      fields(input, 'runId')
      const run = this.load(scope, key(input.runId))
      if (run.candidateSha) run.evidence = proofs(this.db, run)
      return run
    }
    const limit = input.limit ?? 10
    ensure(typeof limit === 'number' && Number.isInteger(limit) && limit >= 1 && limit <= 50, 'INVALID_LIMIT')
    const cursor = input.cursor === undefined ? undefined : key(input.cursor)
    if (method === 'list') {
      fields(input, 'cursor', 'limit')
      const params = [scope.workspaceId, digest(scope.root)]
      const row = cursor && this.db.prepare('SELECT rowid FROM factory_runs WHERE workspace=? AND root_hash=? AND id=?')
        .get(...params, cursor) as { rowid: number } | undefined
      if (cursor && !row) return { items: [], resyncRequired: true }
      const rows = this.db.prepare('SELECT id FROM factory_runs WHERE workspace=? AND root_hash=? AND rowid<? ORDER BY rowid DESC LIMIT 2')
        .all(...params, row ? row.rowid : Number.MAX_SAFE_INTEGER) as { id: string }[]
      return { items: rows.length ? [this.load(scope, rows[0].id)] : [], nextCursor: rows.length > 1 ? rows[0].id : undefined }
    }
    ensure(method === 'events', 'INVALID_METHOD')
    fields(input, 'runId', 'cursor', 'limit')
    const run = this.load(scope, key(input.runId))
    const after = cursor && this.db.prepare('SELECT revision FROM factory_events WHERE run=? AND cursor=?')
      .get(run.runId, cursor) as { revision: number } | undefined
    if (cursor && !after) return { items: [], resyncRequired: true }
    const rows = this.db.prepare('SELECT event FROM factory_events WHERE run=? AND revision>? ORDER BY revision LIMIT ?')
      .all(run.runId, after ? after.revision : 0, limit + 1) as { event: string }[]
    const items: FactoryEvent[] = rows.slice(0, limit).map(r => JSON.parse(r.event))
    return { items, nextCursor: rows.length > limit ? items[items.length - 1].cursor : undefined }
  }

  private command(scope: Scope, input: Input) {
    const request = key(input.requestId)
    const origin = digest([scope.workspaceId, scope.root, scope.user, scope.owner])
    const hash = digest(input)
    const old = this.db.prepare('SELECT digest,receipt FROM factory_events WHERE origin=? AND request=?')
      .get(origin, request) as { digest: string; receipt: string } | undefined
    if (old) {
      ensure(old.digest === hash, 'REQUEST_CONFLICT')
      return { fresh: false, receipt: JSON.parse(old.receipt) as FactoryReceipt }
    }
    const action = key(input.action)
    const at = new Date().toISOString()
    const { workspaceId } = scope
    const proposing = action === 'propose'
    const previous = proposing ? undefined : this.load(scope, key(input.runId))
    if (previous) {
      ensure(previous.revision === input.expectedRevision && previous.planRevision === input.planRevision, 'STALE_REVISION')
      ensure(previous.allowedActions.some(a => a.action === action && a.available), 'ACTION_DENIED')
    }
    fields(input, 'action', 'requestId', ...(previous ? ['runId', 'expectedRevision', 'planRevision'] : []),
      ...(action === 'request_correction' ? ['nodeId', 'candidateSha', 'evidenceId'] : action === 'retry' ? ['nodeId'] : []),
      ...(proposing || action === 'revise' ? ['plan'] : []))
    const runId = previous?.runId ?? randomUUID()
    const revision = (previous?.revision ?? 0) + 1
    const cursor = randomUUID()
    const operationId = randomUUID()
    let s: FactorySnapshot
    let summary = action
    if (!previous || action === 'revise') {
      const plan = this.plan(input.plan, scope.workspaceId)
      summary = previous ? ['title', 'baseRef', 'baseSha', 'nodes', 'roles'].filter(k =>
        digest(Reflect.get(plan, k)) !== digest(k === 'nodes' ? previous.nodes.map(n => ({
          id: n.id, check: n.check, label: n.label, kind: n.kind, roleId: n.roleId, dependsOn: n.dependsOn, codeDependencies: n.codeDependencies
        })) : Reflect.get(previous, k))).join(', ') : 'plan.proposed'
      s = { ...plan, schemaVersion: 1, workspaceId, runId, revision, cursor, planRevision: (previous?.planRevision ?? 0) + 1,
        state: 'proposed', lastEventAt: at, allowedActions: [],
        queue: { waiting: 0, active: 0, projectLimit: PROJECT_ACTIVE_DELEGATION_LIMIT, globalLimit: GLOBAL_ACTIVE_DELEGATION_LIMIT },
        nodes: plan.nodes.map(n => ({ ...n, state: 'waiting', attempt: 0, evidenceIds: [] })),
        gates: plan.nodes.filter(n => n.kind === 'gate').map(n => ({ id: n.id, requirementIds: n.dependsOn,
          required: n.dependsOn.length, approved: 0, evidenceIds: [], reasons: [], state: 'pending' })) }
      if (!previous) this.db.prepare('INSERT INTO factory_runs VALUES(?,?,?,?,?,?)')
        .run(runId, workspaceId, digest(scope.root), scope.owner, JSON.stringify(s), at)
      this.db.prepare('INSERT INTO factory_plans VALUES(?,?,?)').run(runId, s.planRevision, JSON.stringify(plan))
    } else {
      s = { ...previous, lastEventAt: at, cursor, revision,
        state: action === 'request_approval' ? 'awaiting_approval' : action === 'approve' ? 'paused' : previous.state }
      if (action === 'approve') {
        if (this.enabled) ensure(s.nodes.every(n => n.kind !== 'check' || n.check), 'EXPLICIT_CHECK_REQUIRED')
        for (const r of s.roles) if (r.executor === 'agent') {
          ensure(r.agentProfileId && r.provider && r.model && this.supports(r.agentProfileId, r.provider, r.model), 'PROFILE_UNAVAILABLE')
          if (this.resolveIdentity) ensure(this.resolveIdentity(r, workspaceId).hash === r.briefingHash, 'BRIEF_CHANGED')
        }
        s.queue.reasonCode = this.enabled ? 'APPROVED' : 'EXECUTION_DISABLED'
      } else if (isEffect(action)) {
        ensure(scope.host?.live() && scope.confirmed && scope.confirmed.sha === s.candidateSha && !scope.user, 'CONFIRMATION_REQUIRED')
        const existing = this.db.prepare('SELECT target FROM factory_delivery WHERE run=? AND version=? LIMIT 1').get(runId, s.planRevision) as { target: string } | undefined
        ensure(!existing || existing.target === JSON.stringify(scope.confirmed), 'TARGET_CHANGED')
        const registered = this.db.prepare('INSERT OR IGNORE INTO factory_delivery VALUES(?,?,?,?,?,?)')
          .run(operationId, runId, s.planRevision, action, s.candidateSha, JSON.stringify(scope.confirmed))
        ensure(registered.changes, 'RECONCILE_REQUIRED')
        s.queue.reasonCode = 'DELIVERY_IN_PROGRESS'
        const node = s.nodes.find(n => n.kind === (action === 'push' ? 'push' : action === 'create_pr' ? 'pr' : 'merge'))!
        node.state = 'running'
        node.attempt++
      } else if (action !== 'request_approval') {
        if (!scope.user && action !== 'cancel' && action !== 'pause') ensure(scope.host?.live(), 'AUTHORITY_REQUIRED')
        control(s, action, input, action === 'request_correction' ? proofs(this.db, s) : [])
      } else delete s.queue.reasonCode
    }
    s.allowedActions = []
    if (previous) this.db.prepare('UPDATE factory_runs SET snapshot=? WHERE id=?').run(JSON.stringify(s), runId)
    const receipt: FactoryReceipt = { workspaceId, runId, revision, planRevision: s.planRevision, operationId, summary,
      status: action === 'request_approval' ? 'pending_confirmation' : isEffect(action) || ['start', 'resume', 'retry', 'request_correction', 'reconcile'].includes(action) ? 'in_progress' : 'completed' }
    const event: FactoryEvent = { ...receipt, at, cursor, origin: scope.user ? 'user' : 'session',
      kind: ({ propose: 'plan.proposed', revise: 'plan.revised', approve: 'plan.approved', cancel: 'run.cancelled' } as Record<string, string>)[action] ?? (isEffect(action) ? 'delivery.requested' : action === 'request_approval' ? 'approval.requested' : 'run.' + action) }
    this.db.prepare('INSERT INTO factory_events VALUES(?,?,?,?,?,?,?,?)')
      .run(runId, revision, cursor, JSON.stringify(event), origin, request, hash, JSON.stringify(receipt))
    return { fresh: true, receipt }
  }
}
