// OXE-579: OxeChat's Changes tab chooses its comparison. "Onde a tarefa começou" (the default) keeps the places view;
// "Comparar branches" shows OxeCode's ChangesPanel with its picker (mode, base ⇄ head), the batch send of line
// comments to the conversation and the review by another agent. The choice is kept per conversation.
// It renders the real ThreadChangesPanel over the real preload (tests/acceptance/f4/crf4-8-preload.ts, read only).
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { changeLanguage } from '../../src/i18n'
import { ThreadChangesPanel } from '../../src/components/Threads/ThreadChangesPanel'
import { useThreadWorkbenchStore } from '../../src/store/thread-workbench.store'
import { useDiffCommentsStore } from '../../src/store/diff-comments.store'
import type { DiffComment } from '../../shared/types/diff-comments'
import type { GitDiff } from '../../shared/types/git'
import type { ThreadSnapshot } from '../../shared/types/thread'
import type { ThreadPlace } from '../../shared/types/thread-places'
import type { Workspace } from '../../shared/types/workspace'
import { preloadOxe } from '../acceptance/f4/crf4-8-preload'

const PLACE: ThreadPlace = {
  id: 'pl-co', kind: 'checkout', path: '/repo', firstSeenAt: 1,
  base: { commit: 'abc1234ff', branch: 'main', capturedAt: 1, turnId: 't1' }, current: { branch: 'feat/login', commit: 'abc1234ff' },
  drift: null, writes: 1, files: ['README.md']
}
const README = { path: 'README.md', additions: 1, deletions: 0, mtime: 7, hunks: [{ header: '@@ -1,1 +1,2 @@', lines: [{ type: 'added' as const, oldLineNo: null, newLineNo: 2, content: 'More.' }] }] }
const placeDiff = (files: GitDiff['files']): GitDiff => ({ files, base: 'abc1234ff', includeUncommitted: true, compiledAt: 1 })

function main() {
  return preloadOxe({
    'thread.places': () => ({ places: [PLACE], capped: false, refused: 0 }),
    'thread.placeDiff': () => ({ place: PLACE, groups: { task: placeDiff([README]) } }),
    'thread.collisions': () => [],
    'git.getBranch': () => ({ branch: 'feat/login', shortSha: null }),
    'git.getDiffSummary': () => ({ files: [], additions: 0, deletions: 0, compiledAt: 1 }),
    'github.listBranches': () => [{ name: 'feat/login', remote: false }, { name: 'origin/main', remote: true }, { name: 'origin/develop', remote: true }],
    'github.listWorktrees': () => [],
    'github.resolveWorktreeBase': () => ({ baseRef: 'origin/main' })
  })
}

const snapshot = (id: string): ThreadSnapshot => ({ thread: { id, workspaceId: 'ws', projectId: 'project', rootPath: '/repo', provider: 'claude', title: 'Login', pinned: false, status: 'idle', nativeSessionId: null, createdAt: 1, updatedAt: 1 }, events: [] } as ThreadSnapshot)
const workspace = { id: 'ws', name: 'Repo', rootPath: '/repo', panes: [] } as unknown as Workspace

function open(id = 'thread-1', onSend = vi.fn(() => true)) {
  render(<ThreadChangesPanel snapshot={snapshot(id)} workspace={workspace} panel="changes" onClose={() => undefined} onSendToConversation={onSend} />)
  return onSend
}
const summaryBases = (invoked: Array<[string, unknown[]]>): string[] => invoked.filter(([key]) => key === 'git.getDiffSummary').map(([, args]) => (args[0] as { base: string }).base)

beforeEach(() => {
  localStorage.clear()
  useThreadWorkbenchStore.setState({ views: {} })
  useDiffCommentsStore.setState({ comments: [] })
})
afterEach(async () => { cleanup(); vi.restoreAllMocks(); await changeLanguage('en') })

