import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { ConversationThread, ThreadAttachment, ThreadProjectSummary, ThreadSnapshot } from '../../shared/types/thread'
import type { PreviewElementRef } from '../../shared/types/design-mode'
import { MAX_COMPOSER_CONTEXT_ITEMS, type ComposerContextItem } from '../../shared/types/composer-context'
import { mergeWindowTurns } from './threadWindowTurns'
import { cacheThreadSnapshot, retainThreadSnapshots } from './threadSnapshotCache'
import { reconcileCatalog } from './catalogReads'
import { writeThreadListCache } from './threadListCache'
import { threadConfirmation } from '../../shared/threadConfirmations'
import { createDraftWriter, loadStoredDrafts } from '../utils/threadDrafts'
import { optimistic } from './optimistic'
import { i18n } from '../i18n'
import { SPLIT_RATIO_DEFAULT, clampSplitRatio } from '../components/Threads/threadGridLayout'
import { isSameRootPath } from '../../shared/utils/path'
import { messageFromError } from '../../shared/messages'
import { useWorkspaceStore } from './workspace.store'

function isThreadNotFoundError(cause: unknown): boolean {
  if (messageFromError(cause)?.code === 'thread.notFound') return true
  const text = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''
  return /\bthread\.notFound\b/i.test(text)
}

function isOxeAgentThread(thread?: { projectId?: string } | null): boolean {
  return Boolean(thread?.projectId?.startsWith('oxeagent:'))
}

function dropMissingThread(state: ThreadState, id: string): Partial<ThreadState> {
  const { [id]: _dropped, ...snapshotCache } = state.snapshotCache
  return {
    selectedId: state.selectedId === id ? null : state.selectedId,
    lastRegularSelectedId: state.lastRegularSelectedId === id ? null : state.lastRegularSelectedId,
    snapshot: state.selectedId === id ? null : state.snapshot,
    secondaryId: state.secondaryId === id ? null : state.secondaryId,
    activeCell: state.secondaryId === id ? 'primary' : state.activeCell,
    threads: state.threads.filter(thread => thread.id !== id),
    snapshotCache,
    snapshotCacheOrder: state.snapshotCacheOrder.filter(entry => entry !== id),
    unreadIds: state.unreadIds.filter(entry => entry !== id)
  }
}

function currentPlatform(override?: string): string {
  if (override) return override
  if (typeof window !== 'undefined' && window.oxe?.app?.platform) return window.oxe.app.platform
  if (typeof navigator !== 'undefined' && /Win|Mac/i.test(navigator.platform)) return 'win32'
  return 'linux'
}

/** Matches an OxeCode workspace root to a non-hidden OxeChat project and its latest visible thread. */
function matchCodeWorkspace(
  projects: readonly ThreadProjectSummary[],
  threads: readonly ConversationThread[],
  hiddenProjects: readonly string[],
  rootPath: string,
  platform: string
): { projectId: string | null; thread: ConversationThread | null } {
  const hidden = new Set(hiddenProjects)
  const matchedProject = projects.find(project => !hidden.has(project.projectId) && project.contexts.some(ctx => isSameRootPath(ctx.rootPath, rootPath, platform)))
  const visible = threads.filter(thread => !thread.archived && !hidden.has(thread.projectId) && !isOxeAgentThread(thread))
  const matchedThread = visible.find(thread =>
    (matchedProject && thread.projectId === matchedProject.projectId) || isSameRootPath(thread.rootPath, rootPath, platform)
  ) ?? null
  return { projectId: matchedProject?.projectId ?? matchedThread?.projectId ?? null, thread: matchedThread }
}

// Read once, before the store exists: the writer needs the saved edit times to let old drafts expire.
const storedDrafts = loadStoredDrafts()

interface ThreadState {
  threads: ConversationThread[]; projects: ThreadProjectSummary[]; unavailableProjects: string[]
  selectedId: string | null; lastRegularSelectedId: string | null; snapshot: ThreadSnapshot | null
  secondaryId: string | null; activeCell: 'primary' | 'secondary'
  snapshotCache: Record<string, ThreadSnapshot>; snapshotCacheOrder: string[]
  drafts: Record<string, string>; scrollPositions: Record<string, { top: number; following: boolean }>
  attachments: Record<string, ThreadAttachment[]>
  previewElements: Record<string, PreviewElementRef[]>
  contextItems: Record<string, ComposerContextItem[]>
  expanded: Record<string, boolean>; errors: Record<string, string>; loading: boolean
  /** False until the first load() settles, ok or failed: until then the sidebar paints its cached copy or a skeleton. */
  listLoaded: boolean
  hiddenProjects: string[]
  unreadIds: string[]
  /** Last OxeCode workspace root synced into OxeChat (runtime-only, prevents overriding an explicit chat choice). */
  syncedCodeRootPath: string | null
  /** OxeCode workspace root waiting for the first thread catalog load() to finish. */
  pendingCodeRootPath: string | null
  /** Project matched by the latest OxeCode -> OxeChat sync (used as default target until another thread is picked). */
  syncedProjectId: string | null
  syncActiveCodeWorkspace: (rootPath: string | null, platform?: string) => Promise<boolean>
  /** Restores the last non-OxeAgent conversation when returning to OxeChat from OxeAgents or another surface. */
  restoreRegularSelection: () => Promise<boolean>
  markUnread: (id: string) => void
  markRead: (id: string) => void
  /** A deleted conversation leaves the cached list at once, before the list reloads. */
  dropFromListCache: (id: string) => void
  hideProject: (id: string) => Promise<void>
  restoreProject: (id: string) => Promise<void>
  /** Pin, rename and archive show at once and roll back with a toast when the change is not saved. */
  pinThread: (id: string, pinned: boolean) => Promise<void>
  renameThread: (id: string, title: string) => Promise<void>
  archiveThread: (id: string) => Promise<boolean>
  select: (id: string | null, markRead?: boolean) => Promise<void>
  openSecondary: (id: string) => Promise<void>
  closeSecondary: () => void
  setActiveCell: (cell: 'primary' | 'secondary') => void
  /** The primary column's share of the side-by-side grid, in percent (35–65). */
  splitRatio: number
  setSplitRatio: (ratio: number) => void
  /** Opens a conversation in the focused column: beside the selected one when the secondary column is active. */
  openInActiveCell: (id: string) => Promise<void>
  loadEarlier: (id: string, signal?: AbortSignal) => Promise<number>
  releaseEarlier: (id: string) => void
  load: () => Promise<void>
  refresh: (id: string) => Promise<void>
  refreshSummaries: (ids: string[]) => Promise<void>
  loadProjects: () => Promise<void>
  /** Whether the project catalog was read: the first run needs a catalog known to be empty (OXE-77). */
  projectsState: 'pending' | 'loaded' | 'failed'
  setDraft: (id: string, text: string) => void
  addAttachment: (id: string, attachment: ThreadAttachment) => void
  removeAttachment: (id: string, attachmentId: string) => void
  clearAttachments: (id: string) => void
  addPreviewElement: (id: string, element: PreviewElementRef) => void
  removePreviewElement: (id: string, elementId: string) => void
  clearPreviewElements: (id: string) => void
  addContextItem: (id: string, item: ComposerContextItem) => void
  removeContextItem: (id: string, itemId: string) => void
  clearContextItems: (id: string) => void
  setScroll: (id: string, top: number, following: boolean) => void
  toggle: (id: string) => void
  adopt: (snapshot: ThreadSnapshot) => void
  updateSnapshot: (snapshot: ThreadSnapshot) => void
}
// A view can leave a large snapshot behind without another read (closing a
// split, returning to the welcome screen or selecting a cached conversation).
// Reapply the idle budget at that boundary, retaining active panes unconditionally.
function rebudgetSnapshots(state: ThreadState, primary: string | null, secondary: string | null) {
  const { snapshotCache: snapshots, snapshotCacheOrder: order } = state
  if (!order.length) return {}
  const cache = retainThreadSnapshots({ snapshots, order, pinned: [primary, secondary] }, new Set(order))
  return cache.order.length === order.length ? {} : { snapshotCache: cache.snapshots, snapshotCacheOrder: cache.order }
}

