// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { ConversationThread } from '../../shared/types/thread'
import { ThreadSidebar } from '../../src/components/Threads/ThreadSidebar'
import { useThreadStore } from '../../src/store/thread.store'

it('keeps a pinned family together through remount, unpin and hide without changing a child pin', async () => {
  const original = Object.getOwnPropertyDescriptor(window, 'oxe')
  const initial = useThreadStore.getState()
  const threads: ConversationThread[] = ['alpha', 'beta'].map(id => ({
    id, projectId: id, workspaceId: id, rootPath: '/' + id, title: 'Same title', provider: 'claude',
    pinned: false, status: 'idle', nativeSessionId: null, createdAt: 1, updatedAt: 1
  }))
  const projects = threads.map(({ projectId, rootPath }) => ({
    projectId, displayName: projectId, identityLabel: rootPath, hidden: false, contexts: [{ rootPath, label: projectId }]
  }))
  threads[0].pinned = true
  threads.push({ ...threads[0], pinned: false, id: 'child', parentThreadId: 'alpha', title: 'Child' },
    { ...threads[0], pinned: false, id: 'leaf', parentThreadId: 'child', title: 'Leaf' })
  const read = vi.fn(async (id: string) => ({ thread: threads.find(thread => thread.id === id)!, events: [] }))
  Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: {
    read, list: async () => threads, projects: async () => ({ projects, unavailable: [] }),
    sections: async () => ({ sections: [], assignments: {} }), onChanged: () => () => {}
  } } })
  try {
    useThreadStore.setState({ threads, projects, selectedId: null, secondaryId: null, snapshot: null,
      snapshotCache: {}, snapshotCacheOrder: [], expanded: {}, hiddenProjects: [], unreadIds: [], drafts: {} })
    const sidebar = () => render(<ThreadSidebar onCreate={vi.fn()} />)
    const first = sidebar()
    const branch = '[data-thread-branch="alpha"] [data-thread-branch="child"] [data-thread-row="leaf"]'
    expect(first.container.querySelector('[data-ui="thread-pinned-section"] ' + branch)).toBeTruthy()
    first.unmount()
    const { container } = sidebar()
    expect(container.querySelectorAll('[data-thread-row="leaf"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-thread-row="alpha"]')).toHaveLength(1)
    act(() => useThreadStore.setState({ threads: threads.map(item => ({ ...item, pinned: false })) }))
    expect(container.querySelector('[data-ui="thread-pinned-section"]')).toBeNull()
    expect(container.querySelector(branch)).toBeTruthy()
    act(() => useThreadStore.setState({ threads, hiddenProjects: ['alpha'] }))
    for (const id of ['alpha', 'child', 'leaf']) expect(container.querySelector('[data-thread-row="' + id + '"]')).toBeNull()
    expect(container.querySelector('[data-thread-row="beta"]')).toBeTruthy()
    expect(threads.find(thread => thread.id === 'child')?.pinned).toBe(false)
  } finally {
    cleanup()
    useThreadStore.setState(initial, true)
    if (original) Object.defineProperty(window, 'oxe', original)
    else Reflect.deleteProperty(window, 'oxe')
  }
})
