// The real desktop host must never request per-place diffs, including after upgrading old preferences.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { changeLanguage } from '../../src/i18n'
import ThreadReviewHost from '../../src/components/Threads/ThreadReviewHost'
import { useThreadWorkbenchStore } from '../../src/store/thread-workbench.store'
import { useDiffCommentsStore } from '../../src/store/diff-comments.store'
import type { DiffComment } from '../../shared/types/diff-comments'
import type { ThreadSnapshot } from '../../shared/types/thread'
import type { ThreadPlace } from '../../shared/types/thread-places'
import type { Workspace } from '../../shared/types/workspace'
import { preloadOxe } from '../acceptance/f4/crf4-8-preload'

const PLACE: ThreadPlace = {
  id: 'pl-co', kind: 'checkout', path: '/repo', firstSeenAt: 1,
  base: { commit: 'abc1234ff', branch: 'main', capturedAt: 1, turnId: 't1' }, current: { branch: 'feat/login', commit: 'abc1234ff' },
  drift: null, writes: 1, files: ['README.md']
}
// Regression fixture for a conversation spanning ten checkouts and 709 files.
const places = Array.from({ length: 10 }, (_, i) => ({
  ...PLACE, id: 'p' + i, path: '/repo-' + i,
  files: Array.from({ length: i === 9 ? 70 : 71 }, (_, n) => 'file-' + n + '.ts')
}))

function main() {
  return preloadOxe({
    'thread.places': () => ({ places, capped: false, refused: 0 }),
    'thread.placeDiff': () => { throw Error('Unexpected task-wide diff') },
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

function open(id = 'thread-1', onSend = vi.fn(() => true), drawer = false) {
  render(<ThreadReviewHost snapshot={snapshot(id)} workspace={workspace} panel="changes" drawer={drawer}
    availableWidth={960} workbench={{ current: null }} onClose={() => undefined}
    onReturnFocus={() => undefined} onSendToConversation={onSend} />)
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
  test.each(['pt-BR', 'en'] as const)('opens directly on branches without enumerating task worktrees (%s)', async locale => {
    await changeLanguage(locale)
    const ipc = main()
    open('thread-1', vi.fn(() => true), locale === 'pt-BR')
    await screen.findByTestId('changes-panel', undefined, { timeout: 10_000 })
    await waitFor(() => expect(summaryBases(ipc.invoked)).toContain('origin/main'))
    expect(document.querySelector('.places-changes')).toBeNull()
    expect(screen.queryByText(/Where the task started|Onde a tarefa começou|All changes|Todas as alterações|By turn|Por turno/i)).toBeNull()
    expect(ipc.invoked.filter(([key]) => key === 'thread.places' || key === 'thread.placeDiff')).toEqual([])
  })

  test('troca de base recarrega o diff', async () => {
    const ipc = main()
    const comment: DiffComment = { id: 'c1', workspaceId: 'ws', filePath: 'src/a.ts', side: 'new', lineNo: 3, lineContent: 'const a = 1', body: 'rename this', createdAt: 1 } as DiffComment
    useDiffCommentsStore.setState({ comments: [comment] })
    const onSend = open()
    await screen.findByTestId('changes-panel', undefined, { timeout: 10_000 })
    expect(document.querySelector('.places-changes')).toBeNull()
    // OxeCode's picker: the mode, base ⇄ head, and the review by another agent.
    expect(screen.getByRole('button', { name: /^Change scope:/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Swap sides' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review with another agent' })).toBeInTheDocument()
    const base = await screen.findByRole('button', { name: 'Base (side A): origin/main' }, { timeout: 10_000 })
    await waitFor(() => expect(summaryBases(ipc.invoked)).toContain('origin/main'))
    // Another base reloads the diff against it.
    base.focus()
    await userEvent.keyboard('{Enter}')
    await userEvent.click(await screen.findByRole('button', { name: 'origin/develop' }, { timeout: 10_000 }))
    await screen.findByRole('button', { name: 'Base (side A): origin/develop' })
    await waitFor(() => expect(summaryBases(ipc.invoked).at(-1)).toBe('origin/develop'))
    // Line comments go to the conversation in one batch.
    await userEvent.click(screen.getByRole('button', { name: 'Send 1 comment to the agent' }))
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect(String((onSend.mock.calls[0] as unknown[])[0])).toContain('rename this')
  })

  test('ignores a saved task comparison, keeps the width and restores the checkout refs', async () => {
    const ipc = main()
    localStorage.setItem('oxespace-thread-workbench', JSON.stringify({
      state: { views: { 'thread-1': { panel: null, width: 510, compare: 'task' } } }, version: 0
    }))
    localStorage.setItem('oxe.changes.compare:/repo', JSON.stringify({ base: 'origin/develop', head: null, mode: 'merge-base' }))
    await act(async () => { await useThreadWorkbenchStore.persist.rehydrate() })
    expect(useThreadWorkbenchStore.getState().views['thread-1']?.width).toBe(510)
    for (const id of ['thread-1', 'thread-2']) {
      open(id)
      await screen.findByRole('button', { name: 'Base (side A): origin/develop' }, { timeout: 10_000 })
      cleanup()
    }
    expect(summaryBases(ipc.invoked)).toContain('origin/develop')
    expect(ipc.invoked.some(([key]) => key === 'thread.placeDiff')).toBe(false)
  })
})
