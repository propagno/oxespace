import type { ExecutionLedger, OperationScope, OperationSnapshot } from './execution-ledger'
import { domainTool, str, type Args, type DomainAction } from './domain-tool'
import { ActionRefused } from '../services/agent-actions/agent-actions'
import type { ToolContext } from './tool-registry'

export interface OperationAccess {
  ledger: ExecutionLedger
  scope: OperationScope
  read: (ref: string, offset: number, pageBytes?: number) => Promise<unknown>
}

function access(ctx: ToolContext) {
  if (!ctx.operations) throw new ActionRefused('Operations unavailable.', 'unavailable')
  return ctx.operations
}

function receipt(item: OperationSnapshot) {
  const { resultRef, ...snapshot } = item
  return { ...snapshot, retained: !!resultRef }
}

async function owned(args: Args, ctx: ToolContext) {
  const { ledger, scope } = access(ctx)
  const item = ledger.status(str(args, 'operationId', 64)!, scope)
  if (!item) throw new ActionRefused('Operation unavailable.', 'not-found')
  const blocked = (await import('./tool-policy')).toolCallBlocked(item.tool, ctx)
  if (blocked) throw new ActionRefused(blocked, 'denied')
  return item
}

const properties = { operationId: { type: 'string', minLength: 1, maxLength: 64 } }
const required = ['operationId']

const queries = {
  list: {
    level: 'read', description: 'Recent calls.',
    run: async (_args, _scope, ctx) => {
      const { ledger, scope } = access(ctx)
      const allowed = (await import('./tool-policy')).createToolCallBlocker(ctx, undefined, undefined, { recordIncidents: false })
      return ledger.list(scope).filter(item => !allowed(item.tool) && item.operationId !== ctx.operationId).map(receipt)
    }
  },
  status: {
    level: 'read', properties, required, description: 'Call and job status.',
    run: async (args, _scope, ctx) => receipt(await owned(args, ctx))
  },
  result: {
    level: 'read', required, description: 'Resume at nextOffset (bytes).',
    properties: { ...properties, offset: { type: 'integer', minimum: 0 }, pageBytes: { type: 'integer', minimum: 4, maximum: 30000 } },
    run: async (args, _scope, ctx) => {
      const item = await owned(args, ctx)
      if (!item.resultRef) return { available: false, state: item.state, jobId: item.jobId, reason: 'No retained output. Use the original response or job output.' }
      return access(ctx).read(item.resultRef, Number(args.offset ?? 0), args.pageBytes as number | undefined)
    }
  }
} satisfies Record<string, DomainAction>

export const operationReads = domainTool('oxespace_operation_read', 'Read your own MCP receipts and retained output.', queries)
operationReads.descriptor.annotations = { readOnlyHint: true, destructiveHint: false }
export const operationsTool = domainTool('oxespace_operations', 'Manage your MCP calls.', {
  ...queries,
  cancel: {
    level: 'write', properties, required, description: 'Request cancellation. Scripts use oxespace_stop_background_job.',
    run: async (args, _scope, ctx) => {
      const item = await owned(args, ctx)
      const { ledger, scope } = access(ctx)
      return { requested: item.operationId !== ctx.operationId && ledger.cancel(item.operationId, scope), jobId: item.jobId }
    }
  }
})
