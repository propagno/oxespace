import type { ExecutionLedger, OperationScope, OperationSnapshot } from './execution-ledger'
import { domainTool, str, type Args } from './domain-tool'
import { ActionRefused } from '../services/agent-actions/agent-actions'
import type { ToolContext } from './tool-registry'

export interface OperationAccess {
  ledger: ExecutionLedger
  scope: OperationScope
  read: (ref: string, offset: number) => Promise<unknown>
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

export const operationsTool = domainTool('oxespace_operations', 'Inspect your MCP calls, recover result pages or request cancellation. A running job has its own jobId.', {
  list: {
    level: 'read', description: 'Recent calls in this execution.',
    run: async (_args, _scope, ctx) => {
      const { ledger, scope } = access(ctx)
      const allowed = (await import('./tool-policy')).createToolCallBlocker(ctx, undefined, undefined, { recordIncidents: false })
      return ledger.list(scope).filter(item => !allowed(item.tool) && item.operationId !== ctx.operationId).map(receipt)
    }
  },
  status: {
    level: 'read', properties, required, description: 'Read lifecycle and job status.',
    run: async (args, _scope, ctx) => receipt(await owned(args, ctx))
  },
  result: {
    level: 'read', required, description: 'Read the next page of a retained result. Pass nextOffset as offset.',
    properties: { ...properties, offset: { type: 'integer', minimum: 0 } },
    run: async (args, _scope, ctx) => {
      const item = await owned(args, ctx)
      if (!item.resultRef) return { available: false, state: item.state, jobId: item.jobId, reason: 'No retained output. Use the original response or job output.' }
      return access(ctx).read(item.resultRef, Number(args.offset ?? 0))
    }
  },
  cancel: {
    level: 'write', properties, required, description: 'Request cooperative cancellation. Stop a running script with oxespace_stop_background_job.',
    run: async (args, _scope, ctx) => {
      const item = await owned(args, ctx)
      const { ledger, scope } = access(ctx)
      return { requested: item.operationId !== ctx.operationId && ledger.cancel(item.operationId, scope), jobId: item.jobId }
    }
  }
})
