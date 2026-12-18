import type { BrowserWindow, WebContents } from 'electron'
import type { ExecutionOwner } from '../execution-registry'
import { executionSignal } from '../execution-registry'
import type { PreviewRequest } from './preview-automation'
import { previewOperations as ops } from './preview-operations'
import { waitForRole } from './role-driver'
import { operationScript } from './preview-dom'
import { enabledActions, extensionRead, isExtension, validatePreview } from './preview-contract'
import { previewGrants } from './preview-grants'
import { approvalCenter } from '../approvals'
import { previewDraft } from '../approvals/drafts'
import { requesterFor } from '../approvals/requester'
import type { BrowserPreviewEvent } from '../../../../shared/types/browser-preview'

type Observed = Record<string, unknown> & {
  reason?: string
  from?: { x: number; y: number }
  to?: { x: number; y: number }
}
interface Context {
  guest: WebContents
  window: BrowserWindow
  tabId: string
  sessionId: string
  execution: ExecutionOwner
  counters?: () => { consoleErrors: number; networkFailures: number }
  assisted?: boolean
  full: boolean
  policy: 'ask' | 'allow'
  safeUrl: string
  recheck: () => void
  uncovered: () => Promise<void>
  emit: (event: Omit<BrowserPreviewEvent, 'ownerKey' | 'tabId'>) => void
}

