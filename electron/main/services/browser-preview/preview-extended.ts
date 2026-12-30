import type { BrowserWindow, WebContents } from 'electron'
import type { ExecutionOwner } from '../execution-registry'
import { executionSignal } from '../execution-registry'
import type { PreviewRequest } from './preview-automation'
import { previewOperations as ops } from './preview-operations'
import { waitForRole, roleDriverStats } from './role-driver'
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

// Only race observations. A dispatched write keeps its guest reservation until it really settles.
async function probeControl(guest: WebContents, code: string, signal: AbortSignal, until: number): Promise<Observed> {
  const unavailable = { reason: 'not_actionable' }
  const remaining = until - performance.now()
  if (signal.aborted || remaining <= 0) return unavailable
  let timer: ReturnType<typeof setTimeout> | undefined
  let stop!: () => void
  const interrupted = new Promise<Observed>(resolve => {
    stop = () => resolve(unavailable)
    timer = setTimeout(stop, remaining)
    signal.addEventListener('abort', stop, { once: true })
  })
  try {
    const probe = guest.executeJavaScriptInIsolatedWorld(999, [{ code }]) as Promise<Observed>
    const result = await Promise.race([probe, interrupted])
    return performance.now() >= until ? unavailable : result
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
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
  preferred?: boolean
  policy: 'ask' | 'allow'
  safeUrl: string
  recheck: () => void
  uncovered: () => Promise<void>
  emit: (event: Omit<BrowserPreviewEvent, 'ownerKey' | 'tabId'>) => void
}

export async function verifyExpected(guest: WebContents,input:PreviewRequest,check:()=>void,owner:ExecutionOwner) {
  return waitForRole(guest,{role:input.expectRole,name:input.expectName,condition:input.expectCondition},check,ops.signal(guest),ops.principal(owner),executionSignal(owner))
}

export async function runExtended(input: PreviewRequest, ctx: Context): Promise<unknown> {
  const { guest, window, sessionId, tabId, execution } = ctx
  const { action, operationId, targetToken } = input
  validatePreview({ ...input })
  if (!isExtension(action) || input.expectedUrl !== ctx.safeUrl) throw Error('Preview stale_target. Inspect again.')
  const scope = { guest, execution, tabId, sessionId, windowId: window.id }
  const generation = ops.signal(guest)
  const life = executionSignal(execution)
  const signal = life ? AbortSignal.any([generation, life]) : generation
  const read = extensionRead(action)
  const check = () => {
    if (signal.aborted) throw Error('Preview cancelled')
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
        automation: { action, state, approvalMs, executionMs: executionStart ? Math.round(performance.now()-executionStart) : 0, elapsedMs: Math.round(performance.now() - start) }
      })
    const finish = (state: string, observed?: Observed) => {
      terminal = state
      return {
        operationId,
        state,
        dispatched: sent,
        verificationRequired: state !== 'verified',
        elapsedMs: Math.round(performance.now() - start),
        approvalMs,
        executionMs: executionStart ? Math.round(performance.now()-executionStart) : 0,
        ...(initial && ctx.counters && !signal.aborted ? {delta: {consoleErrors:ctx.counters().consoleErrors-initial.consoleErrors,networkFailures:ctx.counters().networkFailures-initial.networkFailures}} : {}),
        ...(observed ? { observed } : {})
      }
    }
    try {
      check()
      const url = guest.getURL()
      const formAction=['focus','check','uncheck','doubleClick','typeText','selectOption'].includes(action)
      const classify = (until: number) => probeControl(guest, operationScript(input, targetToken!, true), signal, until)
      // Retry observations only. Never repeat a dispatched mutation.
      const stableControl = async () => {
        const until=performance.now()+1200
        let previous: Observed | undefined
        do {
          check()
          const probe=await classify(until)
          check()
          if(probe.reason && probe.reason!=='not_actionable')return probe
          if(!probe.reason && previous?.rect===probe.rect && previous?.label===probe.label &&
             previous?.routine===probe.routine)return probe
          previous=probe
          await new Promise(resolve=>setTimeout(resolve,32))
        } while(performance.now()<until)
        return {reason:'not_actionable'} as Observed
      }
      const control=formAction?await stableControl():undefined
      check()
      if(control?.reason)return finish(control.reason)
      if (!read || ctx.policy === 'ask') {
        const confirmOnce =
          (!read && ctx.assisted === true) || ctx.policy === 'ask' || (formAction && !control?.routine) || action === 'drag'
        const granted = await previewGrants.authorize({
          previewSessionId: sessionId,
          principal: ops.principal(execution) + '/' + window.id + '/' + (read ? 'read' : 'control'),
          action,
          url,
          fullAccess: ctx.full && !ctx.assisted && ctx.policy === 'allow',
          routineFullAccess: ctx.preferred,
          confirmOnce,
          ask: async (request) => {
            const requestedAt = performance.now()
            notify('waiting')
            const offer = !confirmOnce ? request.origin : undefined
            const decision = await approvalCenter.ask(
              previewDraft({
                requester: requesterFor(execution),
                action,
                page: ctx.safeUrl,
                text: [action, control?.label, input.ref, input.destinationRef, input.seconds, input.option]
                  .filter((item) => item !== undefined)
                  .join(' '),
                ...(offer ? { allowOriginSession: offer } : {})
              }),
              signal
            )
            approvalMs = Math.round(performance.now() - requestedAt)
            if (decision.intent !== 'allow' || signal.aborted) return false
            await ctx.uncovered()
            check()
            return offer && decision.optionId === 'allow-origin-session' ? 'session' : 'once'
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
          if(action==='diagnostics'){
            const report=await guest.executeJavaScriptInIsolatedWorld(999,[{code:operationScript(input,targetToken!)}])
            check()
            if (report.reason) return finish(report.reason)
            acknowledged=true
            return finish('verified',{...report,...initial,worker:roleDriverStats(guest)})
          }
          if(control){
            const fresh=await classify(performance.now() + 1200)
            check()
            if (fresh.reason === 'not_actionable') return finish(fresh.reason)
            if(fresh.reason || fresh.label!==control.label || fresh.routine!==control.routine || fresh.rect!==control.rect)
              return finish('stale_target')
          }
          const post=async(observed:Observed)=>{
            if(input.expectRole && !acknowledged && action!=='drag' && action!=='doubleClick')
              return finish('unverified',observed)
            if(input.expectRole){
              const expected=await verifyExpected(guest,input,check,execution)
              check()
              acknowledged=expected.matched===true
              return finish(expected.reason??(acknowledged?'verified':'not_found'),{...observed,expected})
            }
            return finish(acknowledged?'verified':read?'not_found':'dispatched',observed)
          }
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
            const code = operationScript(input, targetToken!, false, control)
            observed = action === 'drag'
              ? await probeControl(guest, code, signal, performance.now() + 1200)
              : await guest.executeJavaScriptInIsolatedWorld(999, [{ code }])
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
            return await post({})
          }
          acknowledged = Boolean(
            action === 'mediaState' ||
            observed.advanced ||
            observed.stable ||
            observed.positionVerified ||
            observed.matched ||
            observed.selected ||
            observed.moved || observed.focused || observed.changed || observed.typed
          )
          return await post(observed)
        },
        action === 'waitFor' ? 12000 : read ? 5000 : 8000,
        life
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
      if (!guest.isDestroyed() && !signal.aborted) notify(terminal === 'verified' ? 'verified' : 'interrupted')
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
