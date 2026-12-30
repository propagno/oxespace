// @vitest-environment jsdom
// PTY paste is distinct from a delivered review. Keep the frozen OXE-129 fixture intact.
import { useAgentPastePicker } from '../../src/lib/agentPastePicker'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { changeLanguage } from '../../src/i18n'
import { useDiffCommentsStore } from '../../src/store/diff-comments.store'
import { useTerminalStore } from '../../src/store/terminal.store'
import { useWorkspaceStore } from '../../src/store/workspace.store'
import { formatDiffComments, type DiffComment } from '../../shared/types/diff-comments'
import type { Workspace, WorkspacePane } from '../../shared/types/workspace'
import { preloadOxe } from '../acceptance/f4/crf4-8-preload'

vi.mock('../../src/hooks/useGitBranch', () => ({ useGitBranch: () => ({ branch: 'main', detached: false, shortSha: null, error: null }) }))

const NOW = Date.UTC(2026, 10, 14, 15, 30)
const comment = (id: string, over: Partial<DiffComment> & { sentAt?: number }): DiffComment => ({
  id, workspaceId: 'ws-1', filePath: 'src/a.ts', side: 'new', lineNo: 1, lineContent: 'const a = 1', body: `note ${id}`, createdAt: NOW, ...over
}) as DiffComment
const PENDING = [
  comment('c1', { filePath: 'src/a.ts', side: 'new', lineNo: 3, lineContent: 'const a = 1', body: 'rename this' }),
  comment('c2', { filePath: 'src/a.ts', side: 'old', lineNo: 9, lineContent: 'return x', body: 'why removed?' }),
  comment('c3', { filePath: 'src/b.ts', side: 'new', lineNo: 4, lineContent: 'export const b = 2', body: 'add a test' })
]
const SENT = comment('c0', { lineNo: 1, body: 'already sent', sentAt: NOW - 60_000 } as Partial<DiffComment>)
const OTHER = comment('x1', { workspaceId: 'ws-2', body: 'other workspace' })

const pane = { id: 'p1', workspaceId: 'ws-1', type: 'terminal', rowIndex: 0, columnIndex: 0, status: 'running', agentProfileId: null, agentName: 'Claude', displayName: null, shellProfileId: null, rootPath: null, createdAt: null } as unknown as WorkspacePane
const workspace = (panes: WorkspacePane[]): Workspace => ({ id: 'ws-1', name: 'demo', rootPath: '/repo', defaultShellProfileId: null, panes } as unknown as Workspace)
const SCOPE = { rootPath: '/repo', isWorktree: false, folderName: 'repo', paneId: null }

function main() {
  return preloadOxe({
    'git.getBranch': () => ({ branch: 'main', shortSha: null }),
    'git.getDiffSummary': () => ({ files: [], additions: 0, deletions: 0, compiledAt: NOW }),
    'github.listBranches': () => [],
    'github.listWorktrees': () => [],
    'github.resolveWorktreeBase': () => ({ baseRef: 'main' }),
    'terminal.status': () => ({ running: true, sessionId: 'pty-1' }),
    'terminal.write': () => undefined,
    'terminal.start': () => undefined
  })
}

async function renderCode(panes: WorkspacePane[] = [pane]) {
  const ipc = main()
  useWorkspaceStore.setState({ workspaces: [workspace(panes)], activeWorkspaceId: 'ws-1', shellProfiles: [] })
  const { WorkspaceReviewPanel } = await import('../../src/components/Workspace/WorkspaceReviewPanel')
  render(<WorkspaceReviewPanel workspace={workspace(panes)} scope={SCOPE as never} isExpanded={false} onCollapse={() => undefined} onToggleExpanded={() => undefined} />)
  await screen.findByTestId('changes-panel', undefined, { timeout: 10_000 })
  return ipc
}

const sendButton = (name: RegExp | string) => screen.findByRole('button', { name }, { timeout: 10_000 })
beforeEach(async () => {
  await changeLanguage('pt-BR')
  localStorage.clear()
  useDiffCommentsStore.setState({ comments: [SENT, ...PENDING, OTHER] })
  useTerminalStore.setState({ panes: { p1: { ...useTerminalStore.getState().getStatus('p1'), status: 'running' } }, activePaneId: 'p1' })
})
afterEach(() => { cleanup(); document.body.innerHTML = ''; vi.restoreAllMocks() })

test('Code pastes scoped notes with a PTY identity and keeps them pending for explicit resolution', async () => {
  const ipc = await renderCode()
  const button = await sendButton('Enviar 3 comentários ao agente')
  fireEvent.click(button)
  fireEvent.click(button)
  await waitFor(() => expect(useAgentPastePicker.getState().picker?.targets).toHaveLength(1))
  expect(ipc.invoked.some(([key]) => key === 'terminal.write')).toBe(false)
  useAgentPastePicker.getState().picker!.choose('p1')
  await waitFor(() => expect(ipc.invoked.some(([key]) => key === 'terminal.write')).toBe(true))
  const writes = ipc.invoked.filter(([key]) => key === 'terminal.write').map(([, args]) => args[0])
  expect(writes).toEqual([{
    paneId: 'p1', pasteTarget: { workspaceId: 'ws-1', sessionId: 'pty-1' },
    data: '\u001b[200~' + formatDiffComments(PENDING) + '\u001b[201~'
  }])
  expect(useDiffCommentsStore.getState().comments).toEqual([SENT, ...PENDING, OTHER])
  expect(await sendButton('Enviar 3 comentários ao agente')).toBeTruthy()
  expect(ipc.invoked.some(([key]) => key === 'terminal.start')).toBe(false)
}, 20_000)

test('refuses to paste a range which is no longer in the changed files', async () => {
  useDiffCommentsStore.setState({ comments: PENDING.map(note => ({ ...note, checkout: '/repo' })) })
  const ipc = await renderCode()
  fireEvent.click(await sendButton('Enviar 3 comentários ao agente'))
  await screen.findByText('Confira as linhas alteradas antes de enviar')
  expect(ipc.invoked.some(([key]) => key === 'terminal.write' || key === 'terminal.status')).toBe(false)
}, 20_000)
