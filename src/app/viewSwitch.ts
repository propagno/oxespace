import { agentModeEnabled } from './agentMode'
import { useUIStore } from '../store/ui.store'
import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { VIEW_NAMES, type AppView } from '../keyboard/keybindings'
import { announceFocus } from '../keyboard/terminalFocusActions'
import type { Chunk } from '../lib/chunk'
import { useWorkspaceStore } from '../store/workspace.store'
import { useThreadStore } from '../store/thread.store'

/**
 * Switching views (docs/design/motion.md, "Switching views and loading"; F7.2):
 * 1. the mode button is selected and busy at once: that is the first feedback;
 * 2. the current view stays on screen, untouched, while the next view's chunk loads, and the next view replaces it in
 *    one commit; with the chunk already there it renders without suspending, so React's fallback hold (~300 ms) is
 *    never paid;
 * 3. past 300 ms the view commits anyway and shows its own skeleton;
 * 4. a view's chunk starts loading on intent (hover or focus of its button, its shortcut);
 * 5. focus moves into the new view and its name is announced at the commit, not at the click.
 */
export const SKELETON_AFTER_MS = 300
export { VIEW_NAMES }

/** The chunks the lazy views load from; OxeCode is in the entry. Read lazily so this module stays out of their way. */
let viewChunks: Partial<Record<AppView, Chunk<unknown>>> | null = null
let newConversationChunk: Chunk<unknown> | null = null
/** When OxeChat has no conversations yet, App mounts NewConversationScreen directly instead of ThreadGrid. */
function needsNewConversation(): boolean {
  const { selectedId, threads } = useThreadStore.getState()
  return !selectedId && !threads.some(item => !item.archived)
}
async function chunkOf(view: AppView): Promise<Chunk<unknown> | undefined> {
  if (view === 'code') return undefined
  if (!viewChunks) {
    const modeViews = await import('../components/Navigation/ModeViews')
    viewChunks = modeViews.VIEW_CHUNKS
    newConversationChunk = modeViews.NEW_CONVERSATION_CHUNK ?? null
  }
  return viewChunks[view]
}
async function loadView(view: AppView): Promise<void> {
  const main = await chunkOf(view)
  if (view === 'thread' && needsNewConversation() && newConversationChunk) {
    await Promise.all([main?.load(), newConversationChunk.load()])
    return
  }
  await main?.load()
}
/** The chunk when it is already known and loaded, so a warm switch commits in the same task as the click. */
function readyNow(view: AppView): boolean {
  if (view === 'code') return true
  if (!viewChunks?.[view]?.get()) return false
  if (view === 'thread' && needsNewConversation() && newConversationChunk && !newConversationChunk.get()) return false
  return true
}

/** Starts loading a view's chunk (hover, focus); a failure is left for the switch itself to show. */
export function prefetchView(view: AppView): void {
  // After the frame: parsing a view's chunk holds the main thread, and the press that may follow must paint first.
  afterPaint(() => { void loadView(view).catch(() => undefined) })
}

/** Runs `task` once the next frame has painted (#363 CI: a chunk loaded in the click left nothing painted for 1.7 s on a slow CPU). */
function afterPaint(task: () => void): void {
  if (typeof requestAnimationFrame !== 'function') { setTimeout(task, 0); return }
  requestAnimationFrame(() => { setTimeout(task, 0) })
}

/** How long focus and the announcement wait for a slow view's content before moving anyway. */
export const ARRIVE_CAP_MS = 5000
/** The view's work area is still its skeleton (ViewSkeleton), not its content. */
const stillLoading = (host: Element): boolean => host.querySelector('[data-view-skeleton]') !== null

/**
 * Focus goes to the new view's first region, and its name is said once. Focus that is already somewhere on purpose stays:
 * in a dialog the switch opened (OxePod's "Connect in OxeQuery" opens New connection on its Password field), in a menu
 * the person opened meanwhile (Ctrl+2, then View in the menu bar: moving focus would close it, OXE-387), or already
 * inside the new view.
 */
