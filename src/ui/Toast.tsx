import { Suspense, useEffect, useState, type ReactElement } from 'react'
import { create } from 'zustand'
import { chunk, lazyFrom } from '../lib/chunk'

export interface ToastInput {
  title: string
  description?: string
  intent?: 'info' | 'success' | 'warning' | 'danger'
  action?: { label: string; run: () => void }
  /** Milliseconds before it closes on its own, overriding the reading-time rule; 0 keeps it until dismissed. */
  duration?: number
  /**
   * Runs only when the person closes the toast (its ✕ or Escape). Never when its time runs out or its action runs:
   * a declined offer is told apart from one that was not seen (T40).
   */
  onDismiss?: () => void
  /**
   * Runs only when its time runs out while shown: never when the person closes it, its action runs, or the code that
   * raised it takes it down (dismissToast). The timer counts only while the toast is not paused (T40).
   */
  onTimeout?: () => void
}
export interface ToastItem extends ToastInput {
  id: number
  /** Same intent, title and description: a repeat merges into the toast already showing. */
  key: string
  /** How many times it was raised while showing. */
  count: number
  /** Resolved milliseconds before it closes (0: stays). */
  timeout: number
}

const MAX_TOASTS = 4
/** Repeats that arrive within this window are announced once, with the final count. */
export const REPEAT_ANNOUNCE_MS = 700
let counter = 0

/** Default auto-dismiss duration for error toasts (explicit `duration: 0` keeps them sticky). */
export const DANGER_TOAST_DURATION_MS = 8_000
/** Upper bound for warning toasts so transient notices do not linger indefinitely. */
export const WARNING_TOAST_MAX_DURATION_MS = 8_000

/**
 * How long a toast stays: 4 s plus about 60 ms per character of title and description, between 4 and 12 s
 * (warnings 5–8 s, errors 8 s). A caller's own `duration` (including `0` for sticky) always wins.
 */
export function toastDuration({ title, description, intent, duration }: ToastInput): number {
  if (duration !== undefined) return Math.max(0, duration)
  if (intent === 'danger') return DANGER_TOAST_DURATION_MS
  const characters = title.length + (description?.length ?? 0)
  if (intent === 'warning') return Math.min(WARNING_TOAST_MAX_DURATION_MS, Math.max(5_000, 4_000 + characters * 60))
  return Math.min(12_000, Math.max(4_000, 4_000 + characters * 60))
}

const keyOf = (toast: ToastInput): string => [toast.intent ?? 'info', toast.title, toast.description ?? ''].join('\u0000')

/** The toasts showing, for the stack (src/ui/ToastStack.tsx). */
export const useToasts = create<{ items: ToastItem[]; push: (toast: ToastInput) => number; dismiss: (id: number) => void }>(set => ({
  items: [],
  push: toast => {
    const key = keyOf(toast)
    let id = 0
    set(state => {
      const same = state.items.find(item => item.key === key)
      if (same) {
        id = same.id
        // A new object restarts its timer; the latest action is the one that runs.
        return { items: state.items.map(item => item === same ? { ...item, ...toast, count: item.count + 1, timeout: toastDuration(toast) } : item) }
      }
      id = ++counter
      return { items: [...state.items, { ...toast, id, key, count: 1, timeout: toastDuration(toast) }].slice(-MAX_TOASTS) }
    })
    return id
  },
  dismiss: id => set(state => ({ items: state.items.filter(item => item.id !== id) }))
}))

/** Shows a short message in the corner. Use for results of actions, not for questions. Repeats merge into one toast with a count. */
export function toast(input: ToastInput): number {
  return useToasts.getState().push(input)
}
export function dismissToast(id: number): void {
  useToasts.getState().dismiss(id)
}

/** The stack is its own chunk: the boot bundle carries only the store above. */
export const TOAST_STACK_CHUNK = chunk(() => import('./ToastStack'))
const ToastStack = lazyFrom(TOAST_STACK_CHUNK, module => module.default)
/** Without requestIdleCallback, the stack loads this long after the first paint. */
export const PRELOAD_FALLBACK_MS = 2_000

/** Loads the stack when the app is idle after its first paint; `ready` runs once it is in. Returns the cancel. */
export function preloadToastStack(ready: () => void): () => void {
  let live = true
  const load = (): void => { void TOAST_STACK_CHUNK.load().then(() => { if (live) ready() }, () => undefined) }
  const idle = (globalThis as { requestIdleCallback?: (run: () => void, options?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void })
  if (idle.requestIdleCallback) {
    const id = idle.requestIdleCallback(load, { timeout: PRELOAD_FALLBACK_MS })
    return () => { live = false; idle.cancelIdleCallback?.(id) }
  }
  const timer = setTimeout(load, PRELOAD_FALLBACK_MS)
  return () => { live = false; clearTimeout(timer) }
}

/**
 * The open modals that host the stack, oldest first (U2). A modal hides everything outside it from assistive tech and
 * blocks its pointer events (Radix) or makes it inert, so a toast's Undo outside it could not be reached.
 */
const useToastHosts = create<{ hosts: number[] }>(() => ({ hosts: [] }))
let nextHost = 1

/**
 * Mount once near the root of the app. The stack mounts at idle after the first paint, or at once when a toast
 * comes first: toasts raised before then (boot errors) wait in the store and show, and are announced, when it mounts.
 *
 * Every modal primitive (Dialog, ModalSurface, ToolPanel) mounts one more with `inModal`. While any is open the stack
 * lives in the newest one, where its buttons can be reached, and the others step aside.
 */
export function Toaster({ inModal = false }: { inModal?: boolean } = {}): ReactElement | null {
  const waiting = useToasts(state => state.items.length > 0)
  const [host] = useState(() => (inModal ? nextHost++ : 0))
  const active = useToastHosts(state => state.hosts.at(-1) ?? 0)
  const [preloaded, setPreloaded] = useState(false)
  useEffect(() => preloadToastStack(() => setPreloaded(true)), [])
  useEffect(() => {
    if (!host) return
    useToastHosts.setState(state => ({ hosts: [...state.hosts, host] }))
    return () => useToastHosts.setState(state => ({ hosts: state.hosts.filter(id => id !== host) }))
  }, [host])
  if (active !== host) return null
  return preloaded || waiting ? <Suspense fallback={null}><ToastStack /></Suspense> : null
}
