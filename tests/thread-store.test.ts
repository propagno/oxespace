import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useThreadStore } from '../src/store/thread.store'
import type { ThreadSnapshot } from '../shared/types/thread'
const snapshot = (id: string, workspaceId = 'ws'): ThreadSnapshot => ({ thread: { id, workspaceId, projectId: 'project', rootPath: '/repo', provider: 'codex', title: id, pinned: false, status: 'idle', nativeSessionId: null, createdAt: 1, updatedAt: 1 }, events: [] })
beforeEach(() => useThreadStore.setState({ threads: [], selectedId: null, snapshot: null, secondaryId: null, activeCell: 'primary', snapshotCache: {}, snapshotCacheOrder: [], drafts: {}, errors: {}, loading: false, hiddenProjects: [], unreadIds: [] }))
describe('Thread navigation store', () => {
  it.each(['select', 'openSecondary'] as const)('publishes the live state to the sidebar and timeline together on %s', async action => {
    const live = snapshot('live')
    live.thread.status = 'running'
    const idle = { ...live.thread, status: 'idle' as const, lastTurnStatus: 'completed' as const }
    useThreadStore.setState({ threads: [idle] })
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { read: async () => live } } })
    await useThreadStore.getState()[action]('live')
    expect(useThreadStore.getState().snapshotCache.live.thread.status).toBe('running')
    expect(useThreadStore.getState().threads[0].status).toBe('running')
  })

  it.each(['select', 'refresh'] as const)('rejects delayed %s across a new turn and accepts a later completion', async action => {
    const idle = snapshot('race')
    idle.sync = { epoch: 'a', revision: 1 }
    idle.thread.lastTurnStatus = 'completed'
    const live = snapshot('race')
    live.thread.status = 'running'
    live.sync = { epoch: 'a', revision: 2 }
    let resolve!: (value: ThreadSnapshot) => void
    const read = () => new Promise<ThreadSnapshot>(done => { resolve = done })
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { read } } })
    useThreadStore.getState().adopt(idle)
    const pending = useThreadStore.getState()[action]('race')
    useThreadStore.getState().updateSnapshot(live)
    resolve(idle)
    await pending
    const state = useThreadStore.getState()
    expect([state.threads[0].status, state.snapshot?.thread.status, state.snapshotCache.race.thread.status])
      .toEqual(['running', 'running', 'running'])
    state.updateSnapshot({ ...idle, sync: { epoch: 'a', revision: 3 } })
    state.updateSnapshot(live)
    expect(useThreadStore.getState().snapshot?.thread.status).toBe('idle')
    state.updateSnapshot({ ...live, sync: { epoch: 'b', revision: 0 } })
    expect(useThreadStore.getState().threads[0].status).toBe('running')
  })

  it('preserves an earlier native cursor when a streamed snapshot refreshes the recent window', async () => {
    const older = { type: 'message', id: 'older', role: 'user', text: 'Earlier' } as const
    const recent = { type: 'message', id: 'recent', role: 'assistant', text: 'Recent' } as const
    const current = { ...snapshot('native-page'), events: [older, recent], page: { before: -1, hasMore: true, total: 2 } }
    const fresh = { ...current, events: [recent, { ...recent, id: 'new', text: 'New output' }], page: { before: 0, hasMore: true, total: 3 } }
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { read: vi.fn(async () => fresh) } } })
    useThreadStore.setState({ selectedId: current.thread.id, snapshot: current, threads: [current.thread] })
    await useThreadStore.getState().refresh(current.thread.id)
    expect(useThreadStore.getState().snapshot?.events).toEqual([older, ...fresh.events])
    expect(useThreadStore.getState().snapshot?.page).toEqual({ before: -1, hasMore: true, total: 3 })
  })
  it('a switch to a conversation not in the cache keeps the current one up, and shows the skeleton only past 300 ms (F7.2)', async () => {
    vi.useFakeTimers()
    try {
      const a = snapshot('conv-a'), b = snapshot('conv-b')
      let deliver: (value: ThreadSnapshot) => void = () => undefined
      Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { read: vi.fn(() => new Promise<ThreadSnapshot>(resolve => { deliver = resolve })) } } })
      useThreadStore.setState({ selectedId: a.thread.id, snapshot: a, threads: [a.thread, b.thread] })
      const opening = useThreadStore.getState().select(b.thread.id)
      // The row is selected at once; the current conversation stays on screen.
      expect(useThreadStore.getState().selectedId).toBe(b.thread.id)
      expect(useThreadStore.getState().snapshot?.thread.id).toBe(a.thread.id)
      vi.advanceTimersByTime(299)
      expect(useThreadStore.getState().snapshot?.thread.id).toBe(a.thread.id)
      vi.advanceTimersByTime(1)
      expect(useThreadStore.getState().snapshot).toBeNull()
      deliver(b)
      await opening
      expect(useThreadStore.getState().snapshot?.thread.id).toBe(b.thread.id)
    } finally { vi.useRealTimers() }
  })
  it('the skeleton timer takes down only the conversation the switch kept, never one shown since (#363 CI)', async () => {
    vi.useFakeTimers()
    try {
      const a = snapshot('conv-a'), b = snapshot('conv-b'), c = snapshot('conv-c')
      Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { read: vi.fn(() => new Promise<ThreadSnapshot>(() => undefined)) } } })
      useThreadStore.setState({ selectedId: a.thread.id, snapshot: a, threads: [a.thread, b.thread, c.thread] })
      void useThreadStore.getState().select(b.thread.id)
      // Another conversation reaches the screen some other way before the 300 ms pass (an adopt, a reload).
      useThreadStore.setState({ snapshot: c })
      vi.advanceTimersByTime(300)
      expect(useThreadStore.getState().snapshot?.thread.id).toBe(c.thread.id)
    } finally { vi.useRealTimers() }
  })

  it('persists unread sessions and clears the marker when the conversation opens', async () => {
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { read: vi.fn(async () => snapshot('unread')) } } })
    useThreadStore.getState().markUnread('unread')
    expect(useThreadStore.getState().unreadIds).toEqual(['unread'])
    expect(JSON.parse(localStorage.getItem('oxe.thread-navigation') ?? '{}').state.unreadIds).toEqual(['unread'])
    await useThreadStore.getState().select('unread')
    expect(useThreadStore.getState().unreadIds).toEqual([])
  })
  it('keeps an unread reminder when the previously selected session is restored on startup', async () => {
    const saved = snapshot('reminder')
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { list: vi.fn(async () => [saved.thread]), read: vi.fn(async () => saved) } } })
    useThreadStore.setState({ selectedId: saved.thread.id, snapshot: null, unreadIds: [saved.thread.id] })
    await useThreadStore.getState().load()
    expect(useThreadStore.getState().selectedId).toBe(saved.thread.id)
    expect(useThreadStore.getState().unreadIds).toEqual([saved.thread.id])
    await useThreadStore.getState().select(saved.thread.id)
    expect(useThreadStore.getState().unreadIds).toEqual([])
  })
  it('hides projects without losing conversations or drafts and restores them explicitly', async () => {
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { setProjectHidden: vi.fn(async () => {}) } } })
    const item = snapshot('saved')
    useThreadStore.setState({ threads: [item.thread], selectedId: 'saved', snapshot: item, drafts: { saved: 'Keep me' } })
    await useThreadStore.getState().hideProject('project')
    expect(useThreadStore.getState().selectedId).toBeNull()
    expect(useThreadStore.getState().threads).toHaveLength(1)
    expect(useThreadStore.getState().drafts.saved).toBe('Keep me')
    expect(useThreadStore.getState().hiddenProjects).toEqual(['project'])
    await useThreadStore.getState().restoreProject('project')
    expect(useThreadStore.getState().hiddenProjects).toEqual([])
  })
  it('restores only the selected hidden project', async () => {
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { setProjectHidden: vi.fn(async () => {}) } } })
    useThreadStore.setState({ hiddenProjects: ['one', 'two'] })
    await useThreadStore.getState().restoreProject('one')
    expect(useThreadStore.getState().hiddenProjects).toEqual(['two'])
  })
  it('ignores a late read after another conversation is selected', async () => {
    let resolve!: (s: ThreadSnapshot) => void
    const late = new Promise<ThreadSnapshot>(r => { resolve = r })
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { read: vi.fn((id: string) => id === 'first' ? late : Promise.resolve(snapshot(id))) } } })
    const first = useThreadStore.getState().select('first')
    await useThreadStore.getState().select('second')
    resolve(snapshot('first')); await first
    expect(useThreadStore.getState().snapshot?.thread.id).toBe('second')
  })
  it('renders a cached conversation immediately and reconciles it in the background', async () => {
    let resolve!: (value: ThreadSnapshot) => void
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { read: vi.fn(() => new Promise<ThreadSnapshot>(done => { resolve = done })) } } })
    const cached = { ...snapshot('warm'), events: [{ type: 'message' as const, id: 'cached', role: 'assistant' as const, text: 'Cached result' }] }
    useThreadStore.setState({ threads: [cached.thread], snapshotCache: { warm: cached }, snapshotCacheOrder: ['warm'] })
    const selecting = useThreadStore.getState().select('warm')
    expect(useThreadStore.getState().snapshot?.events).toEqual(cached.events)
    const fresh = { ...cached, events: [{ type: 'message' as const, id: 'fresh', role: 'assistant' as const, text: 'Fresh result' }] }
    resolve(fresh); await selecting
    expect(useThreadStore.getState().snapshot?.events).toEqual(fresh.events)
  })
  it('keeps the warm snapshot cache bounded to four conversations', () => {
    for (let index = 0; index < 6; index++) useThreadStore.getState().adopt(snapshot(`thread-${index}`))
    expect(useThreadStore.getState().snapshotCacheOrder).toEqual(['thread-5', 'thread-4', 'thread-3', 'thread-2'])
    expect(Object.keys(useThreadStore.getState().snapshotCache)).toHaveLength(4)
  })
  it('keeps the last known catalog when the independent Thread list fails', async () => {
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: {
      list: vi.fn(async () => { throw Error('offline') }),
      read: vi.fn(async (id: string) => snapshot(id))
    } } })
    useThreadStore.setState({ threads: [snapshot('available').thread] })
    await useThreadStore.getState().load()
    expect(useThreadStore.getState().threads.map(t => t.id)).toEqual(['available'])
    expect(useThreadStore.getState().errors.catalog).toBeDefined()
    expect(useThreadStore.getState().selectedId).toBe('available')
  })
  it('keeps drafts through a failed first catalog read and only prunes on an authoritative list', async () => {
    const drafts = { saved: 'Keep me', 'new:project': 'Unsent' }
    const list = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([])
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { list } } })
    useThreadStore.setState({ drafts })
    await useThreadStore.getState().load()
    expect(useThreadStore.getState().errors.catalog).toBeDefined()
    expect(useThreadStore.getState().drafts).toBe(drafts)
    await useThreadStore.getState().load()
    expect(useThreadStore.getState().drafts).toEqual({ 'new:project': 'Unsent' })
  })
  it('does not schedule a storage write on a catalog refresh with no draft removals', async () => {
    const item = snapshot('saved')
    const list = vi.fn(async () => [item.thread])
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { list, read: async () => item } } })
    for (const drafts of [{}, { saved: 'Keep me' }] as Record<string, string>[]) {
      useThreadStore.setState({ drafts })
      await useThreadStore.getState().load()
      expect(useThreadStore.getState().drafts).toBe(drafts)
    }
  })
  it('reapplies the idle byte budget immediately when a large pane closes without another read', async () => {
    const primary = snapshot('primary')
    const secondary = snapshot('secondary')
    const text = 'a'.repeat(8 * 1024 * 1024)
    for (const item of [primary, secondary]) {
      item.events = [{ type: 'message', id: 'answer', role: 'assistant', text }]
    }
    useThreadStore.setState({ selectedId: 'primary', snapshot: primary, secondaryId: 'secondary',
      snapshotCache: { primary, secondary }, snapshotCacheOrder: ['secondary', 'primary'] })
    useThreadStore.getState().closeSecondary()
    expect(useThreadStore.getState().snapshotCacheOrder).toEqual(['primary'])
    expect(useThreadStore.getState().snapshotCache.primary).toBe(primary)
    expect(useThreadStore.getState().snapshotCache.secondary).toBeUndefined()
    await useThreadStore.getState().select(null)
    expect(useThreadStore.getState().snapshotCache).toEqual({})
    expect(useThreadStore.getState().snapshotCacheOrder).toEqual([])
  })
  it('keeps selection and drafts when the Code workspace is removed', async () => {
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { list: vi.fn(async () => [snapshot('removed').thread]), read: vi.fn(async () => snapshot('removed')) } } })
    useThreadStore.setState({ threads: [snapshot('removed').thread], selectedId: 'removed', snapshot: snapshot('removed'), drafts: { removed: 'draft' } })
    await useThreadStore.getState().load()
    expect(useThreadStore.getState().selectedId).toBe('removed')
    expect(useThreadStore.getState().drafts).toEqual({ removed: 'draft' })
  })
  it('negotiates compact reads and paginates by ID without replacing concurrent turn updates', async () => {
    const current = snapshot('paged-turns')
    const turn = { id: 'last', sequence: 900, status: 'running' as const, configuration: {} }
    current.page = { before: 100, total: 101, live: 101, hasMore: true }
    current.sync = { epoch: 'e', revision: 1 }
    current.turnWindow = 1
    current.turns = [turn]
    const read = vi.fn(async () => current)
    const history = vi.fn(async () => ({
      events: [{ type: 'message' as const, id: 'old', role: 'user' as const, text: 'Old' }],
      turns: [{ ...turn, id: 'old', sequence: 45 }, turn],
      epoch: 'e', before: 99, hasMore: true, total: 101
    }))
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { read, history, readSince: vi.fn() } } })
    useThreadStore.setState({ threads: [current.thread] })
    window.localStorage.setItem('oxe.thread.turnWindow', '1')
    try {
      await useThreadStore.getState().select(current.thread.id)
      expect(read).toHaveBeenCalledWith(current.thread.id, 1)
      const pending = useThreadStore.getState().loadEarlier(current.thread.id)
      const completed = { ...turn, status: 'completed' as const }
      useThreadStore.setState({ snapshot: { ...current, turns: [completed], sync: { epoch: 'e', revision: 2 } } })
      expect(await pending).toBe(1)
      expect(history).toHaveBeenCalledWith(current.thread.id, 100, 50, 1)
      const updated = useThreadStore.getState().snapshot!
      expect(updated.turns!.map(t => t.id)).toEqual(['old', 'last'])
      expect(updated.turns!.at(-1)).toBe(completed)
      useThreadStore.setState({ snapshot: { ...updated, sync: { epoch: 'reset', revision: 2 } } })
      expect(await useThreadStore.getState().loadEarlier(current.thread.id)).toBe(0)
    } finally {
      window.localStorage.removeItem('oxe.thread.turnWindow')
    }
  })

  it('coalesces simultaneous history requests and preserves the live tail for subsequent deltas', async () => {
    const current = snapshot('chunks')
    const message = (id: string) => ({ type: 'message' as const, id, role: 'assistant' as const, text: id })
    current.page = { before: 13262, total: 13263, live: 13263, hasMore: true }
    current.sync = { epoch: 'epoch', revision: 1 }
    current.events = [message('new')]
    const history = vi.fn(async () => ({
      events: Array.from({ length: 50 }, (_, i) => message('old-' + i)), before: 13212, total: 13263, hasMore: true
    }))
    const readSince = vi.fn(async () => ({
      ok: true, epoch: 'epoch', revision: 3, live: 13265, thread: current.thread,
      turns: [], events: [{ seq: 13264, event: message('next') }]
    }))
    const read = vi.fn()
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { history, readSince, read } } })
    useThreadStore.setState({ selectedId: 'chunks', snapshot: current, threads: [current.thread] })
    const { loadEarlier, refresh } = useThreadStore.getState()
    const both = Promise.all([loadEarlier('chunks'), loadEarlier('chunks')])
    useThreadStore.setState({ snapshot: {
      ...current, events: [...current.events, message('during')], sync: { epoch: 'epoch', revision: 2 },
      page: { before: 13262, total: 13264, live: 13264, hasMore: true }
    } })
    expect(await both).toEqual([50, 50])
    expect(history).toHaveBeenCalledExactlyOnceWith('chunks', 13262, 50)
    await refresh('chunks')
    expect(readSince).toHaveBeenCalledTimes(1)
    expect(read).not.toHaveBeenCalled()
    const latest = useThreadStore.getState().snapshot!
    expect(latest.page).toEqual({ before: 13212, total: 13265, live: 13265, hasMore: true })
    expect(latest.events).toHaveLength(53)
    expect(latest.events.slice(-4)).toEqual(['old-49', 'new', 'during', 'next'].map(message))
  })
  it('discards a page from a previous epoch even if its numeric cursor matches', async () => {
    const current = { ...snapshot('rebase'), page: { before: 10, total: 10, hasMore: true }, sync: { epoch: 'old', revision: 1 } }
    const history = vi.fn(async () => ({ events: [{ type: 'message', id: 'obsolete' }], total: 10, hasMore: false }))
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { history } } })
    useThreadStore.setState({ selectedId: 'rebase', snapshot: current })
    const pending = useThreadStore.getState().loadEarlier('rebase')
    useThreadStore.setState({ snapshot: { ...current, sync: { epoch: 'new', revision: 1 } } })
    expect(await pending).toBe(0)
    expect(useThreadStore.getState().snapshot?.events).toEqual([])
  })
  it('prepends an older history page without changing the selected conversation', async () => {
    const current = { ...snapshot('paged'), events: [{ type: 'message' as const, id: 'new', role: 'assistant' as const, text: 'New' }], page: { before: 4, hasMore: true, total: 5 } }
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { history: vi.fn(async () => ({ events: [{ type: 'message' as const, id: 'old', role: 'user' as const, text: 'Old' }], before: 3, hasMore: true, total: 5 })) } } })
    useThreadStore.setState({ selectedId: 'paged', snapshot: current, threads: [current.thread] })
    expect(await useThreadStore.getState().loadEarlier('paged')).toBe(1)
    expect(useThreadStore.getState().snapshot?.events.map(event => 'id' in event ? event.id : '')).toEqual(['old', 'new'])
    expect(useThreadStore.getState().snapshot?.page?.before).toBe(3)
  })
  it('opens a second cached conversation without replacing the primary selection', async () => {
    const primary = snapshot('primary'), secondary = snapshot('secondary')
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { read: vi.fn(async () => secondary) } } })
    useThreadStore.setState({ threads: [primary.thread, secondary.thread], selectedId: 'primary', snapshot: primary })
    await useThreadStore.getState().openSecondary('secondary')
    expect(useThreadStore.getState().selectedId).toBe('primary')
    expect(useThreadStore.getState().snapshot?.thread.id).toBe('primary')
    expect(useThreadStore.getState().secondaryId).toBe('secondary')
    expect(useThreadStore.getState().snapshotCache.secondary?.thread.id).toBe('secondary')
    expect(useThreadStore.getState().activeCell).toBe('secondary')
  })
  it('does not open the selected conversation a second time beside itself', async () => {
    const primary = snapshot('primary')
    useThreadStore.setState({ threads: [primary.thread], selectedId: 'primary', snapshot: primary, secondaryId: 'secondary', activeCell: 'primary' })
    await useThreadStore.getState().openSecondary('primary')
    expect(useThreadStore.getState().secondaryId).toBe('secondary')
    expect(useThreadStore.getState().activeCell).toBe('primary')
  })
  it('resets activeCell to primary when load() clears a missing secondaryId (OXE-372)', async () => {
    const primary = snapshot('primary')
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { list: vi.fn(async () => [primary.thread]), read: vi.fn(async () => primary) } } })
    useThreadStore.setState({ threads: [primary.thread, snapshot('gone').thread], selectedId: 'primary', snapshot: primary, secondaryId: 'gone', activeCell: 'secondary' })
    await useThreadStore.getState().load()
    expect(useThreadStore.getState().secondaryId).toBeNull()
    expect(useThreadStore.getState().activeCell).toBe('primary')
  })
  it('keeps activeCell on secondary when load() retains a valid secondaryId', async () => {
    const primary = snapshot('primary'), secondary = snapshot('secondary')
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { list: vi.fn(async () => [primary.thread, secondary.thread]), read: vi.fn(async () => primary) } } })
    useThreadStore.setState({ threads: [primary.thread, secondary.thread], selectedId: 'primary', snapshot: primary, secondaryId: 'secondary', activeCell: 'secondary' })
    await useThreadStore.getState().load()
    expect(useThreadStore.getState().secondaryId).toBe('secondary')
    expect(useThreadStore.getState().activeCell).toBe('secondary')
  })
  it('ignores setActiveCell("secondary") when no secondary conversation is open', () => {
    useThreadStore.setState({ secondaryId: null, activeCell: 'primary' })
    useThreadStore.getState().setActiveCell('secondary')
    expect(useThreadStore.getState().activeCell).toBe('primary')
  })
})

