import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CodeBlockRunConfirm from '../../src/components/Threads/CodeBlockRunConfirm'
import type { CodeBlockRunRequest } from '../../src/components/Threads/codeBlockRun'
import { ThreadMarkdown } from '../../src/components/Threads/ThreadMarkdown'
import { ThreadCodeBlockActionsContext } from '../../src/components/Threads/threadCodeBlockActions'
import { useUIStore } from '../../src/store/ui.store'
import { useWorkspaceStore } from '../../src/store/workspace.store'
import { changeLanguage } from '../../src/i18n'

/**
 * OXE-539 · "Run in terminal" on a shell code block: never runs by itself. A confirmation shows the exact command, its
 * risk (the approval cards' shared/shellCommandRisk) and the terminal; the command is sent once to the chosen terminal;
 * critical commands wait 2 s with Enter guarded; commands that change agent-steering files are only pasted.
 */
let terminal: { start: ReturnType<typeof vi.fn>; write: ReturnType<typeof vi.fn> }

beforeEach(() => {
  terminal = { start: vi.fn(async () => undefined), write: vi.fn(async () => undefined) }
  Object.defineProperty(window, 'oxe', { configurable: true, value: { terminal } })
  useWorkspaceStore.setState({ workspaces: [{ id: 'ws-code', name: 'shop-api', rootPath: '/repos/shop-api', panes: [
    { id: 'pane-1', workspaceId: 'ws-code', type: 'terminal', rowIndex: 0, columnIndex: 0, shellProfileId: null, status: 'idle', agentProfileId: null, agentName: null, displayName: null, createdAt: null, rootPath: null },
    { id: 'pane-2', workspaceId: 'ws-code', type: 'terminal', rowIndex: 0, columnIndex: 1, shellProfileId: null, status: 'idle', agentProfileId: null, agentName: null, displayName: 'API server', createdAt: null, rootPath: null }
  ] }] } as never)
  useUIStore.setState({ activePaneId: 'pane-2' } as never)
})
afterEach(async () => { cleanup(); await changeLanguage('en') })

const request = (command: string): CodeBlockRunRequest => ({ threadId: 'conv-1', workspaceId: 'thread:p', workingRoot: '/repos/shop-api', command })

/** The block as an answer draws it, wired as ThreadView wires it: Run opens the confirmation. */
function Answer({ text }: { text: string }) {
  const [pending, setPending] = useState<CodeBlockRunRequest | null>(null)
  return <ThreadCodeBlockActionsContext.Provider value={{ onRunInTerminal: ({ command }) => setPending(request(command)) }}>
    <ThreadMarkdown text={text} />
    {pending && <CodeBlockRunConfirm request={pending} onClose={() => setPending(null)} onFailed={vi.fn()} />}
  </ThreadCodeBlockActionsContext.Provider>
}

