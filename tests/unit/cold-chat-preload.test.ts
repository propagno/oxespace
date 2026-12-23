// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { keepsConversations, preloadTargets, runIdlePreload, type PreloadTarget } from '../../src/lib/idlePreload'
import { THREAD_LIST_CACHE_KEY } from '../../src/store/threadListCache'

// OXE-551: the product owner's first switch from OxeCode to OxeChat after opening the app loaded and compiled OxeChat's
// chunks in the click: with OxeCode the most recent view, the idle preload warmed nothing of OxeChat.

const big = { navigator: { deviceMemory: 8, getBattery: async () => ({ charging: true }) }, performance: { memory: { usedJSHeapSize: 50, jsHeapSizeLimit: 1000 } } }
const listCopy = (threads: number): string => JSON.stringify({ v: 1, savedAt: 1, projects: [{ projectId: 'p1', displayName: 'repo' }],
  threads: Array.from({ length: threads }, (_, i) => ({ id: `t${i}`, projectId: 'p1', title: `Conversation ${i}`, provider: 'claude', status: 'idle', pinned: false, createdAt: 1, updatedAt: 1 })) })

afterEach(() => { localStorage.clear() })

describe('OXE-551 · OxeChat warmed for someone who keeps conversations', () => {
  it('with OxeCode the last view and conversations on the list, OxeChat preloads before Settings', async () => {
    localStorage.setItem(THREAD_LIST_CACHE_KEY, listCopy(7))
    expect(keepsConversations()).toBe(true)
    expect(await preloadTargets('code', big)).toEqual({ targets: ['thread', 'settings'], viewSkipped: null })
    const calls: PreloadTarget[] = []
    const loader = (target: PreloadTarget) => () => { calls.push(target); return Promise.resolve() }
    expect(await runIdlePreload(() => false, { recent: 'code', env: big, loaders: { thread: loader('thread'), data: loader('data'), settings: loader('settings') } })).toEqual(['thread', 'settings'])
    expect(calls).toEqual(['thread', 'settings'])
  })

  it('without conversations, or with an unreadable list copy, OxeCode as the last view still warms only Settings', async () => {
    expect(keepsConversations()).toBe(false)
    expect(await preloadTargets('code', big)).toEqual({ targets: ['settings'], viewSkipped: 'no-recent-view' })
    localStorage.setItem(THREAD_LIST_CACHE_KEY, listCopy(0))
    expect(await preloadTargets('code', big)).toEqual({ targets: ['settings'], viewSkipped: 'no-recent-view' })
    localStorage.setItem(THREAD_LIST_CACHE_KEY, '{not json')
    expect(await preloadTargets('code', big)).toEqual({ targets: ['settings'], viewSkipped: 'no-recent-view' })
  })

  it('the machine checks hold it back as they hold back a recent view; another recent view is unchanged', async () => {
    localStorage.setItem(THREAD_LIST_CACHE_KEY, listCopy(3))
    const small = { ...big, navigator: { ...big.navigator, deviceMemory: 4 } }
    expect(await preloadTargets('code', small)).toEqual({ targets: ['settings'], viewSkipped: 'low-device-memory' })
    const battery = { ...big, navigator: { ...big.navigator, getBattery: async () => ({ charging: false }) } }
    expect(await preloadTargets('code', battery)).toEqual({ targets: ['settings'], viewSkipped: 'on-battery' })
    expect((await preloadTargets('data', big)).targets).toEqual(['data', 'settings'])
    expect((await preloadTargets('thread', big)).targets).toEqual(['thread', 'settings'])
  })
})
