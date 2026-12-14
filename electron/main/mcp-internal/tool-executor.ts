import { awaitExecution, executionDuration } from './execution-deadline'
import { executionSignal } from '../services/execution-registry'
import { capabilities, errorResult, type ToolContext, type ToolEntry } from './tool-registry'
import type { ExecutionLedger } from './execution-ledger'
import { approveExternalRead, assertWorkspace, redactToolResult } from './rpc-protection'
import { createToolCallBlocker } from './tool-policy'
import { extractFreshFlag, getToolCachePolicy, type ToolResultCache } from './tool-result-cache'
import { inputError, validOutput } from './contract-validator'
import { dataOf, projectResult, readPage } from './result-projection'
import type { LocalRpcDeps } from './local-rpc-server'
import type { InternalMcpToolCallResult } from '../../../shared/types/mcp-internal'

interface Invocation {
  ctx: ToolContext
  entry: ToolEntry
  args: unknown
  requestId: string
  controller: AbortController
  clientNonce?: string
  deadlineAt?: unknown
  trackDetached: (work: Promise<unknown>) => void
  credentials: Array<string | undefined | null>
  ledger: ExecutionLedger
  cache: ToolResultCache
  deps: LocalRpcDeps
}

function authenticate(ctx: ToolContext) {
  if (!ctx.executionId && !ctx.executionToken) return undefined
  try {
    const auth = ctx.executions?.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
    if (auth) return auth
  } catch { /* Never propagate credential-bearing diagnostics. */ }
  throw new Error(ctx.workspaceId?.startsWith('thread:') ? 'Thread execution could not be verified.' : 'This call requires a live OXESpace terminal.')
}

function publicCode(result: InternalMcpToolCallResult) {
  const payload = dataOf(result) as { code?: unknown; error?: { code?: unknown } } | null
  const code = payload?.code ?? payload?.error?.code
  return typeof code === 'string' && /^[a-z_-]{1,64}$/i.test(code) ? code : 'failed'
}

