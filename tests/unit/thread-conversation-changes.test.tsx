import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { ThreadSnapshot } from '../../shared/types/thread'
import { changeLanguage } from '../../src/i18n'
import { ThreadDockChanges } from '../../src/components/Threads/ThreadDockChanges'
import ThreadReviewHost from '../../src/components/Threads/ThreadReviewHost'
import { useThreadWorkbenchStore } from '../../src/store/thread-workbench.store'

vi.mock('../../src/components/Changes/ChangesPanel', () => ({
  ChangesPanel: () => <div>Branch origin/main</div>
}))

const original = window.oxe
afterEach(async () => {
  cleanup()
  window.oxe = original
  useThreadWorkbenchStore.setState({ views: {} })
  await changeLanguage('en')
})

const snapshot = {
  thread: { id: 'chat', workspaceId: 'ws', rootPath: '/repo', status: 'idle', observedLocation: { sameRepository: true, checkoutRoot: '/unrelated' } },
  events: [], turns: [{ id: 'older', sequence: 1, status: 'completed' }, { id: 'latest', sequence: 2, status: 'completed' }]
} as unknown as ThreadSnapshot

function Conversation() {
  const panel = useThreadWorkbenchStore(state => state.views.chat?.panel)
  return <>
    <ThreadDockChanges snapshot={snapshot} running={false} />
    {panel && <ThreadReviewHost snapshot={snapshot} panel={panel} drawer={false} availableWidth={1000}
      workbench={{ current: null }} onClose={vi.fn()} onReturnFocus={vi.fn()} onSendToConversation={vi.fn()} />}
  </>
}

function open(extraFiles = 2) {
  const file = (root: string, path: string) => ({ root, path, state: 'pending', preExists: true, postExists: true })
  const turnsFiles = vi.fn(async () => ({
    older: [file('/work/one', 'src/shared.ts')],
    latest: [file('/work/two', 'src/shared.ts'), ...Array.from({ length: extraFiles }, (_, n) => file('/work/two', `file-${n}.ts`))]
  }))
  const turnFileHunks = vi.fn(async (_id: string, turn: string, path: string) => [
    { id: 'h', oldStart: 0, newStart: 0, oldLines: [], newLines: [`${turn} edit in ${path}`] }
  ])
  const placeDiff = vi.fn()
  window.oxe = { thread: { turnsFiles, turnFileHunks, placeDiff } } as unknown as typeof window.oxe
  render(<Conversation />)
  return { turnsFiles, turnFileHunks, placeDiff }
}

it('opens the clicked checkpoint across worktrees and resets to the full dock list on View changes', async () => {
  const { turnsFiles, turnFileHunks, placeDiff } = open(124)
  const dock = within(await screen.findByTestId('thread-dock-changes'))
  fireEvent.click(dock.getByRole('button', { expanded: false }))
  const older = dock.getByTitle('/work/one/src/shared.ts')
  expect(older).toHaveTextContent('one')
  fireEvent.click(older)
  await screen.findByText(/older edit in src\/shared.ts/)
  expect(turnFileHunks.mock.calls).toEqual([['chat', 'older', 'src/shared.ts']])
  expect(screen.queryByText('Branch origin/main')).toBeNull()

  fireEvent.click(dock.getByText('View changes'))
  await screen.findByText(/latest edit in src\/shared.ts/)
  const review = within(screen.getByRole('tabpanel'))
  expect(review.getByRole('tree').children).toHaveLength(126)
  expect(review.getByTitle('/work/two/src/shared.ts')).toHaveAttribute('aria-current', 'true')
  fireEvent.click(review.getByTitle('/work/one/src/shared.ts'))
  await screen.findByText(/older edit in src\/shared.ts/)
  expect(turnFileHunks).toHaveBeenCalledTimes(3)
  expect(turnsFiles).toHaveBeenCalledTimes(1)
  expect(placeDiff).not.toHaveBeenCalled()
  fireEvent.click(review.getByText('Compare branches'))
  await screen.findByText('Branch origin/main')
})

it('keeps empty and failed checkpoint reads in Conversation and recovers on another selection', async () => {
  const { turnFileHunks } = open()
  turnFileHunks.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('Checkpoint unavailable'))
  const dock = within(await screen.findByTestId('thread-dock-changes'))
  fireEvent.click(dock.getByText('View changes'))
  await screen.findByText(/No change blocks to review/)
  const review = within(screen.getByRole('tabpanel'))
  fireEvent.click(review.getByText('file-0.ts'))
  expect(await review.findByRole('alert')).toHaveTextContent('Checkpoint unavailable')
  expect(screen.queryByText(/No change blocks to review/)).toBeNull()
  fireEvent.click(review.getByText('file-1.ts'))
  await review.findByText(/latest edit in file-1.ts/)
  expect(review.queryByRole('alert')).toBeNull()
  expect(screen.queryByText('Branch origin/main')).toBeNull()
})

it('opens from the keyboard and explains a missing hunk API in Portuguese', async () => {
  await changeLanguage('pt-BR')
  open()
  const dock = within(await screen.findByTestId('thread-dock-changes'))
  delete window.oxe.thread!.turnFileHunks
  dock.getByRole('button', { name: 'Ver alterações' }).focus()
  await userEvent.keyboard('{Enter}')
  expect(await screen.findByRole('alert')).toHaveTextContent('Reinicie o aplicativo atualizado para carregar este diff.')
  expect(screen.queryByText('Branch origin/main')).toBeNull()
})

it('navigates the conversation tree with one tab stop and only loads an activated row', async () => {
  const { turnFileHunks } = open()
  const dock = within(await screen.findByTestId('thread-dock-changes'))
  fireEvent.click(dock.getByText('View changes'))
  await screen.findByText(/latest edit in src\/shared.ts/)
  const rows = within(screen.getByRole('tree')).getAllByRole('treeitem')
  expect(rows.filter(row => row.tabIndex === 0)).toEqual([rows[0]])
  rows[0].focus()
  await userEvent.keyboard('{End}{Home}{ArrowDown}')
  expect(rows[1]).toHaveFocus()
  expect(turnFileHunks).toHaveBeenCalledTimes(1)
  await userEvent.keyboard('{Enter}')
  await screen.findByText(/latest edit in file-0.ts/)
  expect(rows[1]).toHaveAttribute('aria-selected', 'true')
})
