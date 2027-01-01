import { act, cleanup, render, screen, fireEvent, within, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ConversationThread } from '../../shared/types/thread'
import { changeLanguage } from '../../src/i18n'
import { normalizeAgent, useOxeAgentsStore } from '../../src/store/oxe-agents.store'
import { useThreadStore } from '../../src/store/thread.store'
import { useUIStore } from '../../src/store/ui.store'
import { AgentMode } from '../../src/components/Agent/AgentMode'
import { ThreadSidebar } from '../../src/components/Threads/ThreadSidebar'

vi.mock('../../src/components/Threads/ThreadGrid', () => ({ ThreadGrid: () => <div>Timeline</div> }))

const oldAgents = useOxeAgentsStore.getState()
const oldThreads = useThreadStore.getState()
const oldUi = useUIStore.getState()
const agents = [normalizeAgent({ id: 'a', slug: 'alpha', name: 'Orquídea Azul' })]
const row = (id: string, updatedAt: number, status: ConversationThread['status']): ConversationThread => ({
  id, workspaceId: 'local', projectId: 'oxeagent:alpha', rootPath: '/test', title: id,
  status, provider: 'claude', createdAt: 1, updatedAt, pinned: false, nativeSessionId: null
})
const threads = [row('First decision', 1, 'approval'), row('Current', 3, 'running'), row('Second decision', 2, 'approval')]
const select = vi.fn(async (_id: string | null) => {})
function open() {
  return render(<AgentMode legacy={false} go={vi.fn()} openCode={vi.fn()} onLeave={vi.fn()}
    onAdd={vi.fn()} onProject={vi.fn()} onAccounts={vi.fn()} onDelegations={vi.fn()} />)
}
describe('Agent · fourth mode', () => {
  beforeEach(async () => {
    await changeLanguage('en')
    sessionStorage.clear()
    select.mockClear()
    useUIStore.setState({ threadSidebarTab: 'conversations' })
    useOxeAgentsStore.setState({ agents, selectedId: 'a', loaded: true })
    useThreadStore.setState({ threads, selectedId: null, listLoaded: true, select, projects: [], secondaryId: 'split' })
  })
  afterEach(() => {
    cleanup()
    sessionStorage.clear()
    useUIStore.setState(oldUi)
    useOxeAgentsStore.setState(oldAgents)
    useThreadStore.setState(oldThreads)
  })
  test('Chat excludes direct subjects and the former Agent controls', () => {
    render(<ThreadSidebar onCreate={vi.fn()}/>)
    expect(screen.queryByTestId('thread-personal-space-section')).toBeNull()
    expect(screen.queryByTestId('oxechat-sidebar-tabs')).toBeNull()
  })
  test('opens the latest subject, counts only waiting decisions and preserves the Chat split', async () => {
    open()
    await waitFor(() => expect(select).toHaveBeenCalledWith('Current', false))
    const list = within(screen.getByRole('complementary'))
    fireEvent.click(list.getByRole('button', { name: /Pending.*2/ }))
    expect(list.queryByText(/Current/)).toBeNull()
    expect(list.getByText(/Second decision/)).toBeTruthy()
    fireEvent.click(list.getByText(/First decision/))
    expect(select).toHaveBeenLastCalledWith('First decision')
    expect(useThreadStore.getState().secondaryId).toBe('split')
    expect(threads[0].status).toBe('approval')
  })
  test('search ignores diacritics, Escape closes history and returns focus', async () => {
    open()
    fireEvent.change(screen.getByPlaceholderText('Search agents or channels'), { target: { value: 'orquidea' } })
    expect(within(screen.getByRole('complementary')).getByText('Orquídea Azul')).toBeTruthy()
    const trigger = screen.getByRole('button', { name: 'Conversation history' })
    act(() => trigger.focus())
    fireEvent.click(trigger)
    const panel = screen.getByRole('complementary', { name: 'Conversation history' })
    expect(within(panel).getByText('First decision')).toBeTruthy()
    fireEvent.keyDown(within(panel).getByRole('button', { name: 'Close' }), { key: 'Escape' })
    expect(panel.isConnected).toBe(false)
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })
})
