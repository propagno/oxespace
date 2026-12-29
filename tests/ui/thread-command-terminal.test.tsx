import { useRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThreadCommand, ThreadSnapshot } from '../../shared/types/thread'
import type { Workspace } from '../../shared/types/workspace'
import { useThreadCommands } from '../../src/components/Threads/useThreadCommands'
import { changeLanguage } from '../../src/i18n'
import { useThreadStore } from '../../src/store/thread.store'
import { useWorkspaceStore } from '../../src/store/workspace.store'

const nativeSessionId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const pane = { id: 'pane', type: 'terminal', rowIndex: 0, columnIndex: 0, rootPath: null, status: 'running' }
const workspace = { id: 'ws', rootPath: '/repo', panes: [pane] }
const live = { running: true, agentSession: { agent: 'codex', sessionId: nativeSessionId, source: 'hook' } }
const command: ThreadCommand = { name: 'vim', description: 'Input editing', execution: 'unavailable', source: 'codex' }
const originalStore = useWorkspaceStore.getState()
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const opened = vi.fn()
const onError = vi.fn()
const send = vi.fn()
const writeText = vi.fn()
const write = vi.fn()
const start = vi.fn()
const status = vi.fn()
const createPane = vi.fn()
const list = vi.fn()
const commands = vi.fn()
const listener = (event: Event) => opened((event as CustomEvent).detail)

function Composer({ snapshot, pending = false }: { snapshot: ThreadSnapshot; pending?: boolean }) {
  const textarea = useRef<HTMLTextAreaElement>(null)
  const draft = useThreadStore(state => state.drafts[snapshot.thread.id] ?? '')
  const picker = useThreadCommands({ snapshot, pending, draft, textarea, run: send, onError, onRunCommand: send })
  const submit = () => { if (!picker.executeLocal(draft)) send(draft) }
  return <form>
    {picker.popup}
    <textarea ref={textarea} {...picker.inputProps} value={draft} onFocus={picker.onFocus} onBlur={picker.onBlur}
      onChange={e => picker.onChange(e.target.value, e.target.selectionStart)}
      onKeyDown={e => { if (!picker.onKeyDown(e) && e.key === 'Enter') submit() }} />
    <button type="button" onClick={submit}>Submit</button>
    <button type="button" onClick={picker.show}>Help</button>
  </form>
}

function fixture(overrides = {}) {
  return { thread: { id: 'thread', provider: 'codex', workspaceId: 'ws', rootPath: '/repo', status: 'idle', nativeSessionId, ...overrides } } as ThreadSnapshot
}

async function typeCommand(text = '/vim', snapshot = fixture()) {
  const view = render(<Composer snapshot={snapshot} />)
  const input = screen.getByRole('textbox')
  act(() => input.focus())
  fireEvent.change(input, { target: { value: '/' } })
  await screen.findByRole('option', { name: /vim/i })
  fireEvent.change(input, { target: { value: text } })
  return { input, ...view }
}

beforeEach(() => {
  vi.resetAllMocks()
  commands.mockResolvedValue({ commands: [command] })
  status.mockResolvedValue(live)
  list.mockResolvedValue([workspace])
  createPane.mockResolvedValue('fresh')
  useThreadStore.setState({ drafts: {} })
  useWorkspaceStore.setState({ workspaces: [workspace as Workspace], createPane })
  vi.stubGlobal('oxe', { app: { platform: 'linux' }, thread: { commands: () => commands() }, terminal: { status, write, start }, workspace: { list } })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  window.addEventListener('oxe:open-pane', listener)
})

