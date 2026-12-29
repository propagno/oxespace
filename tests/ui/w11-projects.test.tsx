// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { ConversationThread } from '../../shared/types/thread'
import { ThreadSidebar } from '../../src/components/Threads/ThreadSidebar'
import { useThreadStore } from '../../src/store/thread.store'

it('keeps selection, expansion and drafts isolated when returning to the first of two projects', async () => {
  const original = Object.getOwnPropertyDescriptor(window, 'oxe')
  const initial = useThreadStore.getState()
  const threads: ConversationThread[] = ['alpha', 'beta'].map(id => ({
    id, projectId: id, workspaceId: id, rootPath: '/' + id, title: 'Same title', provider: 'claude',
    pinned: false, status: 'idle', nativeSessionId: null, createdAt: 1, updatedAt: 1
  }))
  const projects = threads.map(({ projectId, rootPath }) => ({
    projectId, displayName: projectId, identityLabel: rootPath, hidden: false, contexts: [{ rootPath, label: projectId }]
  }))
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
    await act(async () => initial.select('alpha'))
    act(() => initial.setDraft('alpha', 'first draft'))
    await act(async () => initial.select('beta'))
    act(() => initial.setDraft('beta', 'second draft'))
    await act(async () => initial.select('alpha'))
    act(() => initial.toggle('beta'))
    first.unmount()
    const second = sidebar()
    const state = useThreadStore.getState()
    expect(state.selectedId).toBe('alpha')
    expect(state.snapshot?.thread.projectId).toBe('alpha')
    expect(state.drafts).toMatchObject({ alpha: 'first draft', beta: 'second draft' })
    expect(second.container.querySelectorAll('[data-thread-row="alpha"]')).toHaveLength(1)
    expect(second.container.querySelectorAll('[data-thread-row="beta"]')).toHaveLength(0)
    act(() => initial.toggle('beta'))
    expect(second.container.querySelectorAll('[data-thread-row="beta"]')).toHaveLength(1)
  } finally {
    cleanup()
    useThreadStore.setState(initial, true)
    if (original) Object.defineProperty(window, 'oxe', original)
    else Reflect.deleteProperty(window, 'oxe')
  }
})