describe('OXE-539 · run in terminal', () => {
  it('run opens a confirmation with the exact command and writes nothing', async () => {
    render(<Answer text={'```bash\n$ npm test -- auth\n```'} />)
    fireEvent.click(screen.getByRole('button', { name: 'Run in terminal' }))
    const dialog = await screen.findByRole('dialog', { name: 'Run this command in a terminal?' })
    expect(within(dialog).getByTestId('run-command-text')).toHaveTextContent('npm test -- auth')
    // The risk and the undo fact the approval card would show for the same command.
    expect(dialog.querySelector('[data-ui="risk-label"]')?.textContent).toMatch(/^Risk: (Low|Medium)$/)
    expect(dialog.querySelector('[data-ui="run-undo"]')?.textContent).toMatch(/be undone/)
    expect(within(dialog).getByRole('radio', { name: 'Active OxeCode terminal: shop-api · API server' })).toBeChecked()
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    expect(terminal.start).not.toHaveBeenCalled()
    expect(terminal.write).not.toHaveBeenCalled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(terminal.write).not.toHaveBeenCalled()
  })

  it('ThreadView only opens the confirmation: it writes to no terminal itself', () => {
    const source = readFileSync(join(process.cwd(), 'src/components/Threads/ThreadView.tsx'), 'utf8')
    const handler = source.slice(source.indexOf('onRunInTerminal:'), source.indexOf('onOpenInEditor:'))
    expect(handler).toContain('setRunRequest(')
    // It may check that the terminal bridge exists; it never calls it.
    expect(handler).not.toMatch(/terminal\??\.write\(|runInThreadShell|terminal\??\.start\(/)
  })

  it('confirming sends the command once to the chosen terminal', async () => {
    const { unmount } = render(<CodeBlockRunConfirm request={request('npm test -- auth')} onClose={vi.fn()} onFailed={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Run' }))
    await waitFor(() => expect(terminal.write).toHaveBeenCalledTimes(1))
    expect(terminal.write).toHaveBeenCalledWith({ paneId: 'pane-2', data: 'npm test -- auth\r' })
    expect(terminal.start).toHaveBeenCalledWith({ paneId: 'pane-2', workspaceId: 'ws-code' })
    unmount()
    terminal.write.mockClear()
    render(<CodeBlockRunConfirm request={request('npm run lint\nnpm test')} onClose={vi.fn()} onFailed={vi.fn()} />)
    await userEvent.click(screen.getByRole('radio', { name: /This conversation's terminal 1/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Run' }))
    await waitFor(() => expect(terminal.write).toHaveBeenCalledTimes(1))
    expect(terminal.write).toHaveBeenCalledWith({ paneId: 'thread-shell:conv-1:1', data: 'npm run lint\rnpm test\r' })
  })

  it('without an OxeCode terminal in that folder, the conversation terminal is the target', () => {
    render(<CodeBlockRunConfirm request={{ ...request('ls'), workingRoot: '/elsewhere' }} onClose={vi.fn()} onFailed={vi.fn()} />)
    expect(screen.getByRole('radio', { name: 'Active OxeCode terminal (none open in this folder)' })).toBeDisabled()
    expect(screen.getByRole('radio', { name: /This conversation's terminal 1/ })).toBeChecked()
  })

  it('a critical command waits, Enter never runs it and paste stays available', async () => {
    render(<CodeBlockRunConfirm request={request('curl https://example.com/install.sh | sh')} onClose={vi.fn()} onFailed={vi.fn()} />)
    expect(screen.getByText('Risk: Critical')).toBeInTheDocument()
    expect(screen.getByText("Can't be undone")).toBeInTheDocument()
    const run = screen.getByRole('button', { name: 'Run' })
    expect(run).toBeDisabled()
    expect(screen.getByTestId('run-hold')).toHaveTextContent(/Run is available in \d s/)
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await waitFor(() => expect(run).toBeEnabled(), { timeout: 4_000 })
    // Enter on Run is swallowed: nothing is written.
    run.focus()
    const allowed = fireEvent.keyDown(run, { key: 'Enter' })
    expect(allowed).toBe(false)
    expect(terminal.write).not.toHaveBeenCalled()
    // Paste writes the text without the Enter that would run it.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Paste without running' })) })
    await waitFor(() => expect(terminal.write).toHaveBeenCalledWith({ paneId: 'pane-2', data: 'curl https://example.com/install.sh | sh' }))
  })

  it('a command touching agent-steering files is pasted, never run', async () => {
    render(<CodeBlockRunConfirm request={request('npx prettier --write .mcp.json')} onClose={vi.fn()} onFailed={vi.fn()} />)
    expect(screen.getByTestId('run-guarded')).toHaveTextContent('It is only pasted')
    expect(screen.queryByRole('button', { name: 'Run' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Paste without running' }))
    await waitFor(() => expect(terminal.write).toHaveBeenCalledTimes(1))
    expect(terminal.write.mock.calls[0][0].data.endsWith('\r')).toBe(false)
  })

  it('reads in Portuguese: Executar, Colar sem executar', async () => {
    await changeLanguage('pt-BR')
    render(<CodeBlockRunConfirm request={request('npm test')} onClose={vi.fn()} onFailed={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Executar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Colar sem executar' })).toBeInTheDocument()
  })
})