afterEach(async () => {
  cleanup()
  window.removeEventListener('oxe:open-pane', listener)
  vi.unstubAllGlobals()
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
  useWorkspaceStore.setState(originalStore)
  await changeLanguage('en')
  expect(start).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

describe('terminal-only provider commands', () => {
  it('lets Enter explain the command, then focuses only the same live session on explicit activation', async () => {
    const { input } = await typeCommand()
    expect(screen.getByRole('option', { name: /vim.*Terminal/i })).toBeVisible()
    fireEvent.keyDown(input, { key: 'Enter' })
    const open = await screen.findByRole('button', { name: 'Open in Code' })
    expect(opened).not.toHaveBeenCalled()
    expect(writeText).not.toHaveBeenCalled()
    fireEvent.click(open)
    await waitFor(() => expect(opened).toHaveBeenCalledWith({ workspaceId: 'ws', paneId: 'pane' }))
    expect(status).toHaveBeenCalledTimes(2)
    expect(createPane).not.toHaveBeenCalled()
    expect(input).toHaveValue('/vim')
  })

  it('copies only the catalog name, never the draft, and opens a separate empty shell on request', async () => {
    const draft = '/vim --flag; echo test\nsecond line'
    const { input } = await typeCommand(draft, fixture({ nativeSessionId: null }))
    fireEvent.click(screen.getByText('Submit'))
    fireEvent.click(await screen.findByRole('button', { name: 'Copy command' }))
    expect(writeText).toHaveBeenCalledWith('/vim')
    expect(createPane).not.toHaveBeenCalled()
    expect(opened).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('button', { name: 'New terminal' }))
    await waitFor(() => expect(opened).toHaveBeenCalledWith({ workspaceId: 'ws', paneId: 'fresh' }))
    expect(createPane).toHaveBeenCalledExactlyOnceWith('ws')
    expect(input).toHaveValue(draft)
  })

  it.each([
    { running: false, agentSession: live.agentSession },
    { running: true, sessionId: nativeSessionId },
    { ...live, launchDirectory: '/another' },
    { running: true, agentSession: { ...live.agentSession, source: 'recorded' } },
    { running: true, agentSession: { ...live.agentSession, agent: 'claude' } },
    { running: true, agentSession: { ...live.agentSession, sessionId: 'other' } }
  ])('does not resume an unconfirmed session %#', async result => {
    status.mockResolvedValue(result)
    const { input } = await typeCommand('/vi')
    fireEvent.keyDown(input, { key: 'Tab' })
    await screen.findByText(/empty terminal in Code/)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(input).toHaveFocus())
    expect(opened).not.toHaveBeenCalled()
    expect(createPane).not.toHaveBeenCalled()
  })

  it('requires another click if the session disappears between selection and activation', async () => {
    status.mockResolvedValueOnce(live).mockRejectedValueOnce(Error('gone'))
    await typeCommand()
    fireEvent.click(screen.getByRole('option', { name: /vim/i }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open in Code' }))
    await screen.findByText(/Could not confirm the session/)
    expect(opened).not.toHaveBeenCalled()
    expect(createPane).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'New terminal' })).toBeEnabled()
  })

  it('refuses ambiguous live panes and keeps the fallback available after creation fails', async () => {
    list.mockResolvedValue([{ ...workspace, panes: [pane, { ...pane, id: 'duplicate' }] }])
    createPane.mockRejectedValueOnce(Error('no room'))
    const { input } = await typeCommand()
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByText(/empty terminal in Code/)
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    await screen.findByText(/Could not open project in Code/)
    expect(opened).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'New terminal' })).toBeEnabled()
  })

  it('opens a plain workspace on demand for /fast when Claude has no Code workspace', async () => {
    commands.mockResolvedValue({ commands: [{ ...command, name: 'fast', source: 'claude', description: 'Fast service' }] })
    list.mockResolvedValue([])
    const createWorkspace = vi.fn().mockResolvedValue({ ...workspace, panes: [{ ...pane, status: 'idle' }] })
    useWorkspaceStore.setState({ createWorkspace })
    render(<Composer snapshot={fixture({ provider: 'claude' })} />)
    const input = screen.getByRole('textbox')
    act(() => input.focus())
    fireEvent.change(input, { target: { value: '/fast' } })
    fireEvent.click(await screen.findByRole('option', { name: /fast.*Terminal/i }))
    await screen.findByText(/empty terminal in Code/)
    expect(createWorkspace).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    await waitFor(() => expect(opened).toHaveBeenCalledWith({ workspaceId: 'ws', paneId: 'pane' }))
    expect(createWorkspace).toHaveBeenCalledExactlyOnceWith({ rootPath: '/repo', layoutPreset: 1, autoStart: true })
    expect(createPane).not.toHaveBeenCalled()
  })

  it('uses the owned worktree and explains a failed copy in Portuguese', async () => {
    await changeLanguage('pt-BR')
    list.mockResolvedValue([workspace, { ...workspace, rootPath: '/isolated', id: 'isolated' }])
    useWorkspaceStore.setState({ bootstrap: vi.fn() })
    writeText.mockRejectedValue(Error('denied'))
    await typeCommand('/vim', fixture({ status: 'running', ownedWorktree: { path: '/isolated' } }))
    fireEvent.click(screen.getByRole('option', { name: /vim/i }))
    await screen.findByText(/terminal vazio no Code/)
    fireEvent.click(screen.getByRole('button', { name: 'Copiar comando' }))
    await screen.findByText(/Não foi possível copiar o texto/)
    fireEvent.click(screen.getByRole('button', { name: 'Novo terminal' }))
    await waitFor(() => expect(createPane).toHaveBeenCalledWith('isolated'))
    expect(status).not.toHaveBeenCalled()
  })

  it('preserves provider conversation commands and never offers a blocked skill in the terminal', async () => {
    commands.mockResolvedValue({ commands: [{ ...command, execution: 'conversation' }, { ...command, source: 'oxe', name: 'deploy', unavailableReason: 'Blocked by policy' }] })
    const { input } = await typeCommand('/vi')
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(input).toHaveValue('/vim ')
    fireEvent.change(input, { target: { value: '/deploy' } })
    fireEvent.click(screen.getByText('Submit'))
    expect(onError).toHaveBeenCalledWith('Blocked by policy')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(list).not.toHaveBeenCalled()
  })

  it('shows terminal options after the pending help action releases the composer', async () => {
    const snapshot = fixture()
    const view = render(<Composer snapshot={snapshot} pending />)
    fireEvent.click(screen.getByText('Help'))
    expect(screen.queryByRole('listbox')).toBeNull()
    view.rerender(<Composer snapshot={snapshot} />)
    await screen.findByRole('option', { name: /vim.*Terminal/i })
    expect(screen.getByRole('textbox')).toHaveFocus()
    expect(list).not.toHaveBeenCalled()
  })

  it('intercepts an unavailable desktop name with arguments and discards its dialog on thread switch', async () => {
    commands.mockResolvedValue({ commands: [{ ...command, name: 'compact', source: 'antigravity', description: 'Compact' }] })
    const view = render(<Composer snapshot={fixture({ provider: 'antigravity' })} />)
    const input = screen.getByRole('textbox')
    act(() => input.focus())
    fireEvent.change(input, { target: { value: '/compact' } })
    await screen.findByRole('option', { name: /compact.*Terminal/i })
    fireEvent.change(input, { target: { value: '/compact something' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByRole('dialog', { name: /compact/ })
    view.rerender(<Composer snapshot={fixture({ id: 'another' })} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(opened).not.toHaveBeenCalled()
  })
})