function withSnapshotStatus(state: ThreadState, snapshot: ThreadSnapshot) {
  // Opening a conversation syncs activity only. The list owns titles and ordering.
  const { id, status, lastTurnStatus, lastFailureCode, background, cliActive } = snapshot.thread
  const row = state.threads.find(thread => thread.id === id)
  if (!row || (row.status === status && row.lastTurnStatus === lastTurnStatus && row.lastFailureCode === lastFailureCode &&
    row.background === background && row.cliActive === cliActive)) return state.threads
  return state.threads.map(thread => thread === row
    ? { ...thread, status, lastTurnStatus, lastFailureCode, background, cliActive }
    : thread)
}

// Revisions are ordered only within a single runtime epoch. Late IPC reads must
// not overwrite a newer turn already shown in either the timeline or the list.
function staleSnapshot(state: ThreadState, incoming: ThreadSnapshot): boolean {
  const id = incoming.thread.id
  const held = state.snapshot?.thread.id === id ? state.snapshot : state.snapshotCache[id]
  return Boolean(held?.sync && incoming.sync && held.sync.epoch === incoming.sync.epoch &&
    held.sync.revision > incoming.sync.revision)
}

// A stale failure has no revision. Compare the exact row and window we read
// against, including when the host restarted and its counters went back to 0.
function guardRead(start: ThreadState, id: string) {
  const row = start.threads.find(thread => thread.id === id)
  const held = start.snapshot?.thread.id === id ? start.snapshot : start.snapshotCache[id]
  return (state: ThreadState, result?: ThreadSnapshot): boolean => {
    const current = state.snapshot?.thread.id === id ? state.snapshot : state.snapshotCache[id]
    const latest = state.threads.find(thread => thread.id === id)
    if (result && (result.thread.id !== id || staleSnapshot(state, result))) return false
    if (current?.thread === held?.thread && latest === row) return true
    // Accept proven forward progress, never order snapshots across epochs.
    return Boolean(latest && current?.sync && result?.sync && current.sync.epoch === result.sync.epoch &&
      result.sync.revision > current.sync.revision)
  }
}

// A cursor counts events, not conversation turns. Keep one backward read
// per thread even when a click and the scroll handler fire in the same frame.
export const EARLIER_EVENT_LIMIT = 50
const earlierReads = new Map<string, { request: Promise<number>; signal?: AbortSignal }>()
// Only a paged window can own a retention boundary. Load its helpers on
// first pagination and keep release/refresh synchronous on subsequent reads.
let retention: typeof import('./threadHistoryRetention') | undefined
const refreshVersions = new Map<string, symbol>()
/** One conversation's metadata changed in the list and, when it is open, in its header. */
function patchThread(state: ThreadState, id: string, change: Partial<ConversationThread>): Partial<ThreadState> {
  return { threads: state.threads.map(thread => thread.id === id ? { ...thread, ...change } : thread),
    ...(state.snapshot?.thread.id === id ? { snapshot: { ...state.snapshot, thread: { ...state.snapshot.thread, ...change } } } : {}) }
}
/** The paint-only list copy (OXE-58): what the sidebar would list, written after a live list; never read by the store. */
function saveListCache(state: Pick<ThreadState, 'threads' | 'projects' | 'hiddenProjects'>, without?: string): void {
  const hidden = new Set(state.hiddenProjects)
  writeThreadListCache(state.threads.filter(thread => thread.id !== without && !hidden.has(thread.projectId)),
    state.projects.map(project => hidden.has(project.projectId) && !project.hidden ? { ...project, hidden: true } : project))
}
/** Kill switch for incremental reads: localStorage `oxe.thread.delta` = 'off' falls back to full reads. */
function deltaEnabled(): boolean {
  try { return window.localStorage.getItem('oxe.thread.delta') !== 'off' } catch { return true }
}
// Negotiate on the existing channels. An older main ignores the extra argument
// and returns a full vector, so only the response marker enables sparse merges.
function readThreadWindow(id: string): Promise<ThreadSnapshot> {
  const api = window.oxe.thread!
  let enabled = false
  try { enabled = window.localStorage.getItem('oxe.thread.turnWindow') === '1' } catch { /* storage unavailable */ }
  return enabled && api.history && api.readSince && deltaEnabled() ? api.read(id, 1) : api.read(id)
}

