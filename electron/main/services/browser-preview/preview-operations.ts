import { createHash, randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import type { ExecutionOwner } from '../execution-registry'
import type { PreviewAction } from './preview-contract'
import type { PreviewRequest } from './preview-automation'

interface Binding {
  token: string
  execution: ExecutionOwner
  guest: WebContents
  url: string
  tabId: string
  windowId: number
  sessionId: string
  expires: number
}
interface Timing {
  action: PreviewAction
  state: string
  consoleErrors?: number
  networkFailures?: number
  approvalMs: number
  executionMs: number
  elapsedMs: number
}
interface Receipt {
  token: string
  digest: string
  created: number
  pending: boolean
  result: Promise<unknown>
}
export type BindingScope = Pick<Binding, 'guest' | 'tabId' | 'windowId' | 'execution' | 'sessionId'>

/** References never outlive their document. One live inspection per guest. */
export class PreviewOperations {
  private timings = new WeakMap<ExecutionOwner, Timing[]>()
  record(owner: ExecutionOwner, entry: Timing): void {
    const entries = this.timings.get(owner) ?? []
    entries.push(entry)
    if (entries.length > 20) entries.shift()
    this.timings.set(owner, entries)
  }

  recent(owner: ExecutionOwner): Timing[] {
    return this.timings.get(owner)?.slice() ?? []
  }

  private targets = new WeakMap<WebContents, Binding>()
  private history = new WeakMap<ExecutionOwner, Map<string, Receipt>>()
  private generations = new WeakMap<WebContents, AbortController>()
  private running = new WeakMap<WebContents, symbol>()
  private principals = new WeakMap<ExecutionOwner, string>()

  principal(owner: ExecutionOwner): string {
    let key = this.principals.get(owner)
    if (!key) {
      key = randomUUID()
      this.principals.set(owner, key)
    }
    return key
  }

  unbind(guest: WebContents): void {
    this.targets.delete(guest)
  }

  invalidate(guest: WebContents, documentChanged = false): void {
    this.targets.delete(guest)
    this.generations.get(guest)?.abort()
    this.generations.delete(guest)
    if (documentChanged) this.running.delete(guest)
  }

  signal(guest: WebContents): AbortSignal {
    let controller = this.generations.get(guest)
    if (!controller) {
      controller = new AbortController()
      this.generations.set(guest, controller)
    }
    return controller.signal
  }

  bind(scope: BindingScope): string {
    const token = randomUUID()
    this.targets.set(scope.guest, { ...scope, token, url: scope.guest.getURL(), expires: Date.now() + 300_000 })
    return token
  }

  check(scope: BindingScope, token?: string): void {
    const t = this.targets.get(scope.guest)
    if (
      !t ||
      t.token !== token ||
      t.execution !== scope.execution ||
      t.tabId !== scope.tabId ||
      t.windowId !== scope.windowId ||
      t.sessionId !== scope.sessionId ||
      scope.guest.isDestroyed() ||
      t.url !== scope.guest.getURL() ||
      t.expires <= Date.now()
    )
      throw Error('Preview stale_target. Inspect again.')
  }

  /** The promise includes consent but the guest reservation only covers actual dispatch. */
  once(scope: BindingScope, input: PreviewRequest, run: () => Promise<unknown>): Promise<unknown> {
    this.check(scope, input.targetToken)
    let map = this.history.get(scope.execution)
    if (!map) {
      map = new Map()
      this.history.set(scope.execution, map)
    }
    const now = Date.now()
    for (const [id, row] of map) if (!row.pending && now - row.created >= 300_000) map.delete(id)
    const key = input.operationId!
    const digest = createHash('sha256')
      .update(JSON.stringify(input, Object.keys(input).sort()))
      .digest('hex')
    const prev = map.get(key)
    if (prev) {
      if (prev.digest !== digest) throw Error('Invalid operationId reuse')
      return prev.result
    }
    if (map.size >= 128) throw Error('Preview busy. Operation budget reached.')
    const result = Promise.resolve()
      .then(() => {
        this.check(scope, input.targetToken)
        return run()
      })
      .finally(() => {
        row.pending = false
      })
    const row: Receipt = { token: input.targetToken!, digest, created: now, pending: true, result }
    map.set(key, row)
    return result
  }

  async poll(scope: BindingScope, input: PreviewRequest): Promise<unknown> {
    this.check(scope, input.targetToken)
    const row = this.history.get(scope.execution)?.get(input.operationId!)
    if (!row || row.token !== input.targetToken || Date.now() - row.created >= 300_000)
      throw Error('Preview stale_target. Inspect again.')
    if (row.pending) return { operationId: input.operationId, state: 'pending', verificationRequired: true }
    const result = await row.result
    this.check(scope, input.targetToken)
    return result
  }

  busy(guest: WebContents): boolean {
    return this.running.has(guest)
  }

  async dispatch<T>(guest: WebContents, work: () => Promise<T>, timeout: number, execution?: AbortSignal): Promise<T> {
    if (execution?.aborted) throw Error('Preview cancelled')
    if (this.busy(guest)) throw Error('Preview busy. Inspect before retrying.')
    const generation = this.signal(guest)
    const reservation = Symbol()
    this.running.set(guest, reservation)
    // A cancelled caller stops waiting immediately. The page stays busy until
    // the actual operation settles or the document is replaced.
    const release = (): void => {
      if (this.running.get(guest) === reservation) this.running.delete(guest)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancel!: () => void
    const interrupted = new Promise<never>((_, reject) => {
      cancel = () => reject(Error('Preview cancelled'))
      timer = setTimeout(() => reject(Error('Preview unknown_outcome. Inspect before retrying.')), timeout)
    })
    generation.addEventListener('abort', cancel, { once: true })
    execution?.addEventListener('abort', cancel, { once: true })
    try {
      const task = (async () => {
        try { return await work() } finally { release() }
      })()
      return await Promise.race([task, interrupted])
    } finally {
      clearTimeout(timer)
      generation.removeEventListener('abort', cancel)
      execution?.removeEventListener('abort', cancel)
    }
  }
}
export const previewOperations = new PreviewOperations()