export async function runExtended(input: PreviewRequest, ctx: Context): Promise<unknown> {
  const { guest, window, sessionId, tabId, execution } = ctx
  const { action, operationId, targetToken } = input
  validatePreview({ ...input })
  if (!isExtension(action) || input.expectedUrl !== ctx.safeUrl) throw Error('Preview stale_target. Inspect again.')
  const scope = { guest, execution, tabId, sessionId, windowId: window.id }
  const signal = ops.signal(guest)
  const read = extensionRead(action)
  const check = () => {
    if (signal.aborted || executionSignal(execution)?.aborted) throw Error('Preview cancelled')
    if (!enabledActions().includes(action)) throw Error('Preview unsupported')
    ctx.recheck()
    ops.check(scope, targetToken)
  }
  check()
  if (action === 'operationResult') {
    const existing = await ops.poll(scope, input)
    check()
    return existing
  }
  const operation = ops.once(scope, input, async () => {
    const start = performance.now()
    let approvalMs = 0
    let initial: ReturnType<NonNullable<Context['counters']>> | undefined
    let executionStart = 0
    let terminal = 'interrupted'
    let sent = false
    let acknowledged = false
    const notify = (state: 'waiting' | 'running' | 'verified' | 'interrupted') =>
      ctx.emit({
        type: 'automation',
        automation: { action, state, elapsedMs: Math.round(performance.now() - start) }
      })
    const finish = (state: string, observed?: Observed) => {
      terminal = state
      return {
        operationId,
        state,
        dispatched: sent,
        verificationRequired: state !== 'verified',
        elapsedMs: Math.round(performance.now() - start),
        ...(observed ? { observed } : {})
      }
    }
    try {
      check()
      const url = guest.getURL()
      if (!read || ctx.policy === 'ask') {
        const confirmOnce =
          (!read && ctx.assisted === true) || ctx.policy === 'ask' || action === 'selectOption' || action === 'drag'
        const granted = await previewGrants.authorize({
          previewSessionId: sessionId,
          principal: ops.principal(execution) + '/' + window.id + '/' + (read ? 'read' : 'control'),
          action,
          url,
          routineFullAccess: ctx.full,
          confirmOnce,
          ask: async (request) => {
            const requestedAt = performance.now()
            notify('waiting')
            const offer = !confirmOnce && request.scope === 'action' ? new URL(request.origin).host : undefined
            const life = executionSignal(execution)
            const decision = await approvalCenter.ask(
              previewDraft({
                requester: requesterFor(execution),
                action,
                page: ctx.safeUrl,
                text: [action, input.ref, input.destinationRef, input.seconds, input.option]
                  .filter((item) => item !== undefined)
                  .join(' '),
                ...(offer ? { allowOriginSession: offer } : {})
              }),
              life ? AbortSignal.any([life, signal]) : signal
            )
            approvalMs = Math.round(performance.now() - requestedAt)
            if (decision.intent !== 'allow' || signal.aborted) return false
            await ctx.uncovered()
            check()
            return offer && decision.optionId === 'allow-origin-session' ? 'session' : true
          }
        })
        if (!granted) return finish('denied')
        ctx.emit({
          type: 'grant',
          grant: previewGrants.list(sessionId).find((row) => row.origin === new URL(url).origin) ?? null
        })
      }
      check()
      notify('running')
      return await ops.dispatch(
        guest,
        async () => {
          check()
          initial = ctx.counters?.()
          executionStart = performance.now()
          if (action === 'waitFor' && !['video', 'audio'].includes(input.role!)) {
            const observed = await waitForRole(
              guest,
              input,
              check,
              signal,
              ops.principal(execution),
              executionSignal(execution)
            )
            check()
            acknowledged = observed.matched === true
            return finish(observed.reason ?? (acknowledged ? 'verified' : 'not_found'), {
              ...observed,
              engine: 'playwright'
            })
          }
          const until = Date.now() + 4500
          let observed: Observed
          do {
            check()
            sent = !read && action !== 'drag'
            observed = await guest.executeJavaScriptInIsolatedWorld(999, [
              { code: operationScript(input, targetToken!) }
            ])
            check()
            if (action !== 'waitFor' || observed.reason || observed.matched || Date.now() >= until) break
            await new Promise((resolve) => setTimeout(resolve, 100))
          } while (action === 'waitFor')
          if (observed.reason) {
            if (
              [
                'not_actionable',
                'pause_required',
                'outside_seekable',
                'unsupported',
                'stale_target',
                'media_error',
                'ambiguous_target',
                'scan_limit'
              ].includes(observed.reason)
            )
              sent = false
            return finish(observed.reason)
          }
          if (action === 'drag') {
            const { from, to } = observed
            if (!from || !to) return finish('not_actionable')
            check()
            guest.sendInputEvent({ type: 'mouseMove', ...from })
            sent = true
            guest.sendInputEvent({ type: 'mouseDown', ...from, button: 'left', clickCount: 1 })
            try {
              for (let i = 1; i <= 8; i++) {
                check()
                guest.sendInputEvent({
                  type: 'mouseMove',
                  x: Math.round(from.x + ((to.x - from.x) * i) / 8),
                  y: Math.round(from.y + ((to.y - from.y) * i) / 8),
                  modifiers: ['leftbuttondown']
                })
              }
            } finally {
              if (!guest.isDestroyed()) guest.sendInputEvent({ type: 'mouseUp', ...to, button: 'left', clickCount: 1 })
            }
            return finish('dispatched')
          }
          acknowledged = Boolean(
            action === 'mediaState' ||
            observed.advanced ||
            observed.stable ||
            observed.positionVerified ||
            observed.matched ||
            observed.selected ||
            observed.moved
          )
          return finish(acknowledged ? 'verified' : read ? 'not_found' : 'dispatched', observed)
        },
        action === 'waitFor' ? 12000 : read ? 5000 : 8000
      )
    } catch (error) {
      if (sent) return finish('unknown_outcome')
      throw error
    } finally {
      const end = performance.now()
      const final = ctx.counters?.()
      ops.record(execution, {
        ...(initial && final && !signal.aborted
          ? {
              consoleErrors: final.consoleErrors - initial.consoleErrors,
              networkFailures: final.networkFailures - initial.networkFailures
            }
          : {}),
        action,
        state: terminal,
        approvalMs,
        executionMs: executionStart ? Math.round(end - executionStart) : 0,
        elapsedMs: Math.round(end - start)
      })
      if (!guest.isDestroyed() && !signal.aborted) notify(acknowledged ? 'verified' : 'interrupted')
    }
  })
  if (input.defer) {
    // The original promise remains retrievable. Polling never dispatches work.
    void operation.catch(() => undefined)
    return ops.poll(scope, input)
  }
  const result = await operation
  try {
    check()
  } catch (error) {
    if (!read && result && typeof result === 'object' && 'dispatched' in result && result.dispatched) {
      return { operationId, state: 'unknown_outcome', dispatched: true, verificationRequired: true }
    }
    throw error
  }
  return result
}
