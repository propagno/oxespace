// @vitest-environment node
import { openInMemoryDatabase } from '../../electron/main/db'
import { test, expect } from 'vitest'
import { FactoryService } from '../../electron/main/services/factory/service'
import { factoryTools } from '../../electron/main/mcp-internal/factory-tools'
import type { ToolContext } from '../../electron/main/mcp-internal/tool-registry'
import { factoryPlan } from '../fixtures/factory'

test('authenticated Thread draft journey, unavailable capability, cancellation and child denial', async () => {
  const db = openInMemoryDatabase()
  try {
    db.exec(`INSERT INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at)
      VALUES ('p','p','project','Chat',1,1);
      INSERT INTO thread_project_contexts(project_id,root_path) VALUES ('p','project')`)
    const factory = new FactoryService(db, () => true, () => {})
    const workspace = { id: 'ws', rootPath: 'project' }
    const execution = { id: 'exec', workspaceId: 'thread:p', owner: { kind: 'thread', id: 't1' }, canonicalRoot: workspace.rootPath }
    const ctx = { workspaceId: execution.workspaceId, factory, db,
      workspaceServ: { list: () => [workspace] }, executions: { authenticate: () => execution },
      delegation: { capabilities: async () => ({ taskId: null }) } } as unknown as ToolContext
    const call = async (i: number, action: string, args = {}, context = ctx) => {
      const response = await factoryTools[i].handler({ action, ...args }, context)
      return JSON.parse(String(response.content[0].text))
    }
    expect(await call(0, 'capabilities')).toMatchObject({ ok: true, result: { execution: false } })
    expect(await call(0, 'recommendations', { objective: 'payments' })).toMatchObject({ result: { reason: 'HIGH_RISK_REGRESSION' } })
    expect(await call(1, 'validate', { plan: factoryPlan })).toMatchObject({ ok: true, result: { baseStatus: 'unavailable' } })
    expect(db.prepare('SELECT count(*) AS n FROM factory_runs').get()).toEqual({ n: 0 })
    const proposed = await call(1, 'propose', { requestId: 'draft', plan: factoryPlan })
    expect(proposed).toMatchObject({ ok: true })
    const runId = proposed.result.runId
    const decision = { requestId: 'ask', runId, planRevision: 1, expectedRevision: 1 }
    expect(await call(2, 'request_decision', decision)).toMatchObject({ result: { status: 'pending_confirmation' } })
    expect(await call(2, 'approve', decision)).toMatchObject({ ok: false })
    expect(await call(0, 'get', { runId })).toMatchObject({ result: { state: 'awaiting_approval' } })
    expect(await call(3, 'push', decision)).toMatchObject({ ok: false, message: 'DELIVERY_DISABLED' })
    for (const [i, action, args] of [[0, 'list', {}], [1, 'propose', { plan: factoryPlan, requestId: 'x' }],
      [2, 'cancel', decision], [3, 'create_pr', decision]] as const) {
      expect(await call(i, action, args, { ...ctx, factory: undefined })).toMatchObject({ ok: false })
      expect(await call(i, action, args, { ...ctx, signal: AbortSignal.abort() })).toMatchObject({ ok: false })
      expect(await call(i, action, args, { ...ctx, delegation: { capabilities: async () => ({ taskId: 'child' }) } } as unknown as ToolContext))
        .toMatchObject({ ok: false })
    }
    expect(await call(2, 'cancel', { ...decision, requestId: 'stop', expectedRevision: 2 })).toMatchObject({ ok: true })
    expect(await call(0, 'get', { runId })).toMatchObject({ result: { state: 'cancelled' } })
  } finally { db.close() }
})