function arrive(view: AppView): void {
  const host = document.querySelector<HTMLElement>(`[data-view="${view}"]`)
  const region = host?.querySelector<HTMLElement>('[data-focus-region], [role="region"], main, section') ?? host
  const active = document.activeElement
  const placed = active instanceof HTMLElement && active !== document.body && (active.closest('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null || host?.contains(active) === true)
  if (region && !placed) {
    if (!region.hasAttribute('tabindex') && !region.matches('button, a, input, textarea, select')) region.setAttribute('tabindex', '-1')
    region.focus({ preventScroll: true })
  }
  announceFocus(VIEW_NAMES[view])
}

/**
 * The view being switched to, while it loads. Kept outside React state on purpose: only the mode buttons read it
 * (usePendingView), so the first feedback re-renders them alone, not the whole window (#363 CI: 218 ms on a slow CPU
 * when it re-rendered App).
 */
let pendingView: AppView | null = null
const pendingListeners = new Set<() => void>()
function setPendingView(view: AppView | null): void {
  if (pendingView === view) return
  pendingView = view
  for (const listener of pendingListeners) listener()
}
const subscribePending = (listener: () => void): (() => void) => { pendingListeners.add(listener); return () => { pendingListeners.delete(listener) } }
/** The view being switched to, while it loads; null otherwise. */
export function usePendingView(): AppView | null {
  return useSyncExternalStore(subscribePending, () => pendingView, () => null)
}

export interface ViewSwitch {
  select: (view: AppView) => void
}

/**
 * `commit` makes `view` the application view (it may do more, such as mounting OxeChat's host). The latest choice
 * wins: switching again while a view loads replaces the pending one.
 */
export function useViewSwitch(current: AppView, commit: (view: AppView) => void): ViewSwitch {
  const target = useRef<AppView | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const handoff = useRef<AbortController | null>(null)
  const arrived = useRef<AppView | null>(null)
  const currentRef = useRef(current)
  const latestCommit = useRef(commit)
  useLayoutEffect(() => { currentRef.current = current; latestCommit.current = commit }, [current, commit])

  const finish = useCallback((view: AppView): void => {
    if (target.current !== view) return
    clearTimeout(timer.current)
    handoff.current?.abort()
    target.current = null
    arrived.current = view
    setPendingView(null)
    if (view === 'thread') {
      if (agentModeEnabled) useUIStore.getState().setThreadSidebarTab('conversations')
      if (currentRef.current === 'code') {
        const { workspaces, activeWorkspaceId } = useWorkspaceStore.getState()
        const activeWorkspace = workspaces.find(workspace => workspace.id === activeWorkspaceId)
        if (activeWorkspace?.rootPath) {
          void useThreadStore.getState().syncActiveCodeWorkspace(activeWorkspace.rootPath).then(synced => {
            if (!synced) return useThreadStore.getState().restoreRegularSelection()
          })
        } else {
          void useThreadStore.getState().restoreRegularSelection()
        }
      } else {
        void useThreadStore.getState().restoreRegularSelection()
      }
    }
    latestCommit.current(view)
  }, [])

  const select = useCallback((view: AppView): void => {
    if (view === current && target.current === null) return
    // Already on its way: a second request (a command that selects again on each render) changes nothing.
    if (view === target.current) return
    clearTimeout(timer.current)
    handoff.current?.abort()
    if (view === current) { target.current = null; setPendingView(null); return }
    target.current = view
    // A loaded destination needs no interim busy frame. Commit in the click
    // task, also invalidating any slower switch still awaiting its import.
    if (readyNow(view)) { finish(view); return }
    // Show the pending button before replacing the current view (#363).
    setPendingView(view)
    timer.current = setTimeout(() => finish(view), SKELETON_AFTER_MS)
    // Query's small shell can fetch in parallel with feedback. Keep the editors,
    // dialogs and other modes off this path. Only commit after the frame, even
    // on an immediate resolution. Consume failures if the user switches away.
    const query = view === 'data' ? loadView(view).catch(() => undefined) : undefined
    const controller = new AbortController()
    handoff.current = controller
    const { signal } = controller
    // Do not split a burst typed into the outgoing terminal. The existing
    // skeleton timer is the hard deadline even if a key is held down.
    let inputTimer: ReturnType<typeof setTimeout> | undefined
    let ready = false
    const commitWhenReady = (): void => {
      ready = true
      if (!signal.aborted && inputTimer === undefined) finish(view)
    }
    if (current === 'code' && view === 'data') {
      document.addEventListener('keydown', event => {
        if (event.target instanceof HTMLElement && event.target.closest('[data-view="code"]') &&
            !event.altKey && !event.metaKey && !event.ctrlKey && event.key.length === 1) {
          clearTimeout(inputTimer)
          inputTimer = setTimeout(() => {
            inputTimer = undefined
            if (ready) commitWhenReady()
          }, 40)
        }
      }, { capture: true, signal })
      signal.addEventListener('abort', () => clearTimeout(inputTimer), { once: true })
    }
    afterPaint(() => {
      if (signal.aborted) return
      if (readyNow(view)) { commitWhenReady(); return }
      // A failed load commits too: the view's error boundary says what went wrong, with Try again.
      void (query ?? loadView(view)).then(commitWhenReady, commitWhenReady)
    })
  }, [current, finish])

  // A hidden xterm can still own the keyboard until the next paint. Move
  // focus in the same commit, without stealing it from a newly opened dialog.
  useLayoutEffect(() => {
    if (current !== 'data' || arrived.current !== current ||
        !document.activeElement?.closest('.workspace-host-hidden')) return
    const host = document.querySelector<HTMLElement>('[data-view="data"]')
    if (!host) return
    if (stillLoading(host)) {
      host.tabIndex = -1
      host.focus({ preventScroll: true })
      return
    }
    arrived.current = null
    arrive(current)
  }, [current])

  // After the commit has painted: focus and announcement, for switches made here (not on start). On the slow path the
  // view committed with its skeleton: they wait for the content (the skeleton's status is the one announcement until
  // then), at most ARRIVE_CAP_MS.
  useEffect(() => {
    if (arrived.current !== current) return
    arrived.current = null
    const view = current
    let observer: MutationObserver | undefined
    let cap: ReturnType<typeof setTimeout> | undefined
    const done = (): void => { observer?.disconnect(); clearTimeout(cap); arrive(view) }
    const frame = requestAnimationFrame(() => {
      const host = document.querySelector(`[data-view="${view}"]`)
      if (!host || !stillLoading(host)) { done(); return }
      observer = new MutationObserver(() => { if (!stillLoading(host)) done() })
      observer.observe(host, { childList: true, subtree: true })
      cap = setTimeout(done, ARRIVE_CAP_MS)
    })
    return () => { cancelAnimationFrame(frame); observer?.disconnect(); clearTimeout(cap) }
  }, [current])

  useEffect(() => () => { clearTimeout(timer.current); handoff.current?.abort(); setPendingView(null) }, [])
  return { select }
}