export async function executeTool(call: Invocation): Promise<InternalMcpToolCallResult> {
  const { ctx, entry, requestId, controller, ledger, clientNonce, credentials, cache, deps } = call
  const { name, inputSchema } = entry.descriptor
  const { fresh, sanitizedArgs } = extractFreshFlag(call.args === undefined ? {} : call.args, Object.hasOwn(inputSchema.properties, 'fresh'))
  const route = capabilities.resolve(entry, sanitizedArgs)
  const write = route?.level !== 'read'
  const actionValue = (sanitizedArgs as {action?: unknown} | null)?.action
  const action = typeof actionValue === 'string' && (inputSchema.properties.action as { enum?: string[] })?.enum?.includes(actionValue) ? actionValue : undefined
  const auth = authenticate(ctx)
  const scope = { workspaceId: ctx.workspaceId, executionId: auth?.id, clientNonce }
  const inputBytes = Buffer.byteLength(JSON.stringify(sanitizedArgs) ?? '')
  const op = ledger.begin({ ...scope, requestId, controller, tool: name, action, inputBytes, write,
    owner: auth?.owner, generation: auth?.generation, rootExecutionId: auth?.rootExecutionId, parentExecutionId: auth?.parentExecutionId })
  const ownerSignal = executionSignal(auth?.owner)
  const abort = () => controller.abort()
  ownerSignal?.addEventListener('abort', abort, { once: true })
  if (ownerSignal?.aborted) abort()
  const { signal } = controller
  const remaining = executionDuration(call.deadlineAt)
  if (!remaining) controller.abort(new Error('deadline'))
  const deadline = setTimeout(() => controller.abort(new Error('deadline')), remaining)
  deadline.unref()
  const unavailable = (message: string, code: string, state: 'denied' | 'rejected' | 'failed' | 'cancelled' | 'timed_out' | 'unknown') => {
    const result = redactToolResult(errorResult(message), credentials)
    result.structuredContent = { operationId: op.operationId, data: { code, message: result.content[0].type === 'text' ? result.content[0].text : code } }
    op.finish({ state, code, bytes: Buffer.byteLength(JSON.stringify(result)) })
    return result
  }
  let started = false
  try {
    signal.throwIfAborted()
    const blocked = createToolCallBlocker(ctx)
    const deny = blocked(name)
    if (deny) return unavailable(deny, 'policy-denied', 'denied')
    const invalid = inputError(route, sanitizedArgs)
    if (invalid) return unavailable(invalid, 'invalid', 'rejected')
    if (auth) ctx.executions?.admitToolCall?.(auth, name, inputBytes)
    else {
      if (!route?.policy.external) return unavailable('This call requires a live OXESpace terminal with an authenticated execution.', 'denied', 'denied')
      op.progress({ state: 'waiting_approval' })
    }
    const root = auth ? undefined : await awaitExecution(signal,
      () => approveExternalRead(ctx, name, sanitizedArgs, clientNonce, deps.externalReadBroker), call.trackDetached)
    if (root && createToolCallBlocker(ctx)(name)) return unavailable('Access revoked.', 'denied', 'denied')
    signal.throwIfAborted()
    ctx.requestId = requestId
    ctx.operationId = op.operationId
    ctx.signal = signal
    ctx.onApproval = approvalId => op.progress({ state: 'waiting_approval', approvalId })
    ctx.operations = { ledger, scope, read: (ref, offset, pageBytes) => readPage(deps.toolOutputRoot, ref, offset, pageBytes) }
    if (name === 'oxespace_capabilities' || name === 'oxespace_tools_search') {
      const offered = ctx.offered
      ctx.offered = new Set([...capabilities.routes.keys()].map(id => id.split('#')[0])
        .filter(candidate => (!!auth || capabilities.externalReads.has(candidate)) &&
          (!offered || offered.has(candidate)) && !blocked(candidate)))
    }
    const cacheCtx = { sessionKey: auth?.id ?? 'external', workspaceScope: auth?.workspaceId ?? ctx.workspaceId!,
      cwd: auth?.canonicalRoot || auth?.cwd || root }
    const policy = getToolCachePolicy(name, sanitizedArgs)
    const cachePolicy = auth && !write && policy?.domain !== 'db' && name !== 'oxespace_capabilities' ? policy : null
    const hit = cachePolicy ? cache.lookup(name, sanitizedArgs, cacheCtx, { fresh }) : null
    op.progress({ state: 'running' })
    started = true
    const raw = hit?.hit ? hit.result : redactToolResult(await awaitExecution(signal,
      () => entry.handler(sanitizedArgs, ctx), call.trackDetached), credentials)
    if (root) await assertWorkspace(ctx, root)
    if (write && auth) cache.invalidateForTool(name, sanitizedArgs, cacheCtx)
    if (signal.aborted && (!write || raw.isError)) signal.throwIfAborted()
    const target = (sanitizedArgs as { workspaceId?: unknown } | null)?.workspaceId
    const retain = auth && ctx.recoveryTool && !blocked(ctx.recoveryTool) && (!target || target === auth.workspaceId) && route?.policy.retain && deps.toolOutputRoot
    const { result, resultRef } = await projectResult(name, sanitizedArgs, raw, op.operationId, retain || undefined, entry.outputLimit, ctx.recoveryTool ?? undefined)
    if (!validOutput(result.structuredContent, entry.descriptor.outputSchema)) return unavailable('Invalid response contract.', 'invalid-output', write ? 'unknown' : 'failed')
    if (cachePolicy && !hit?.hit && !result.isError && !result.structuredContent.truncated) cache.set(name, sanitizedArgs, cacheCtx, cachePolicy, raw)
    const code = result.isError ? publicCode(raw) : undefined
    const jobId = route?.policy.job && !result.isError ? (dataOf(raw) as { jobId?: string })?.jobId : undefined
    op.finish({ state: !code ? 'succeeded' : ['denied', 'access-ceiling', 'no-execution'].includes(code) ? 'denied'
      : code === 'approval-pending' || code === 'invalid' ? 'rejected' : 'failed',
      bytes: Buffer.byteLength(JSON.stringify(result)), cached: !!hit?.hit, resultRef, code, jobId })
    return result
  } catch (error) {
    const uncertain = started && write
    if (uncertain && auth) cache.invalidateForTool(name, sanitizedArgs, {
      workspaceScope: auth.workspaceId, cwd: auth.canonicalRoot || auth.cwd
    })
    if (signal.aborted) {
      const timeout = signal.reason?.message === 'deadline'
      return unavailable(uncertain ? 'Delivery uncertain. Check status before retrying.' : timeout ? 'Timed out.' : 'Cancelled.',
        uncertain ? 'unknown' : timeout ? 'timeout' : 'cancelled', uncertain ? 'unknown' : timeout ? 'timed_out' : 'cancelled')
    }
    return unavailable(error instanceof Error ? error.message : 'Tool execution failed.', uncertain ? 'unknown' : started ? 'failed' : 'denied',
      uncertain ? 'unknown' : started ? 'failed' : 'denied')
  } finally {
    clearTimeout(deadline)
    ownerSignal?.removeEventListener('abort', abort)
  }
}
