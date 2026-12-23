import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NewConversationScreen } from '../../src/components/Threads/NewConversationScreen'
import { useThreadStore } from '../../src/store/thread.store'
import type { ConversationThread, ThreadApi } from '../../shared/types/thread'

const PROJECT = { projectId: 'p', displayName: 'oxespace', identityLabel: '/repo', hidden: false, contexts: [{ rootPath: '/repo', label: 'repo' }] }
const SAVED: ConversationThread = {
  id: 'thread-saved-1',
  workspaceId: 'thread:p',
  projectId: 'p',
  rootPath: '/repo',
  provider: 'claude',
  title: 'Previous work',
  pinned: false,
  status: 'idle',
  nativeSessionId: '11111111-1111-4111-8111-111111111111',
  createdAt: 10,
  updatedAt: 20
}

let api: Record<string, ReturnType<typeof vi.fn>>

beforeEach(() => {
  localStorage.clear()
  api = {
    list: vi.fn(async () => [SAVED]),
    create: vi.fn(async () => ({ thread: { ...SAVED, id: 'thread-new' }, events: [] })),
    send: vi.fn(async () => {}),
    read: vi.fn(async (id: string) => ({ thread: { ...SAVED, id, nativeSessionId: id === 'thread-new' ? null : SAVED.nativeSessionId }, events: [] })),
    command: vi.fn(async (id: string) => ({ kind: 'navigate', threadId: id })),
    newConversationAccess: vi.fn(async () => 'full-access'),
    onChanged: vi.fn(() => () => {})
  }
  Object.defineProperty(window, 'oxe', {
    configurable: true,
    value: {
      thread: api as unknown as ThreadApi,
      delegation: { status: vi.fn(async () => ({ tasks: [], nextCursor: null })) },
      session: { list: vi.fn(async () => []) }
    }
  })
  useThreadStore.setState({
    threads: [SAVED],
    projects: [PROJECT],
    unavailableProjects: [],
    loading: false,
    listLoaded: true,
    selectedId: null,
    secondaryId: null,
    snapshot: null,
    drafts: {}
  } as never)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('NewConversationScreen direct /resume support', () => {
  it('opens the Resume dialog when typing /resume without creating a throwaway conversation', async () => {
    render(<NewConversationScreen projectId="p" />)
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: '/resume' } })
    fireEvent.keyDown(box, { key: 'Enter' })

    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(api.create).not.toHaveBeenCalled()
    expect(api.send).not.toHaveBeenCalled()
  })

  it('resumes an existing saved conversation directly when submitting /resume <id>', async () => {
    const onCreated = vi.fn()
    render(<NewConversationScreen projectId="p" onCreated={onCreated} />)
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: '/resume thread-saved-1' } })
    fireEvent.keyDown(box, { key: 'Enter' })

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('thread-saved-1'))
    expect(api.create).not.toHaveBeenCalled()
    expect(api.command).toHaveBeenCalledWith('thread-saved-1', '/resume thread-saved-1')
  })

  it('opens the Resume dialog in one click from the Resume button without typing anything', async () => {
    render(<NewConversationScreen projectId="p" />)
    const resumeBtn = document.querySelector<HTMLButtonElement>('[data-ui="new-conversation-resume"]')!
    expect(resumeBtn).not.toBeNull()
    fireEvent.click(resumeBtn)

    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(api.create).not.toHaveBeenCalled()
  })

  it('opens the verified Codex history from the manual ID field in a Claude draft without sending a prompt', async () => {
    const onCreated = vi.fn()
    const nativeSessionId = '22222222-2222-4222-8222-222222222222'
    const thread = { ...SAVED, id: 'from-codex', provider: 'codex', nativeSessionId }
    const events = [{ type: 'message', id: 'one', role: 'assistant', text: 'Previous answer' }]
    api.command.mockResolvedValueOnce({ kind: 'navigate', threadId: thread.id })
    api.read.mockResolvedValueOnce({ thread, events })
    render(<NewConversationScreen projectId="p" onCreated={onCreated} />)
    fireEvent.click(document.querySelector('[data-ui="new-conversation-resume"]')!)
    const dialog = await screen.findByRole('dialog')
    const input = dialog.querySelector('.thread-resume-native input')!
    fireEvent.change(input, { target: { value: ' ' + nativeSessionId + ' ' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(thread.id))
    expect(useThreadStore.getState().snapshot).toMatchObject({ thread: { provider: 'codex', nativeSessionId }, events })
    expect(api.send).not.toHaveBeenCalled()
  })

  it('keeps the manual resume dialog open if the destination is unrelated', async () => {
    const onCreated = vi.fn()
    render(<NewConversationScreen projectId="p" onCreated={onCreated} />)
    fireEvent.click(document.querySelector('[data-ui="new-conversation-resume"]')!)
    const dialog = await screen.findByRole('dialog')
    const input = dialog.querySelector('.thread-resume-native input')!
    fireEvent.change(input, { target: { value: '22222222-2222-4222-8222-222222222222' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => expect(api.command).toHaveBeenCalledWith('thread-new', '/delete confirm'))
    expect(dialog).toBeInTheDocument()
    expect(onCreated).not.toHaveBeenCalled()
    expect(api.send).not.toHaveBeenCalled()
  })

  it('cleans up the temporary conversation when /resume <uuid> imports a native session into a different thread', async () => {
    const onCreated = vi.fn()
    api.read.mockResolvedValueOnce({ thread: { ...SAVED, id: 'thread-imported', nativeSessionId: '22222222-2222-4222-8222-222222222222' }, events: [] })
    api.command.mockImplementation(async (_id: string, cmd: string) => {
      if (cmd.startsWith('/resume ')) return { kind: 'navigate', threadId: 'thread-imported' }
      return { kind: 'applied' }
    })
    render(<NewConversationScreen projectId="p" onCreated={onCreated} />)
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: '/resume 22222222-2222-4222-8222-222222222222' } })
    fireEvent.keyDown(box, { key: 'Enter' })

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('thread-imported'))
    expect(api.command).toHaveBeenCalledWith('thread-new', '/resume 22222222-2222-4222-8222-222222222222')
    expect(api.command).toHaveBeenCalledWith('thread-new', '/delete confirm')
  })
})