/** How long a conversation switch keeps the current conversation up before showing the next one's skeleton. */
export const CONVERSATION_SKELETON_AFTER_MS = 300
let generation = 0, catalogGeneration = 0, projectGeneration = 0
let prefetchedList: { before: ConversationThread[]; request: Promise<ConversationThread[]> } | null = null
export function warmThreadList(): void {
  const { listLoaded, threads } = useThreadStore.getState()
  if (prefetchedList || catalogGeneration || listLoaded || !window.oxe?.thread?.list) return
  const request = window.oxe.thread.list()
  prefetchedList = { before: threads, request }
  // A speculative read may never get a consumer. Keep rejection observable
  // to a waiting load(), without leaving an unhandled rejected promise.
  void request.catch(() => { if (prefetchedList?.request === request) prefetchedList = null })
}
export const useThreadStore = create<ThreadState>()(persist((set, get) => ({
  threads: [], projects: [], projectsState: 'pending', unavailableProjects: [], selectedId: null, lastRegularSelectedId: null, snapshot: null, secondaryId: null, activeCell: 'primary', splitRatio: SPLIT_RATIO_DEFAULT, snapshotCache: {}, snapshotCacheOrder: [], drafts: storedDrafts.drafts, attachments: {}, previewElements: {}, contextItems: {}, scrollPositions: {}, expanded: {}, errors: {}, loading: false, listLoaded: false, hiddenProjects: [], unreadIds: [], syncedCodeRootPath: null, pendingCodeRootPath: null, syncedProjectId: null,
  syncActiveCodeWorkspace: async (rootPath, platformOverride) => {
    if (!rootPath?.trim()) return false
    const platform = currentPlatform(platformOverride)
    const state = get()
    const existingCurrent = state.threads.find(thread => thread.id === state.selectedId)
    const hasRegularSelection = Boolean(existingCurrent && !existingCurrent.archived && !isOxeAgentThread(existingCurrent))
    if (state.syncedCodeRootPath && isSameRootPath(state.syncedCodeRootPath, rootPath, platform) && hasRegularSelection) return false
    if (!state.listLoaded && state.threads.length === 0 && state.projects.length === 0) {
      set({ pendingCodeRootPath: rootPath })
      return false
    }
    const matched = matchCodeWorkspace(state.projects, state.threads, state.hiddenProjects, rootPath, platform)
    if (!matched.projectId && !matched.thread) {
      set({ syncedCodeRootPath: rootPath, pendingCodeRootPath: null })
      return false
    }
    const projectId = matched.projectId
    set(current => ({
      syncedCodeRootPath: rootPath,
      pendingCodeRootPath: null,
      syncedProjectId: projectId,
      ...(projectId ? { expanded: { ...current.expanded, [projectId]: true } } : {})
    }))
    const currentThread = get().threads.find(thread => thread.id === get().selectedId)
    const alreadyInProject = Boolean(currentThread && !currentThread.archived && !isOxeAgentThread(currentThread) && (
      (projectId && currentThread.projectId === projectId) || isSameRootPath(currentThread.rootPath, rootPath, platform)
    ))
    if (!alreadyInProject && matched.thread) await get().select(matched.thread.id)
    return true
  },
  restoreRegularSelection: async () => {
    const state = get()
    const current = state.selectedId ? state.threads.find(thread => thread.id === state.selectedId) : undefined
    const currentSnapshot = state.snapshot?.thread
    const currentIsRegular = Boolean(
      state.selectedId && (
        (current && !current.archived && !isOxeAgentThread(current)) ||
        (!current && currentSnapshot?.id === state.selectedId && !currentSnapshot.archived && !isOxeAgentThread(currentSnapshot))
      )
    )
    if (currentIsRegular) return false
    const hidden = new Set(state.hiddenProjects)
    const visibleRegular = state.threads.filter(thread => !thread.archived && !hidden.has(thread.projectId) && !isOxeAgentThread(thread))
    let target = state.lastRegularSelectedId
      ? visibleRegular.find(thread => thread.id === state.lastRegularSelectedId)
      : undefined
    if (!target) {
      const wsState = useWorkspaceStore.getState()
      const activeRoot = wsState.workspaces.find(workspace => workspace.id === wsState.activeWorkspaceId)?.rootPath
      if (activeRoot) target = matchCodeWorkspace(state.projects, state.threads, state.hiddenProjects, activeRoot, currentPlatform()).thread ?? undefined
    }
    target ??= visibleRegular[0]
    if (!target) {
      if (current && isOxeAgentThread(current)) await get().select(null, false)
      return false
    }
    await get().select(target.id, false)
    return true
  },
  markUnread: id => set(state => ({ unreadIds: [...new Set([...state.unreadIds, id])] })),
  markRead: id => set(state => ({ unreadIds: state.unreadIds.filter(value => value !== id) })),
  dropFromListCache: id => { if (get().listLoaded) saveListCache(get(), id) },
  hideProject: async id => {
    const change = optimistic(set, get, state => ({ hiddenProjects: [...new Set([...state.hiddenProjects, id])] }), async () => { await window.oxe.thread!.setProjectHidden(id, true); return true },
      { rollbackMessage: i18n.t('thread:store.removeProjectFailed'), revert: state => ({ hiddenProjects: state.hiddenProjects.filter(value => value !== id) }) })
    // The project's rows leave the cached list at once; a rollback puts them back.
    if (get().listLoaded) saveListCache(get())
    const saved = await change
    if (!saved && get().listLoaded) saveListCache(get())
    if (saved && get().snapshot?.thread.projectId === id) await get().select(null)
  },
  restoreProject: async id => {
    await optimistic(set, get, state => ({ hiddenProjects: state.hiddenProjects.filter(value => value !== id) }), () => window.oxe.thread!.setProjectHidden(id, false),
      { rollbackMessage: i18n.t('thread:store.restoreProjectFailed'), revert: state => ({ hiddenProjects: [...new Set([...state.hiddenProjects, id])] }) })
  },
  pinThread: async (id, pinned) => {
    const saved = await optimistic(set, get, state => patchThread(state, id, { pinned }), async () => { await window.oxe.thread!.pin(id, pinned); return true },
      { rollbackMessage: pinned ? i18n.t('thread:store.pinFailed') : i18n.t('thread:store.unpinFailed'), revert: state => patchThread(state, id, { pinned: !pinned }) })
    if (saved) await get().refresh(id)
  },
  renameThread: async (id, title) => {
    const previous = get().threads.find(thread => thread.id === id)?.title
    if (previous === undefined || !window.oxe.thread?.command) return
    const saved = await optimistic(set, get, state => patchThread(state, id, { title }), async () => { await window.oxe.thread!.command!(id, `/rename ${title}`); return true },
      { rollbackMessage: i18n.t('thread:store.renameFailed'), revert: state => patchThread(state, id, { title: previous }) })
    if (saved) await get().refresh(id)
  },
  archiveThread: async id => {
    if (!window.oxe.thread?.command) return false
    const change = optimistic(set, get, state => patchThread(state, id, { archived: true }), async () => { await window.oxe.thread!.command!(id, threadConfirmation('archive').command); return true },
      { rollbackMessage: i18n.t('thread:store.archiveFailed'), revert: state => patchThread(state, id, { archived: false }) })
    // The archived row leaves the cached list at once; a rollback puts it back.
    if (get().listLoaded) saveListCache(get())
    const saved = await change
    if (!saved && get().listLoaded) saveListCache(get())
    // The catalog reload moves the selection off the archived conversation.
    if (saved) await get().load()
    return saved === true
  },
  select: async (id, markRead = true) => {
    const version = ++generation
    const cached = id ? get().snapshotCache[id] ?? null : null
    // A conversation not in the cache: the row is selected at once, and the current conversation stays on screen
    // until the next one has loaded; past 300 ms the view shows its skeleton (docs/design/motion.md, F7.2).
    const keep = !cached && id !== null && get().snapshot !== null
    // Only the conversation this switch kept is taken down: one that arrived another way (adopt, a newer select)
    // stays (#363 CI: a timer from an earlier switch cleared a conversation shown since).
    // The very snapshot object kept, not just its id: a store reset or a refresh of that conversation since is not this
    // switch's to take down (#363 CI: a timer left from an earlier test cleared a fresh fixture with the same id).
    const kept = keep ? get().snapshot : null
    if (keep) setTimeout(() => { if (version === generation && get().selectedId === id && get().snapshot === kept) set(state => ({ snapshot: null, ...rebudgetSnapshots(state, id, state.secondaryId) })) }, CONVERSATION_SKELETON_AFTER_MS)
    set(state => {
      const target = id ? state.threads.find(thread => thread.id === id) : null
      const keepSynced = !id || (target && target.projectId === state.syncedProjectId)
      const nextRegularSelectedId = id && target && !isOxeAgentThread(target) ? id : state.lastRegularSelectedId
      return { ...(!keep && state.selectedId !== id ? rebudgetSnapshots(state, id, state.secondaryId) : {}),
        selectedId: id, lastRegularSelectedId: nextRegularSelectedId, snapshot: keep ? state.snapshot : cached, syncedProjectId: keepSynced ? state.syncedProjectId : null, unreadIds: id && markRead ? state.unreadIds.filter(value => value !== id) : state.unreadIds, errors: Object.fromEntries(Object.entries(state.errors).filter(([key]) => key !== 'selection')),
        ...(state.secondaryId === id ? { secondaryId: null, activeCell: 'primary' as const } : {}) }
    })
    if (!id) return
    const accepts = guardRead(get(), id)
    try {
      const snapshot = await readThreadWindow(id)
      if (version === generation) set(state => {
        if (!accepts(state, snapshot)) return state
        const cache = cacheThreadSnapshot({ snapshots: state.snapshotCache, order: state.snapshotCacheOrder, pinned: [state.selectedId, state.secondaryId] }, snapshot)
        const nextRegularSelectedId = !isOxeAgentThread(snapshot.thread) ? snapshot.thread.id : state.lastRegularSelectedId
        const threads = withSnapshotStatus(state, snapshot)
        return { threads, snapshot, lastRegularSelectedId: nextRegularSelectedId, snapshotCache: cache.snapshots, snapshotCacheOrder: cache.order }
      })
    }
    catch (cause) {
      if (version !== generation || !accepts(get())) return
      if (isThreadNotFoundError(cause)) { set(state => dropMissingThread(state, id)); return }
      set({ errors: { ...get().errors, selection: i18n.t('thread:store.openFailed') } })
    }
  },
  openSecondary: async id => {
    // The selected conversation is already on screen; a second copy beside it shows nothing new.
    if (id === get().selectedId) return
    const cached = get().snapshotCache[id]
    if (cached) { set(state => ({ ...rebudgetSnapshots(state, state.selectedId, id), secondaryId: id, activeCell: 'secondary', unreadIds: state.unreadIds.filter(value => value !== id) })); return }
    const accepts = guardRead(get(), id)
    let snapshot: ThreadSnapshot
    try { snapshot = await readThreadWindow(id) }
    catch (cause) {
      if (!accepts(get())) return
      if (isThreadNotFoundError(cause)) { set(state => dropMissingThread(state, id)); return }
      throw cause
    }
    if (!get().threads.some(thread => thread.id === id)) throw Error(i18n.t('thread:store.gone'))
    set(state => {
      if (state.selectedId === id) return state
      if (!accepts(state, snapshot)) {
        if (!state.snapshotCache[id]) return state
        snapshot = state.snapshotCache[id]
      }
      const cache = cacheThreadSnapshot({ snapshots: state.snapshotCache, order: state.snapshotCacheOrder, pinned: [state.selectedId, id] }, snapshot)
      return { threads: withSnapshotStatus(state, snapshot), secondaryId: id, activeCell: 'secondary', unreadIds: state.unreadIds.filter(value => value !== id), snapshotCache: cache.snapshots, snapshotCacheOrder: cache.order }
    })
  },
  closeSecondary: () => set(state => ({
    ...rebudgetSnapshots(state, state.selectedId, null), secondaryId: null, activeCell: 'primary'
  })),
  setActiveCell: activeCell => set(state => ({ activeCell: activeCell === 'secondary' && !state.secondaryId ? 'primary' : activeCell })),
  setSplitRatio: ratio => set({ splitRatio: clampSplitRatio(ratio) }),
  openInActiveCell: async id => {
    const state = get()
    if (state.activeCell !== 'secondary' || !state.secondaryId) { await state.select(id); return }
    // The selected conversation is already in the primary column: focus it there instead of a second copy.
    if (id === state.selectedId) { set({ activeCell: 'primary' }); return }
    await state.openSecondary(id)
  },
  releaseEarlier: id => set(state => {
    const current = state.selectedId === id ? state.snapshot : state.secondaryId === id ? state.snapshotCache[id] : undefined
    if (!retention || current?.thread.id !== id || earlierReads.has(id)) return state
    const snapshot = retention.releaseEarlierPages(current)
    if (current === snapshot) return state
    const cache = cacheThreadSnapshot({ snapshots: state.snapshotCache, order: state.snapshotCacheOrder, pinned: [state.selectedId, state.secondaryId] }, snapshot)
    return { ...(state.selectedId === id ? { snapshot } : {}), snapshotCache: cache.snapshots, snapshotCacheOrder: cache.order }
  }),
  loadEarlier: async (id, signal) => {
    if (signal?.aborted) return 0
    const pending = earlierReads.get(id)
    if (pending && !pending.signal?.aborted) return pending.request
    const state = get()
    const current = state.selectedId === id ? state.snapshot : state.snapshotCache[id]
    if (current?.thread.id !== id || !current.page?.hasMore || current.page.before === undefined || !window.oxe.thread?.history) return 0
    const before = current.page.before
    const request: Promise<number> = (current.turnWindow
      ? window.oxe.thread.history(id, before, EARLIER_EVENT_LIMIT, current.turnWindow)
      : window.oxe.thread.history(id, before, EARLIER_EVENT_LIMIT)).then(async page => {
      // Let navigation and incoming stream updates run before rebuilding the
      // timeline. Re-read the live window after yielding, never before.
      if (current.turnWindow && !signal?.aborted) {
        retention ??= await import('./threadHistoryRetention')
        await new Promise<void>(resolve => setTimeout(resolve, 0))
      }
      if (signal?.aborted) return 0
      const latest = get()
      const previous = latest.selectedId === id ? latest.snapshot : latest.snapshotCache[id]
      if (previous?.thread.id !== id || previous.page?.before !== before || previous.sync?.epoch !== current.sync?.epoch) return 0
      if (latest.selectedId !== id && latest.secondaryId !== id) return 0
      if (current.turnWindow !== previous.turnWindow || (previous.turnWindow && !page.turns)) return 0
      if (page.epoch !== undefined && previous.sync?.epoch !== page.epoch) return 0
      const snapshot: ThreadSnapshot = {
        ...previous,
        // A page can overlap a turn updated while its request was in flight.
        ...(previous.turnWindow && { turns: mergeWindowTurns(previous.turns ?? [], page.turns!) }),
        thread: page.hasMore ? previous.thread : { ...previous.thread, cliNotice: undefined, nativeHistoryCursor: undefined },
        events: page.events.length ? [...page.events, ...previous.events] : previous.events,
        // A live turn may have arrived during the read. Retain its sync cursor
        // and tail length so the next delta does not require a full refresh.
        page: {
          ...(page.before !== undefined ? { before: page.before } : {}),
          ...(previous.page.live !== undefined ? { live: previous.page.live } : {}),
          hasMore: page.hasMore, total: Math.max(previous.page.total, page.total)
        }
      }
      retention?.rememberEarlierPage(previous, snapshot)
      const cache = cacheThreadSnapshot({ snapshots: latest.snapshotCache, order: latest.snapshotCacheOrder, pinned: [latest.selectedId, latest.secondaryId] }, snapshot)
      set({ ...(latest.selectedId === id ? { snapshot } : {}), snapshotCache: cache.snapshots, snapshotCacheOrder: cache.order })
      return page.events.length
    }).finally(() => {
      if (earlierReads.get(id)?.request === request) earlierReads.delete(id)
    })
    earlierReads.set(id, { request, signal })
    return request
  },
  loadProjects: async () => {
    const version = ++projectGeneration
    if (!window.oxe?.thread?.projects) { set({ projectsState: 'loaded' }); return }
    try {
      const catalog = await window.oxe.thread.projects()
      if (version === projectGeneration) set(state => ({ projectsState: 'loaded', projects: catalog.projects, unavailableProjects: catalog.unavailable, hiddenProjects: catalog.projects.filter(project => project.hidden).map(project => project.projectId), errors: Object.fromEntries(Object.entries(state.errors).filter(([key]) => key !== 'projects')) }))
      if (version === projectGeneration && get().listLoaded) saveListCache(get())
    } catch { if (version === projectGeneration) set(state => ({ projectsState: state.projectsState === 'loaded' ? 'loaded' : 'failed', errors: { ...state.errors, projects: i18n.t('thread:store.projectsFailed') } })) }
  },
  load: async () => {
    const version = ++catalogGeneration
    const pendingList = prefetchedList
    prefetchedList = null
    const before = pendingList?.before ?? get().threads
    set({ loading: true })
    let threads: ConversationThread[], errors: Record<string, string> = {}, failed = false
    try { threads = await (pendingList?.request ?? window.oxe.thread!.list()) }
    catch { failed = true; errors = { catalog: i18n.t('thread:store.catalogFailed') }; threads = get().threads }
    if (version !== catalogGeneration) return
    // Merge by identity in one publication. In particular, a delayed full
    // list must not undo a hidden summary, a removal or an optimistic edit.
    threads = reconcileCatalog(before, get().threads, threads).slice().sort((a, b) => b.updatedAt - a.updatedAt)
    const valid = new Set(threads.map(t => t.id))
    // A failed list can fall back to an empty or partial cache at startup.
    // Only an authoritative removal should trigger the debounced draft writer.
    const drafts = get().drafts
    const keepDraft = (id: string) => valid.has(id) || id.startsWith('new:')
    const pruneDrafts = !failed && Object.keys(drafts).some(id => !keepDraft(id))
    const cache = retainThreadSnapshots({ snapshots: get().snapshotCache, order: get().snapshotCacheOrder, pinned: [get().selectedId, get().secondaryId] }, valid)
    const secondaryId = get().secondaryId && valid.has(get().secondaryId!) ? get().secondaryId : null
    set({ threads, errors: { ...errors, ...(get().errors.projects ? { projects: get().errors.projects } : {}) }, loading: false, listLoaded: true,
      unreadIds: get().unreadIds.filter(id => valid.has(id)),
      secondaryId,
      activeCell: secondaryId ? get().activeCell : 'primary',
      snapshotCache: cache.snapshots, snapshotCacheOrder: cache.order,
      drafts: pruneDrafts ? Object.fromEntries(Object.entries(drafts).filter(([id]) => keepDraft(id))) : drafts,
      attachments: Object.fromEntries(Object.entries(get().attachments).filter(([id]) => valid.has(id))),
      previewElements: Object.fromEntries(Object.entries(get().previewElements).filter(([id]) => valid.has(id))),
      contextItems: Object.fromEntries(Object.entries(get().contextItems).filter(([id]) => valid.has(id))),
      scrollPositions: Object.fromEntries(Object.entries(get().scrollPositions).filter(([id]) => valid.has(id))) })
    // A failed load keeps the copy it has; a fresh list replaces it.
    if (!failed) saveListCache(get())
    const visible = threads.filter(t => !t.archived && !get().hiddenProjects.includes(t.projectId))
    let selected = visible.find(t => t.id === get().selectedId)
    const pendingRoot = get().pendingCodeRootPath
    if (pendingRoot) {
      const platform = currentPlatform()
      const matched = matchCodeWorkspace(get().projects, threads, get().hiddenProjects, pendingRoot, platform)
      set(state => ({
        pendingCodeRootPath: null,
        syncedCodeRootPath: pendingRoot,
        ...(matched.projectId ? { syncedProjectId: matched.projectId, expanded: { ...state.expanded, [matched.projectId]: true } } : {})
      }))
      if (matched.thread && (!selected || (selected.projectId !== matched.projectId && !isSameRootPath(selected.rootPath, pendingRoot, platform)))) {
        selected = matched.thread
      }
    } else if (!selected) {
      const wsState = useWorkspaceStore.getState()
      const activeRoot = wsState.workspaces.find(w => w.id === wsState.activeWorkspaceId)?.rootPath
      if (activeRoot) {
        const matched = matchCodeWorkspace(get().projects, threads, get().hiddenProjects, activeRoot, currentPlatform())
        if (matched.projectId) set(state => ({ syncedCodeRootPath: activeRoot, syncedProjectId: matched.projectId, expanded: { ...state.expanded, [matched.projectId!]: true } }))
        if (matched.thread) selected = matched.thread
      }
    }
    selected ??= visible[0]
    if (selected?.id !== get().selectedId || !get().snapshot) await get().select(selected?.id ?? null, selected?.id !== get().selectedId)
    else await get().refresh(selected.id)
  },
  refreshSummaries: async ids => {
    const before = get().threads
    const requested = new Set(ids)
    const originals = new Map(before.filter(t => requested.has(t.id)).map(t => [t.id, t]))
    const rows = await window.oxe.thread!.list(ids)
    const byId = new Map(rows.map(thread => [thread.id, thread]))
    const approvals: string[] = []
    set(state => {
      // A selection made mid-flight owns its own, newer read. Never replace it
      // with a summary or overwrite an optimistic rename/pin.
      let next = state
      const invalidate = new Set<string>()
      for (const thread of state.threads) {
        const id = thread.id
        if (originals.get(id) !== thread || state.selectedId === id || state.secondaryId === id || state.snapshot?.thread.id === id) continue
        if (!byId.has(id)) next = { ...next, ...dropMissingThread(next, id) }
        else invalidate.add(id)
      }
      if (!invalidate.size) return next
      const threads = next.threads.map(previous => {
        if (!invalidate.has(previous.id)) return previous
        const metadata = byId.get(previous.id)!
        if (metadata.status === 'approval') approvals.push(previous.id)
        return metadata.status === 'running' || metadata.status === 'approval' ? { ...metadata, updatedAt: previous.updatedAt } : metadata
      })
      // A hidden snapshot can miss both old edits and a terminal event. Drop
      // that reconstructible copy so reopening never paints a stale approval.
      const order = next.snapshotCacheOrder.filter(id => !invalidate.has(id))
      if (order.length === next.snapshotCacheOrder.length) return { ...next, threads }
      const snapshotCache = { ...next.snapshotCache }
      for (const id of invalidate) delete snapshotCache[id]
      return { ...next, threads, snapshotCache, snapshotCacheOrder: order }
    })
    // The global notice needs the exact request and its impact. Only fetch those
    // windows, serially within this scheduler slot, even if they were never opened.
    for (const id of approvals) {
      const state = get()
      if (state.selectedId !== id && state.secondaryId !== id && state.threads.some(t => t.id === id && t.status === 'approval')) await state.refresh(id)
    }
  },
  refresh: async id => {
    const accepts = guardRead(get(), id)
    const refreshVersion = Symbol()
    refreshVersions.set(id, refreshVersion)
    const version = generation
    try {
      let snapshot: ThreadSnapshot | null = null, incremental = false
      const held = get().selectedId === id ? get().snapshot : get().snapshotCache[id]
      if (held?.thread.id === id && held.sync && held.page?.live !== undefined && window.oxe.thread?.readSince && deltaEnabled()) {
        try {
          const delta = await window.oxe.thread.readSince(id, { ...held.sync, ...(held.turns && { turnPatches: true }) })
          const deltaModule = delta.ok ? await import('./threadDelta') : null
          const current = get().selectedId === id ? get().snapshot : get().snapshotCache[id]
          // Apply only onto the exact window the cursor described.
          if (delta.ok && deltaModule && current?.sync?.epoch === held.sync.epoch && current.sync.revision === held.sync.revision) {
            snapshot = deltaModule.applyThreadDelta(current, delta)
            incremental = snapshot !== null
          }
        } catch (cause) { if (isThreadNotFoundError(cause)) throw cause /* Fall back to a full read. */ }
      }
      if (refreshVersions.get(id) !== refreshVersion) return
      snapshot ??= await readThreadWindow(id)
      const resolved = snapshot
      set(state => {
        if (refreshVersion !== refreshVersions.get(id) || !state.threads.some(t => t.id === id)) return state
        const previous = state.threads.find(t => t.id === id)!
        if (!accepts(state, resolved)) return state
        const snapshot = resolved
        // Keep sidebar order stable during a streamed turn.
        const metadata = snapshot.thread.status === 'running' || snapshot.thread.status === 'approval' ? { ...snapshot.thread, updatedAt: previous.updatedAt } : snapshot.thread
        const sidebarSame = previous.title === metadata.title && previous.status === metadata.status && previous.pinned === metadata.pinned && previous.archived === metadata.archived && previous.updatedAt === metadata.updatedAt && previous.lastTurnStatus === metadata.lastTurnStatus && previous.lastFailureCode === metadata.lastFailureCode && previous.model === metadata.model && previous.mode === metadata.mode && (previous.background === metadata.background || JSON.stringify(previous.background) === JSON.stringify(metadata.background)) && previous.ownedWorktree?.branch === metadata.ownedWorktree?.branch && previous.projectId === metadata.projectId && previous.rootPath === metadata.rootPath && previous.cliActive === metadata.cliActive
        const nextThreads = sidebarSame ? state.threads : state.threads.map(t => t.id === id ? metadata : t)
        if (version !== generation || state.selectedId !== id) {
          const keepInCache = snapshot.thread.status === 'approval' || state.selectedId === id || state.secondaryId === id || Boolean(state.snapshotCache[id])
          if (!keepInCache) return nextThreads === state.threads ? state : { threads: nextThreads }
          const cache = cacheThreadSnapshot({ snapshots: state.snapshotCache, order: state.snapshotCacheOrder, pinned: [state.selectedId, state.secondaryId] }, snapshot)
          return { threads: nextThreads, snapshotCache: cache.snapshots, snapshotCacheOrder: cache.order }
        }
        if (incremental || state.snapshot?.thread.id !== id) {
          const cache = cacheThreadSnapshot({ snapshots: state.snapshotCache, order: state.snapshotCacheOrder, pinned: [state.selectedId, state.secondaryId] }, snapshot)
          return { threads: nextThreads, snapshot, snapshotCache: cache.snapshots, snapshotCacheOrder: cache.order }
        }
        const previousSnapshot = state.snapshot
        const oldTotal = previousSnapshot.page?.total ?? previousSnapshot.events.length
        const newTotal = snapshot.page?.total ?? snapshot.events.length
        const newStart = Math.max(0, newTotal - snapshot.events.length)
        const oldStart = Math.max(0, oldTotal - previousSnapshot.events.length)
        const sameWindow = previousSnapshot.turnWindow === snapshot.turnWindow && (!snapshot.turnWindow || previousSnapshot.sync?.epoch === snapshot.sync?.epoch)
        const prefixCount = sameWindow && newTotal >= oldTotal ? Math.max(0, Math.min(previousSnapshot.events.length, newStart - oldStart)) : 0
        const merged: ThreadSnapshot = prefixCount > 0 ? {
          ...snapshot,
          ...(snapshot.turnWindow && { turns: mergeWindowTurns(snapshot.turns ?? [], previousSnapshot.turns ?? []) }),
          events: [...previousSnapshot.events.slice(0, prefixCount), ...snapshot.events], page: { ...(previousSnapshot.page?.before !== undefined ? { before: previousSnapshot.page.before } : oldStart > 0 ? { before: oldStart } : {}), hasMore: previousSnapshot.page?.hasMore ?? oldStart > 0, total: newTotal, live: snapshot.page?.live } } : snapshot
        if (prefixCount > 0) retention?.carryEarlierPages(previousSnapshot, merged)
        const cache = cacheThreadSnapshot({ snapshots: state.snapshotCache, order: state.snapshotCacheOrder, pinned: [state.selectedId, state.secondaryId] }, merged)
        return { threads: nextThreads, snapshot: merged, snapshotCache: cache.snapshots, snapshotCacheOrder: cache.order }
      })
    } catch (cause) {
      if (isThreadNotFoundError(cause) && refreshVersions.get(id) === refreshVersion && accepts(get())) {
        set(state => dropMissingThread(state, id))
      }
    }
    finally { if (refreshVersions.get(id) === refreshVersion) refreshVersions.delete(id) }
  },
  setDraft: (id, text) => set(state => ({ drafts: { ...state.drafts, [id]: text } })),
  addAttachment: (id, attachment) => set(state => ({ attachments: { ...state.attachments, [id]: [...(state.attachments[id] ?? []).filter(value => value.id !== attachment.id), attachment].slice(0, 8) } })),
  removeAttachment: (id, attachmentId) => set(state => ({ attachments: { ...state.attachments, [id]: (state.attachments[id] ?? []).filter(value => value.id !== attachmentId) } })),
  clearAttachments: id => set(state => ({ attachments: { ...state.attachments, [id]: [] } })),
  addPreviewElement: (id, element) => set(state => ({ previewElements: { ...state.previewElements, [id]: [...(state.previewElements[id] ?? []).filter(value => value.id !== element.id && value.selector !== element.selector), element].slice(-6) } })),
  removePreviewElement: (id, elementId) => set(state => ({ previewElements: { ...state.previewElements, [id]: (state.previewElements[id] ?? []).filter(value => value.id !== elementId) } })),
  clearPreviewElements: id => set(state => ({ previewElements: { ...state.previewElements, [id]: [] } })),
  addContextItem: (id, item) => set(state => {
    const current = state.contextItems[id] ?? []
    const existingIndex = current.findIndex(value => value.id === item.id)
    const next = existingIndex >= 0
      ? current.map((value, idx) => (idx === existingIndex ? item : value))
      : [...current, item].slice(-MAX_COMPOSER_CONTEXT_ITEMS)
    return { contextItems: { ...state.contextItems, [id]: next } }
  }),
  removeContextItem: (id, itemId) => set(state => ({
    contextItems: {
      ...state.contextItems,
      [id]: (state.contextItems[id] ?? []).filter(value => value.id !== itemId)
    }
  })),
  clearContextItems: id => set(state => ({ contextItems: { ...state.contextItems, [id]: [] } })),
  setScroll: (id, top, following) => set(state => ({ scrollPositions: { ...state.scrollPositions, [id]: { top, following } } })),
  toggle: id => set(state => ({ expanded: { ...state.expanded, [id]: !(state.expanded[id] ?? true) } })),
  adopt: snapshot => { ++generation; ++catalogGeneration; prefetchedList = null; set(state => {
    const cache = cacheThreadSnapshot({ snapshots: state.snapshotCache, order: state.snapshotCacheOrder, pinned: [snapshot.thread.id, state.secondaryId] }, snapshot)
    return { snapshot, selectedId: snapshot.thread.id, lastRegularSelectedId: !isOxeAgentThread(snapshot.thread) ? snapshot.thread.id : state.lastRegularSelectedId, syncedProjectId: state.syncedProjectId === snapshot.thread.projectId ? state.syncedProjectId : null, secondaryId: state.secondaryId === snapshot.thread.id ? null : state.secondaryId, activeCell: state.secondaryId === snapshot.thread.id || !state.secondaryId ? 'primary' as const : state.activeCell, unreadIds: state.unreadIds.filter(id => id !== snapshot.thread.id), snapshotCache: cache.snapshots, snapshotCacheOrder: cache.order, hiddenProjects: state.hiddenProjects.filter(id => id !== snapshot.thread.projectId), threads: [snapshot.thread, ...state.threads.filter(t => t.id !== snapshot.thread.id)], loading: false }
  }) },
  updateSnapshot: snapshot => set(state => {
    if (staleSnapshot(state, snapshot)) return state
    const cache = cacheThreadSnapshot({ snapshots: state.snapshotCache, order: state.snapshotCacheOrder, pinned: [state.selectedId, state.secondaryId] }, snapshot)
    return { ...(state.selectedId === snapshot.thread.id ? { snapshot } : {}), snapshotCache: cache.snapshots, snapshotCacheOrder: cache.order, threads: state.threads.map(thread => thread.id === snapshot.thread.id ? snapshot.thread : thread) }
  })
}), { name: 'oxe.thread-navigation', partialize: state => ({ selectedId: state.selectedId, lastRegularSelectedId: state.lastRegularSelectedId, secondaryId: state.secondaryId, splitRatio: state.splitRatio, activeCell: state.activeCell, expanded: state.expanded, hiddenProjects: state.hiddenProjects, unreadIds: state.unreadIds }), merge: (saved, current) => {
  const value = saved as { selectedId?: unknown; lastRegularSelectedId?: unknown; secondaryId?: unknown; splitRatio?: unknown; activeCell?: unknown; expanded?: Record<string, unknown>; hiddenProjects?: unknown; unreadIds?: unknown } | null
  return { ...current, selectedId: typeof value?.selectedId === 'string' ? value.selectedId : null,
    lastRegularSelectedId: typeof value?.lastRegularSelectedId === 'string' ? value.lastRegularSelectedId : null,
    secondaryId: typeof value?.secondaryId === 'string' ? value.secondaryId : null,
    // Whatever was saved, the layout read back is one the screen can show.
    splitRatio: typeof value?.splitRatio === 'number' ? clampSplitRatio(value.splitRatio) : SPLIT_RATIO_DEFAULT,
    activeCell: value?.activeCell === 'secondary' && typeof value?.secondaryId === 'string' ? 'secondary' as const : 'primary' as const,
    hiddenProjects: Array.isArray(value?.hiddenProjects) ? value.hiddenProjects.filter((id): id is string => typeof id === 'string') : [],
    unreadIds: Array.isArray(value?.unreadIds) ? [...new Set(value.unreadIds.filter((id): id is string => typeof id === 'string'))] : [],
    expanded: Object.fromEntries(Object.entries(value?.expanded ?? {}).filter(([, v]) => typeof v === 'boolean')) as Record<string, boolean> }
} }))

// Drafts survive a restart. Writes are debounced and flushed when the window closes, so
// the last keystrokes are not lost if the app is closed right after typing.
const draftWriter = createDraftWriter(400, undefined, storedDrafts)
useThreadStore.subscribe((state, previous) => { if (state.drafts !== previous.drafts) draftWriter.schedule(state.drafts) })
if (typeof window !== 'undefined') {
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => {
    if (document.hidden) draftWriter.flush()
  })
  window.addEventListener('pagehide', () => draftWriter.flush())
  window.addEventListener('beforeunload', () => draftWriter.flush())
}