describe('Thread drafts across a restart', () => {
  it('persists a draft after typing stops and restores it in a fresh store', async () => {
    try {
      localStorage.removeItem('oxe.thread-drafts')
      useThreadStore.getState().setDraft('thread-a', 'half written message')
      // Real timers: the store's writer may already hold a pending debounce from setup.
      await new Promise(resolve => setTimeout(resolve, 600))
      expect(JSON.parse(localStorage.getItem('oxe.thread-drafts') ?? '{}')).toEqual({ 'thread-a': { text: 'half written message', at: expect.any(Number) } })
      vi.resetModules()
      const fresh = await import('../src/store/thread.store')
      expect(fresh.useThreadStore.getState().drafts).toEqual({ 'thread-a': 'half written message' })
    } finally {
      localStorage.removeItem('oxe.thread-drafts')
    }
  })
})

describe('warmThreadList prefetch race protection (OXE-166)', () => {
  it('keeps a newer sidebar status received after prefetch but before the first load', async () => {
    localStorage.removeItem('oxe.thread-navigation')
    vi.resetModules()
    const stale = { ...snapshot('background').thread, archived: true, status: 'running' as const }
    const fresh = { ...stale, status: 'idle' as const }
    const list = vi.fn(async () => [stale])
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { list } } })
    const { useThreadStore: store, warmThreadList } = await import('../src/store/thread.store')
    store.setState({ threads: [stale], listLoaded: false })
    warmThreadList()
    store.setState({ threads: [fresh] })
    await store.getState().load()
    expect(list).toHaveBeenCalledOnce()
    expect(store.getState().threads).toEqual([fresh])
  })

  it('does not arm a stale prefetch after load() has already run, preserving an adopted conversation on reload', async () => {
    localStorage.removeItem('oxe.thread-navigation')
    vi.resetModules()
    const created = snapshot('created')
    const list = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([created.thread])
    const read = vi.fn(async () => created)
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { list, read } } })

    const { useThreadStore: store, warmThreadList } = await import('../src/store/thread.store')
    await store.getState().load()
    expect(list).toHaveBeenCalledTimes(1)

    // Delayed RAF/setTimeout warmThreadList() fires after the initial load() already ran.
    warmThreadList()
    expect(list).toHaveBeenCalledTimes(1)

    store.getState().adopt(created)
    await store.getState().load()
    expect(list).toHaveBeenCalledTimes(2)
    expect(store.getState().threads.map(t => t.id)).toEqual(['created'])
    expect(store.getState().selectedId).toBe('created')
  })

  it('clears a pending prefetchedList on adopt() so a subsequent load() fetches fresh instead of consuming stale []', async () => {
    localStorage.removeItem('oxe.thread-navigation')
    vi.resetModules()
    const created = snapshot('adopted-after-warm')
    const list = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([created.thread])
    const read = vi.fn(async () => created)
    Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { list, read } } })

    const { useThreadStore: store, warmThreadList } = await import('../src/store/thread.store')
    // warmThreadList() runs first while the catalog is still empty.
    warmThreadList()
    expect(list).toHaveBeenCalledTimes(1)

    // User creates and adopts a conversation before load() consumes prefetchedList.
    store.getState().adopt(created)
    await store.getState().load()

    expect(list).toHaveBeenCalledTimes(2)
    expect(store.getState().threads.map(t => t.id)).toEqual(['adopted-after-warm'])
    expect(store.getState().selectedId).toBe('adopted-after-warm')
  })
})