describe('OXE-579 · the comparison of OxeChat\'s Changes tab', () => {
  test('o seletor aparece com o padrão da tarefa', async () => {
    await changeLanguage('pt-BR')
    main()
    open()
    const picker = await screen.findByRole('radiogroup', { name: 'Comparação das alterações' })
    const task = within(picker).getByRole('radio', { name: 'Onde a tarefa começou' })
    expect(task).toHaveAttribute('aria-checked', 'true')
    expect(within(picker).getByRole('radio', { name: 'Comparar branches' })).toHaveAttribute('aria-checked', 'false')
    expect(picker).toHaveAttribute('data-ui', 'segmented-control')
    // The default is today's places view, unchanged: compared with where the task began, and no branch picker.
    await waitFor(() => expect(document.body.textContent).toContain('onde a tarefa começou'))
    expect(document.querySelector('.places-changes')).not.toBeNull()
    expect(screen.queryByTestId('changes-panel')).toBeNull()
  })

  test('troca de base recarrega o diff', async () => {
    const ipc = main()
    const comment: DiffComment = { id: 'c1', workspaceId: 'ws', filePath: 'src/a.ts', side: 'new', lineNo: 3, lineContent: 'const a = 1', body: 'rename this', createdAt: 1 } as DiffComment
    useDiffCommentsStore.setState({ comments: [comment] })
    const onSend = open()
    await userEvent.click(await screen.findByRole('radio', { name: 'Compare branches' }))
    await screen.findByTestId('changes-panel', undefined, { timeout: 10_000 })
    expect(document.querySelector('.places-changes')).toBeNull()
    // OxeCode's picker: the mode, base ⇄ head, and the review by another agent.
    expect(screen.getByRole('button', { name: /^Change scope:/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Swap sides' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review with another agent' })).toBeInTheDocument()
    const base = await screen.findByRole('button', { name: 'Base (side A): origin/main' }, { timeout: 10_000 })
    await waitFor(() => expect(summaryBases(ipc.invoked)).toContain('origin/main'))
    // Another base reloads the diff against it.
    await userEvent.click(base)
    await userEvent.click(await screen.findByRole('button', { name: 'origin/develop' }, { timeout: 10_000 }))
    await screen.findByRole('button', { name: 'Base (side A): origin/develop' })
    await waitFor(() => expect(summaryBases(ipc.invoked).at(-1)).toBe('origin/develop'))
    // Line comments go to the conversation in one batch.
    await userEvent.click(screen.getByRole('button', { name: 'Send 1 comment to the agent' }))
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect(String((onSend.mock.calls[0] as unknown[])[0])).toContain('rename this')
  })

  test('a comparação salva volta ao reabrir', async () => {
    main()
    open('thread-1')
    await userEvent.click(await screen.findByRole('radio', { name: 'Compare branches' }))
    await screen.findByTestId('changes-panel', undefined, { timeout: 10_000 })
    cleanup()
    // The choice is persisted per conversation: after the app reloads it, the conversation opens on it again.
    const persisted = localStorage.getItem('oxespace-thread-workbench') ?? ''
    expect(persisted).toContain('thread-1')
    expect(persisted).toContain('branches')
    // A fresh start: the store forgets the session, storage keeps what was written, and the store reads it back.
    useThreadWorkbenchStore.setState({ views: {} })
    localStorage.setItem('oxespace-thread-workbench', persisted)
    await act(async () => { await useThreadWorkbenchStore.persist.rehydrate() })
    expect(useThreadWorkbenchStore.getState().views['thread-1']?.compare).toBe('branches')
    open('thread-1')
    expect(await screen.findByRole('radio', { name: 'Compare branches' })).toHaveAttribute('aria-checked', 'true')
    await screen.findByTestId('changes-panel', undefined, { timeout: 10_000 })
    cleanup()
    // Another conversation keeps its own: the default.
    open('thread-2')
    expect(await screen.findByRole('radio', { name: 'Where the task started' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByTestId('changes-panel')).toBeNull()
  })
})
