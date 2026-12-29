// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { changeLanguage, i18n } from '../../src/i18n'
import { useAgentPastePicker } from '../../src/lib/agentPastePicker'
import { useDiffCommentsStore } from '../../src/store/diff-comments.store'
import { useWorkspaceStore } from '../../src/store/workspace.store'
import { AskAgent } from '../../src/components/OxeQuery/AskAgent'
import { AgentPasteDialog } from '../../src/components/Review/AgentPasteDialog'
import { WorkspaceReviewPanel } from '../../src/components/Workspace/WorkspaceReviewPanel'
import { formatDiffComments, type DiffComment } from '../../shared/types/diff-comments'
import type { Workspace } from '../../shared/types/workspace'
import { preloadOxe } from '../acceptance/f4/crf4-8-preload'

vi.mock('../../src/hooks/useGitBranch', () => ({ useGitBranch: () => ({ branch: 'main', detached: false, shortSha: null, error: null }) }))

function Picker() {
  const picker = useAgentPastePicker(state => state.picker)
  return picker ? <AgentPasteDialog prompt={picker.prompt} targets={picker.targets} onChoose={picker.choose}
    onCancel={() => picker.choose()} /> : null
}

const note = (id: string, filePath: string): DiffComment => ({
  id, filePath, workspaceId: 'w', side: 'new', lineNo: 1, lineContent: 'const a = 1', body: 'Review ' + id, createdAt: 123
})
const drafts = [note('a', 'src/a.ts'), note('b', 'src/b.ts')]
const workspace = { id: 'w', name: 'Project', rootPath: '/repo', panes: ['one', 'two'].map(id => ({
  id, type: 'terminal', displayName: 'Agent', workspaceId: 'w', rootPath: '/repo'
})) } as unknown as Workspace
const scope = { rootPath: '/repo', isWorktree: false, folderName: 'repo', paneId: null }
const text = (key: 'uncertain' | 'pasted' | 'changed' | 'cancelled') => i18n.t(`agentPaste.${key}`, { ns: 'code' })

async function setup(language = 'en') {
  await changeLanguage(language)
  const status = vi.fn((id: unknown) => ({ running: true, sessionId: 'pty-' + String(id) }))
  const write = vi.fn()
  preloadOxe({
    'git.getBranch': () => ({ branch: 'main', shortSha: null }),
    'git.getDiffSummary': () => ({ files: [], additions: 0, deletions: 0, compiledAt: 123 }),
    'github.listBranches': () => [], 'github.listWorktrees': () => [],
    'github.resolveWorktreeBase': () => ({ baseRef: 'main' }),
    'terminal.status': status, 'terminal.write': write
  })
  useWorkspaceStore.setState({ workspaces: [workspace], activeWorkspaceId: 'w', shellProfiles: [] })
  useDiffCommentsStore.setState({ comments: [...drafts, { ...note('other', 'other.ts'), workspaceId: 'elsewhere' }] })
  render(<><WorkspaceReviewPanel workspace={workspace} scope={scope as never} isExpanded={false}
    onCollapse={() => undefined} onToggleExpanded={() => undefined} /><Picker /></>)
  const begin = await screen.findByRole('button', { name: /Send 2 comments|Enviar 2 comentários/i }, { timeout: 10000 })
  fireEvent.click(begin)
  const select = await screen.findByRole('combobox', { name: /Terminal de destino|Destination terminal/i })
  expect(write).not.toHaveBeenCalled()
  const paste = screen.getByRole('button', { name: /^(Colar|Paste)$/ })
  expect(paste).toBeDisabled()
  fireEvent.change(select, { target: { value: 'two' } })
  return { status, write, paste, begin }
}

afterEach(() => {
  cleanup()
  useAgentPastePicker.getState().picker?.choose()
  localStorage.clear()
  vi.restoreAllMocks()
})

function pending() {
  const persisted = JSON.parse(localStorage.getItem('oxe-diff-comments-v1')!).state.comments
  expect(persisted).toEqual([...drafts, { ...note('other', 'other.ts'), workspaceId: 'elsewhere' }])
}

test('Code pastes once into the chosen session without Enter and preserves the drafts across reload', async () => {
  const { write, paste, begin } = await setup()
  fireEvent.click(paste)
  await screen.findByText(text('pasted'))
  expect(write).toHaveBeenCalledExactlyOnceWith({
    paneId: 'two', pasteTarget: { workspaceId: 'w', sessionId: 'pty-two' },
    data: '\x1b[200~' + formatDiffComments(drafts) + '\x1b[201~'
  })
  expect(begin).toBeEnabled()
  pending()
  await act(async () => { await useDiffCommentsStore.persist.rehydrate() })
  expect(useDiffCommentsStore.getState().comments.slice(0, 2)).toEqual(drafts)
})

test('a replaced session is refused and retry asks again', async () => {
  const { status, write, paste } = await setup()
  status.mockReturnValueOnce({ running: true, sessionId: 'replaced' })
  fireEvent.click(paste)
  await screen.findByText(text('changed'))
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await screen.findByRole('dialog')
  expect(write).not.toHaveBeenCalled()
  pending()
})

test('Escape cancels without a failure or resend action', async () => {
  const { write, paste } = await setup()
  fireEvent.keyDown(paste, { key: 'Escape' })
  await screen.findByText(text('cancelled'))
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  expect(write).not.toHaveBeenCalled()
  pending()
})

test.each(['pt-BR', 'en'])('lost acknowledgement keeps the batch and warns before another paste · %s', async language => {
  const { write, paste } = await setup(language)
  write.mockRejectedValueOnce(new Error('Lost acknowledgement'))
  fireEvent.click(paste)
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1))
  expect(text('uncertain')).not.toMatch(/agentPaste/)
  await screen.findByText(text('uncertain'))
  expect(screen.queryByRole('button', { name: /Try again|Tentar de novo/ })).toBeNull()
  pending()
})

test('Query keeps the request and shows an uncertain result inside the active dialog', async () => {
  await changeLanguage('en')
  const write = vi.fn().mockRejectedValueOnce(new Error('Lost acknowledgement'))
  preloadOxe({
    'terminal.status': id => ({ running: true, sessionId: 'pty-' + String(id) }), 'terminal.write': write
  })
  useWorkspaceStore.setState({ workspaces: [workspace], activeWorkspaceId: 'w' })
  render(<><AskAgent context={{ engine: 'postgres', connectionName: 'demo', environment: 'test' }}
    hasError={false} hasPlan={false} /><Picker /></>)
  fireEvent.keyDown(screen.getByRole('button', { name: /Ask agent/i }), { key: 'ArrowDown' })
  fireEvent.click(await screen.findByText('Write a query…'))
  const input = await screen.findByRole('textbox')
  fireEvent.change(input, { target: { value: 'Show the table names' } })
  fireEvent.click(screen.getByRole('button', { name: 'Paste prompt' }))
  const select = await screen.findByRole('combobox', { name: 'Destination terminal' })
  fireEvent.change(select, { target: { value: 'two' } })
  fireEvent.click(screen.getByRole('button', { name: 'Paste' }))
  const dialog = await screen.findByRole('dialog', { name: 'Write a query' })
  await within(dialog).findByText(text('uncertain'))
  expect(write).toHaveBeenCalledTimes(1)
  expect(input).toHaveValue('Show the table names')
})
