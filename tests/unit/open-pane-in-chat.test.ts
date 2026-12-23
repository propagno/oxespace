// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { openPaneInChat } from '../../src/app/openPaneInChat'
import { OPEN_THREAD_EVENT } from '../../src/app/openThread'
import { useThreadStore } from '../../src/store/thread.store'

vi.mock('../../src/ui/Toast', () => ({ toast: vi.fn() }))
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

function fixture(nativeSessionId?: string) {
  const status = vi.fn(async () => ({
    running: true, sessionId: 'pty-only', launchDirectory: '/project',
    agentSession: nativeSessionId && { agent: 'codex', source: 'captured', sessionId: nativeSessionId }
  }))
  const thread = {
    addProject: vi.fn(async () => ({ projectId: 'p' })),
    create: vi.fn(async () => ({ thread: { id: 'temporary' } })),
    read: vi.fn(async (id: string) => ({ thread: { id, status: 'idle', nativeSessionId: id === 'chat' ? nativeSessionId : null }, events: [] })),
    command: vi.fn(async () => ({ kind: 'navigate', threadId: 'chat' }))
  }
  vi.stubGlobal('oxe', { terminal: { status }, thread })
  const store = useThreadStore.getState()
  vi.spyOn(store, 'adopt').mockImplementation(() => {})
  vi.spyOn(store, 'load').mockResolvedValue(undefined)
  vi.spyOn(store, 'loadProjects').mockResolvedValue(undefined)
  return { status, thread, store }
}

it('opens exactly the captured conversation once, using its launch directory', async () => {
  const uuid = '12345678-1111-4111-8111-111111111111'
  const { thread, store } = fixture(uuid)
  const open = vi.fn()
  window.addEventListener(OPEN_THREAD_EVENT, open, { once: true })
  await Promise.all([openPaneInChat('a', '/', false), openPaneInChat('a', '/', false)])
  expect(thread.addProject).toHaveBeenCalledWith('/project')
  expect(thread.create).toHaveBeenCalledTimes(1)
  expect(thread.command).toHaveBeenCalledWith('temporary', '/resume ' + uuid)
  expect(thread.command).toHaveBeenCalledWith('temporary', '/delete confirm')
  expect(store.adopt).toHaveBeenCalledWith(expect.objectContaining({ thread: expect.objectContaining({ id: 'chat' }) }))
  expect(open.mock.calls[0][0].detail.threadId).toBe('chat')
})

it('waits for native discovery in the same terminal', async () => {
  const { status, thread } = fixture('12345678-1111-4111-8111-111111111111')
  status.mockResolvedValueOnce({ running: true, sessionId: 'pty-only', launchDirectory: '/project',
    agentSession: { agent: 'codex', source: 'notFound', sessionId: '' } })
  await openPaneInChat('c', '/', false)
  expect(status).toHaveBeenCalledTimes(2)
  expect(thread.create).toHaveBeenCalledTimes(1)
})

it('does not import a PTY id or interrupt a working agent', async () => {
  const { status, thread } = fixture()
  await openPaneInChat('b', '/', true)
  expect(status).not.toHaveBeenCalled()
  await openPaneInChat('b', '/', false)
  expect(thread.addProject).not.toHaveBeenCalled()
})
