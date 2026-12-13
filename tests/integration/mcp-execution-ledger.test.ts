import { afterEach, describe, expect, it, vi } from 'vitest'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { ExecutionLedger } from '../../electron/main/mcp-internal/execution-ledger'
import { AgentActivity } from '../../electron/main/services/agent-activity/read-model'
import type { BackgroundJob } from '../../shared/types/background'

const scope = { workspaceId: 'ws-1', executionId: 'execution-1' }
const call = { ...scope, requestId: 'request-1', tool: 'oxespace_git', action: 'status', generation: 7,
  owner: { kind: 'thread' as const, id: 'thread-1' } }
let db: AppDatabase
afterEach(() => db?.close())

describe('MCP application execution ledger', () => {
  it('keeps one terminal event, records an ordered trace and protects all lookups by scope', () => {
    db = openInMemoryDatabase()
    const ledger = new ExecutionLedger(db)
    const op = ledger.begin(call)
    op.progress({ state: 'waiting_approval', approvalId: 'approval-1' })
    op.progress({ state: 'running' })
    op.finish({ state: 'succeeded', bytes: 37, cached: true })
    op.finish({ state: 'failed' })
    op.progress({ state: 'running' })
    expect(ledger.status(op.operationId, scope)).toMatchObject({
      state: 'succeeded', sequence: 4, threadId: 'thread-1', generation: 7, approvalId: 'approval-1', cached: true
    })
    expect(ledger.status(op.operationId, { ...scope, executionId: 'unrelated' })).toBeNull()
    expect(ledger.list({ ...scope, workspaceId: 'ws-2' })).toEqual([])
    const rows = db.prepare('SELECT state FROM mcp_operation_events ORDER BY sequence').all()
    expect(rows).toEqual(['received', 'waiting_approval', 'running', 'succeeded'].map(state => ({ state })))
    ledger.listed(8)
    expect(ledger.metrics()).toMatchObject({ calls: 1, cached: 1, bytes: 37, providerTokens: null, announced: 8, listRequests: 1 })
    const activity = new AgentActivity(db)
    expect(activity.mcpTimeline('thread-1')).toMatchObject([{
      operationId: op.operationId, generation: 7, threadId: 'thread-1', payload: { type: 'tool', name: 'oxespace_git', state: 'completed' }
    }])
    expect(activity.mcpTimeline('unrelated')).toEqual([])
  })

  it('does not grant cancellation across sessions and recovers unfinished work as uncertain after restart', () => {
    db = openInMemoryDatabase()
    const ledger = new ExecutionLedger(db)
    const controller = new AbortController()
    const op = ledger.begin({ ...call, controller })
    expect(ledger.cancel(op.operationId, { ...scope, executionId: 'other' })).toBe(false)
    expect(controller.signal.aborted).toBe(false)
    expect(ledger.cancel(op.operationId, scope)).toBe(true)
    expect(controller.signal.aborted).toBe(true)
    expect(ledger.status(op.operationId, scope)?.state).toBe('cancel_requested')
    ledger.dispose()
    const reopened = new ExecutionLedger(db)
    expect(reopened.status(op.operationId, scope)).toMatchObject({ state: 'unknown', terminal: true })
    expect(reopened.cancel(op.operationId, scope)).toBe(false)
  })

  it('never stores raw client nonces, payloads or fabricated external thread identities', () => {
    db = openInMemoryDatabase()
    const ledger = new ExecutionLedger(db)
    const external = { workspaceId: 'ws-1', clientNonce: 'secret-client' }
    const raw = { ...external, requestId: 'request-1', tool: 'oxespace_list_workspaces', arguments: { secret: 'raw-input' } }
    const op = ledger.begin(raw)
    op.finish({ state: 'denied' })
    const text = JSON.stringify(db.prepare('SELECT * FROM mcp_operations').all())
    expect(text).not.toMatch(/secret-client|raw-input|threadId/)
    expect(ledger.list(external)[0]).toMatchObject({ state: 'denied' })
    expect(ledger.list({ ...external, clientNonce: 'other' })).toEqual([])
    expect(ledger.list({ workspaceId: 'ws-1' })).toEqual([])
  })

  it('preserves the job receipt until the background manager reports the actual terminal state', () => {
    db = openInMemoryDatabase()
    const unsubscribe = vi.fn()
    let update!: (job: BackgroundJob) => void
    const ledger = new ExecutionLedger(db, {
      onJobUpdate: (listener: typeof update) => { update = listener; return unsubscribe }, list: () => []
    } as never)
    const op = ledger.begin({ ...call, tool: 'oxespace_run_script' })
    op.finish({ state: 'succeeded', jobId: 'job' })
    expect(ledger.status(op.operationId, scope)).toMatchObject({ state: 'running', terminal: false })
    expect(ledger.cancel(op.operationId, scope)).toBe(false)
    update({ id: 'job', status: 'failed' } as BackgroundJob)
    update({ id: 'job', status: 'exited' } as BackgroundJob)
    expect(ledger.status(op.operationId, scope)).toMatchObject({ state: 'failed', terminal: true })
    ledger.dispose()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })
})
