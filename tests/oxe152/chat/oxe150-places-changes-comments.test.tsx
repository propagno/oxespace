import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { changeLanguage } from '../../../src/i18n'
import { formatDiffComments } from '../../../shared/types/diff-comments'
import type { GitDiffLine } from '../../../shared/types/git'
import { useDiffCommentsStore } from '../../../src/store/diff-comments.store'
import { PlacesChanges, threadCommentScope } from '../../../src/components/Threads/PlacesChanges'

type PlaceChangedListener = (event: { threadId: string }) => void

const PLACE = {
  id: 'pl-tree',
  kind: 'worktree',
  path: '/repo-trees/oxe-150',
  base: { commit: '9bb5339abc', branch: 'feat/oxe-150', turnId: 'turn-1' },
  current: { branch: 'feat/oxe-150', commit: 'def456' },
  writes: 1,
  files: [],
  drift: null
}

function makeDiff(lines: GitDiffLine[]) {
  return {
    place: PLACE,
    groups: {
      task: {
        files: [
          {
            path: 'src/app.ts',
            additions: lines.filter((line) => line.type === 'added').length,
            deletions: lines.filter((line) => line.type === 'removed').length,
            mtime: 1,
            hunks: [
              {
                header: '@@ -1,2 +1,2 @@',
                lines
              }
            ]
          }
        ],
        base: '9bb5339',
        includeUncommitted: true,
        compiledAt: 1
      }
    }
  }
}

function mockPlacesBridge(initialLines: GitDiffLine[]) {
  let currentLines = initialLines
  const listeners: PlaceChangedListener[] = []
  const thread = {
    places: vi.fn(async () => ({ places: [PLACE], capped: false })),
    placeDiff: vi.fn(async () => makeDiff(currentLines)),
    onPlacesChanged: vi.fn((listener: PlaceChangedListener) => {
      listeners.push(listener)
      return () => {
        const index = listeners.indexOf(listener)
        if (index >= 0) listeners.splice(index, 1)
      }
    })
  }
  Object.assign(window, {
    oxe: {
      ...(window as unknown as { oxe?: object }).oxe,
      thread
    }
  })
  return {
    thread,
    updateLines(next: GitDiffLine[]) {
      currentLines = next
      for (const listener of listeners) listener({ threadId: 'thread-1' })
    }
  }
}

const INITIAL_LINES: GitDiffLine[] = [
  { type: 'removed', content: 'const oldVal = 0', oldLineNo: 1, newLineNo: null },
  { type: 'added', content: 'const nextVal = 1', oldLineNo: null, newLineNo: 1 },
  { type: 'added', content: 'export const ready = true', oldLineNo: null, newLineNo: 2 }
]

async function addLineComment(lineNo: number, side: 'old' | 'new', body: string, viaCtrlEnter = false): Promise<void> {
  const buttons = screen.getAllByTestId('places-line-comment-btn')
  const target = buttons.find((el) => el.getAttribute('data-line-no') === String(lineNo) && el.getAttribute('data-side') === side)
  if (!target) throw new Error(`Comment trigger not found for ${side}:${lineNo}`)
  fireEvent.click(target)
  const composer = screen.getByTestId('places-line-composer')
  const textbox = within(composer).getByRole('textbox')
  fireEvent.change(textbox, { target: { value: body } })
  if (viaCtrlEnter) {
    fireEvent.keyDown(textbox, { key: 'Enter', ctrlKey: true })
  } else {
    const saveButton = within(composer).getAllByRole('button').find((el) => el.getAttribute('data-variant') === 'primary')
    if (!saveButton) throw new Error('Primary save button not found in line composer')
    fireEvent.click(saveButton)
  }
}

beforeEach(async () => {
  await changeLanguage('pt-BR')
  localStorage.clear()
  useDiffCommentsStore.setState({ comments: [] })
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-density')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-density')
})

describe('OXE-150 · PlacesChanges diff line comments batch send', () => {
  test('sends N pending diff line comments to the active conversation in one batch and marks each Sent until line changes across themes and densities', async () => {
    const scenarios = [
      { theme: 'light', density: 'compact', lang: 'pt-BR' as const, sendRegex: /^Enviar 2 comentários ao agente$/, sentRegex: /Enviado.*\d{1,2}:\d{2}/ },
      { theme: 'dark', density: 'comfortable', lang: 'en' as const, sendRegex: /^Send 2 comments to the agent$/i, sentRegex: /Sent.*\d{1,2}:\d{2}/ }
    ]

    for (const scenario of scenarios) {
      cleanup()
      localStorage.clear()
      useDiffCommentsStore.setState({ comments: [] })
      await changeLanguage(scenario.lang)
      document.documentElement.setAttribute('data-theme', scenario.theme)
      document.documentElement.setAttribute('data-density', scenario.density)

      // Seed an unrelated conversation in the same workspace to verify thread isolation (Risco 1).
      useDiffCommentsStore.getState().add({
        workspaceId: threadCommentScope('thread-other', 'ws-1'),
        filePath: 'src/app.ts',
        side: 'new',
        lineNo: 1,
        lineContent: 'const nextVal = 1',
        body: 'belongs to another thread'
      })

      const bridge = mockPlacesBridge(INITIAL_LINES)
      const onSend = vi.fn(async () => true)
      const { container } = render(<PlacesChanges threadId="thread-1" workspaceId="ws-1" onSend={onSend} />)
      await screen.findByText('src/app.ts')

      // RT-3: zero raw <button> elements inside PlacesChanges.
      expect(container.querySelectorAll('button:not([data-ui])')).toHaveLength(0)
      expect(screen.queryByText('belongs to another thread')).toBeNull()

      // Add 2 comments: first via Ctrl+Enter (saves without sending), second via button.
      await addLineComment(1, 'new', 'rename nextVal', true)
      await addLineComment(1, 'old', 'keep old fallback', false)
      expect(onSend).not.toHaveBeenCalled()

      // Send button uses src/ui Button primary sm with the pending count for this conversation only.
      const sendBtn = screen.getByRole('button', { name: scenario.sendRegex })
      expect(sendBtn).toHaveAttribute('data-ui', 'button')
      expect(sendBtn).toHaveAttribute('data-variant', 'primary')
      expect(sendBtn).toHaveAttribute('data-size', 'sm')
      expect(container.querySelectorAll('button:not([data-ui])')).toHaveLength(0)

      const pendingBefore = useDiffCommentsStore.getState().comments.filter(
        (item) => item.workspaceId === threadCommentScope('thread-1', 'ws-1') && item.sentAt == null
      )
      expect(pendingBefore).toHaveLength(2)

      fireEvent.click(sendBtn)

      await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
      expect(onSend).toHaveBeenCalledWith(formatDiffComments(pendingBefore))

      // Pending send button disappears and both cards display the localized Sent badge with timestamp.
      await waitFor(() => expect(screen.queryByRole('button', { name: scenario.sendRegex })).toBeNull())
      const badges = await screen.findAllByTestId('places-comment-sent')
      expect(badges).toHaveLength(2)
      for (const badge of badges) {
        expect(badge.textContent).toMatch(scenario.sentRegex)
      }

      // Persisted sentAt survives in oxe-diff-comments-v1 without touching the other thread's comment.
      const persisted = JSON.parse(localStorage.getItem('oxe-diff-comments-v1') ?? '{}')?.state?.comments ?? []
      const sentPersisted = persisted.filter((item: { workspaceId: string; sentAt?: number }) =>
        item.workspaceId === threadCommentScope('thread-1', 'ws-1') && typeof item.sentAt === 'number'
      )
      expect(sentPersisted).toHaveLength(2)

      // When new:1 changes content in the diff, its sent comment disappears; unchanged old:1 stays visible.
      act(() => {
        bridge.updateLines([
          { type: 'removed', content: 'const oldVal = 0', oldLineNo: 1, newLineNo: null },
          { type: 'added', content: 'const renamedVal = 2', oldLineNo: null, newLineNo: 1 },
          { type: 'added', content: 'export const ready = true', oldLineNo: null, newLineNo: 2 }
        ])
      })

      await waitFor(() => expect(screen.queryByText('rename nextVal')).toBeNull())
      expect(screen.getByText('keep old fallback')).toBeInTheDocument()
      expect(screen.getAllByTestId('places-comment-sent')).toHaveLength(1)
    }
  })

  test('shows localized failure notice with Retry action and keeps all N comments unsent when onSend rejects', async () => {
    const scope = threadCommentScope('thread-1', 'ws-1')

    // 1) Portuguese (pt-BR) with rejected promise, then successful retry
    await changeLanguage('pt-BR')
    mockPlacesBridge(INITIAL_LINES)
    const onSendPt = vi.fn<(_text: string) => Promise<boolean>>().mockRejectedValueOnce(new Error('send failed')).mockResolvedValueOnce(true)
    render(<PlacesChanges threadId="thread-1" workspaceId="ws-1" onSend={onSendPt} />)
    await screen.findByText('src/app.ts')

    await addLineComment(1, 'new', 'ajustar nome')
    await addLineComment(2, 'new', 'cobrir com teste')

    fireEvent.click(screen.getByRole('button', { name: 'Enviar 2 comentários ao agente' }))

    const retryPt = await screen.findByRole('button', { name: 'Tentar de novo' })
    const noticePt = retryPt.closest('[role="status"]') as HTMLElement
    expect(noticePt).not.toBeNull()
    expect(retryPt).toHaveAttribute('data-ui', 'button')
    expect(noticePt.textContent?.replace('Tentar de novo', '').trim()).not.toBe('')
    expect(noticePt.textContent).not.toMatch(/changes\.comments\./)
    const noticeTextPt = noticePt.textContent

    // 0 comments marked as sent; all 2 remain pending.
    const afterFail = useDiffCommentsStore.getState().comments.filter((item) => item.workspaceId === scope)
    expect(afterFail).toHaveLength(2)
    expect(afterFail.filter((item) => item.sentAt != null)).toHaveLength(0)
    expect(screen.queryAllByTestId('places-comment-sent')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Enviar 2 comentários ao agente' })).toBeInTheDocument()

    // Clicking Retry resends all 2 pending comments in one batch and marks them Sent.
    fireEvent.click(retryPt)
    await waitFor(() => expect(onSendPt).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getAllByTestId('places-comment-sent')).toHaveLength(2))
    expect(useDiffCommentsStore.getState().comments.filter((item) => item.workspaceId === scope && item.sentAt != null)).toHaveLength(2)

    cleanup()
    localStorage.clear()
    useDiffCommentsStore.setState({ comments: [] })

    // 2) English (en) with false return value
    await changeLanguage('en')
    mockPlacesBridge(INITIAL_LINES)
    const onSendEn = vi.fn<(_text: string) => Promise<boolean>>().mockResolvedValueOnce(false)
    render(<PlacesChanges threadId="thread-1" workspaceId="ws-1" onSend={onSendEn} />)
    await screen.findByText('src/app.ts')

    await addLineComment(1, 'new', 'rename this')
    await addLineComment(2, 'new', 'add unit test')

    fireEvent.click(screen.getByRole('button', { name: /^Send 2 comments to the agent$/i }))

    const retryEn = await screen.findByRole('button', { name: 'Try again' })
    const noticeEn = retryEn.closest('[role="status"]') as HTMLElement
    expect(noticeEn).not.toBeNull()
    expect(retryEn).toHaveAttribute('data-ui', 'button')
    expect(noticeEn.textContent?.replace('Try again', '').trim()).not.toBe('')
    expect(noticeEn.textContent).not.toMatch(/changes\.comments\./)
    expect(noticeEn.textContent).not.toBe(noticeTextPt)
    expect(useDiffCommentsStore.getState().comments.filter((item) => item.workspaceId === scope && item.sentAt != null)).toHaveLength(0)
  })
})

test('bounds concurrent diffs, coalesces refreshes and stops queued reads on close', async () => {
  const bridge = mockPlacesBridge(INITIAL_LINES)
  bridge.thread.places.mockResolvedValue({ places: Array.from({ length: 5 }, (_, i) => ({
    ...PLACE, id: 'tree-' + i, path: '/repo/' + i
  })), capped: false })
  const complete: Array<() => void> = []
  bridge.thread.placeDiff.mockImplementation(() => new Promise(resolve => {
    complete.push(() => resolve(makeDiff(INITIAL_LINES)))
  }))
  const view = render(<PlacesChanges threadId="thread-1" />)
  await waitFor(() => expect(complete).toHaveLength(2))
  bridge.updateLines(INITIAL_LINES)
  bridge.updateLines(INITIAL_LINES)
  expect(bridge.thread.places).toHaveBeenCalledTimes(1)
  for (let i = 0; i < 5; i++) await act(async () => { complete[i]() })
  expect(bridge.thread.places).toHaveBeenCalledTimes(2)
  expect(complete).toHaveLength(7)
  view.unmount()
  await act(async () => { complete[5](); complete[6]() })
  expect(complete).toHaveLength(7)
})

test('large diffs mount only near blocks and retain a focused draft across scrolling', async () => {
  const observers = new Map<Element, IntersectionObserverCallback>()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(element: Element): void { observers.set(element, this.callback) }
    unobserve(element: Element): void { observers.delete(element) }
    disconnect(): void { observers.clear() }
  })
  try {
    mockPlacesBridge(Array.from({ length: 12722 }, (_, i) => ({
      type: 'added', content: 'line ' + (i + 1), oldLineNo: null, newLineNo: i + 1
    })))
    const view = render(<PlacesChanges threadId="thread-1" />)
    await waitFor(() => expect(observers.size).toBeGreaterThan(1))
    const blocks = [...observers.keys()]
    const show = (target: Element, isIntersecting: boolean): void => {
      act(() => observers.get(target)!([{ target, isIntersecting, boundingClientRect: target.getBoundingClientRect() } as IntersectionObserverEntry], {} as IntersectionObserver))
    }
    show(blocks[0], true)
    expect(view.container.querySelectorAll('.place-hunk-row').length).toBeLessThan(100)
    fireEvent.click(screen.getAllByTestId('places-line-comment-btn')[0])
    const draft = within(screen.getByTestId('places-line-composer')).getByRole('textbox')
    fireEvent.change(draft, { target: { value: 'review draft' } })
    act(() => draft.focus())
    show(blocks[0], false)
    show(blocks[blocks.length - 1], true)
    expect(screen.getByText('line 12722')).toBeInTheDocument()
    expect(draft).toHaveFocus()
    act(() => draft.blur())
    expect(screen.queryByText('line 1')).toBeNull()
    show(blocks[0], true)
    expect(screen.getByDisplayValue('review draft')).toBeInTheDocument()
    view.unmount()
    expect(observers.size).toBe(0)
  } finally {
    vi.unstubAllGlobals()
  }
})

test('scopes a note to one worktree even with identical content and paths', async () => {
  const { thread } = mockPlacesBridge(INITIAL_LINES)
  const other = { ...PLACE, id: 'other', path: '/repo-trees/other' }
  thread.places.mockResolvedValue({ places: [PLACE, other], capped: false })
  thread.placeDiff.mockImplementation(async (...args: unknown[]) => ({
    ...makeDiff(INITIAL_LINES), place: args[1] === other.id ? other : PLACE
  }))
  const onSend = vi.fn(async (_text: string) => true)
  render(<PlacesChanges threadId="thread-1" workspaceId="ws-1" onSend={onSend} />)
  await waitFor(() => expect(screen.getAllByText('src/app.ts')).toHaveLength(2))
  await addLineComment(1, 'new', 'only this checkout')
  expect(screen.getAllByText('only this checkout')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: /Enviar 1 comentário/ }))
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
  expect(onSend.mock.calls[0][0]).toContain(PLACE.path)
})

test('checks the current diff before send even when the watcher has not fired', async () => {
  const { thread } = mockPlacesBridge(INITIAL_LINES)
  const onSend = vi.fn(async () => true)
  render(<PlacesChanges threadId="thread-1" workspaceId="ws-1" onSend={onSend} />)
  await screen.findByText('src/app.ts')
  await addLineComment(1, 'new', 'pending change')
  thread.placeDiff.mockResolvedValue(makeDiff(INITIAL_LINES.slice(2)))
  fireEvent.click(screen.getByRole('button', { name: /Enviar 1 comentário/ }))
  await waitFor(() => expect(thread.placeDiff).toHaveBeenCalledTimes(2))
  expect(await screen.findByTestId('places-stale-comment')).toHaveTextContent('pending change')
  expect(onSend).not.toHaveBeenCalled()
  expect(useDiffCommentsStore.getState().comments[0].sentAt).toBeUndefined()
})

test('repositions a uniquely matched line, but holds an ambiguous move for manual selection', async () => {
  const bridge = mockPlacesBridge(INITIAL_LINES)
  const onSend = vi.fn(async (_text: string) => true)
  render(<PlacesChanges threadId="thread-1" workspaceId="ws-1" onSend={onSend} />)
  await screen.findByText('src/app.ts')
  await addLineComment(1, 'new', 'follow this line')
  const moved = INITIAL_LINES.slice(1).map(row => ({ ...row, newLineNo: row.newLineNo! + 4 }))
  act(() => bridge.updateLines(moved))
  await waitFor(() => expect(screen.getAllByTestId('places-line-comment-btn')[0]).toHaveAttribute('data-line-no', '5'))
  expect(screen.getByTestId('places-line-comment')).toHaveTextContent('follow this line')
  act(() => bridge.updateLines([...moved, ...moved.map(row => ({ ...row, newLineNo: row.newLineNo + 2 }))]))
  const held = await screen.findByTestId('places-stale-comment')
  expect(held).toHaveTextContent('follow this line')
  expect(screen.queryByRole('button', { name: /Enviar 1 comentário/ })).toBeNull()
  act(() => bridge.updateLines([INITIAL_LINES[2]]))
  await waitFor(() => expect(screen.getAllByTestId('places-line-comment-btn')).toHaveLength(1))
  fireEvent.click(within(held).getByText('Selecionar outra linha'))
  fireEvent.click(screen.getByTestId('places-line-comment-btn'))
  const input = screen.getByRole('textbox')
  expect(input).toHaveValue('follow this line')
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true })
  expect(screen.queryByTestId('places-stale-comment')).toBeNull()
  expect(useDiffCommentsStore.getState().comments).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: /Enviar 1 comentário/ }))
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
  expect(onSend.mock.calls[0][0]).toContain('Line: 2 (new side)')
})

test('never sends a note after closing the review during the preflight read', async () => {
  const { thread } = mockPlacesBridge(INITIAL_LINES)
  const onSend = vi.fn(async () => true)
  const view = render(<PlacesChanges threadId="thread-1" workspaceId="ws-1" onSend={onSend} />)
  await screen.findByText('src/app.ts')
  await addLineComment(1, 'new', 'cancel when closed')
  let finish!: () => void
  thread.placeDiff.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve(makeDiff(INITIAL_LINES))
  }))
  const send = screen.getByRole('button', { name: /Enviar 1 comentário/ })
  fireEvent.click(send)
  fireEvent.click(send)
  expect(thread.placeDiff).toHaveBeenCalledTimes(2)
  view.unmount()
  await act(async () => finish())
  expect(onSend).not.toHaveBeenCalled()
  expect(useDiffCommentsStore.getState().comments[0].sentAt).toBeUndefined()
})

test('legacy notes without a worktree remain available even when the diff becomes empty', async () => {
  await changeLanguage('en')
  const bridge = mockPlacesBridge(INITIAL_LINES)
  const diff = makeDiff([])
  diff.groups.task.files = []
  bridge.thread.placeDiff.mockResolvedValue(diff)
  useDiffCommentsStore.getState().add({
    workspaceId: threadCommentScope('thread-1', 'ws-1'), filePath: 'src/app.ts',
    side: 'new', lineNo: 1, lineContent: 'const nextVal = 1', body: 'legacy note'
  })
  render(<PlacesChanges threadId="thread-1" workspaceId="ws-1" onSend={vi.fn()} />)
  expect(await screen.findByTestId('places-stale-comment')).toHaveTextContent('legacy note')
  expect(screen.getByText('Select another line')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Send 1 comment/ })).toBeNull()
})

test('isolates branch switch notes from identical task lines', async () => {
  const { thread } = mockPlacesBridge(INITIAL_LINES)
  const diff = makeDiff(INITIAL_LINES)
  thread.placeDiff.mockResolvedValue({ ...diff, groups: { ...diff.groups, branchSwitch: diff.groups.task } } as typeof diff)
  render(<PlacesChanges threadId="thread-1" workspaceId="ws-1" onSend={vi.fn()} />)
  await waitFor(() => expect(screen.getAllByText('src/app.ts')).toHaveLength(2))
  await addLineComment(1, 'new', 'task only')
  expect(screen.getAllByText('task only')).toHaveLength(1)
  const note = useDiffCommentsStore.getState().comments[0]
  expect(note.review?.group).toBe('task')
  expect(JSON.stringify(note.review)).not.toContain('export const ready')
})

test('a relocated note is sent with its new line and original worktree', async () => {
  const bridge = mockPlacesBridge(INITIAL_LINES)
  const onSend = vi.fn(async (_text: string) => true)
  render(<PlacesChanges threadId="thread-1" workspaceId="ws-1" onSend={onSend} />)
  await screen.findByText('src/app.ts')
  await addLineComment(1, 'new', 'rename this variable')
  act(() => bridge.updateLines(INITIAL_LINES.slice(1).map(row => ({ ...row, newLineNo: row.newLineNo! + 4 }))))
  await waitFor(() => expect(screen.getAllByTestId('places-line-comment-btn')[0]).toHaveAttribute('data-line-no', '5'))
  fireEvent.click(screen.getByRole('button', { name: /Enviar 1 comentário/ }))
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
  expect(onSend.mock.calls[0][0]).toContain('Line: 5 (new side)')
  expect(onSend.mock.calls[0][0]).toContain(PLACE.path)
})

test('copying a batch into the composer is not an acknowledgement from the provider', async () => {
  mockPlacesBridge(INITIAL_LINES)
  const stage = vi.fn((_prompt: string) => undefined)
  render(<PlacesChanges threadId="thread-1" workspaceId="ws-1" onSend={stage} />)
  await screen.findByText('src/app.ts')
  await addLineComment(1, 'new', 'draft only')
  fireEvent.click(screen.getByRole('button', { name: /Enviar 1 comentário/ }))
  await waitFor(() => expect(stage).toHaveBeenCalledTimes(1))
  expect(useDiffCommentsStore.getState().comments[0].sentAt).toBeUndefined()
  expect(screen.queryByTestId('places-comment-sent')).toBeNull()
})

const recipient = { id: 'thread-1', workspaceId: 'ws-1', title: 'Checkout', provider: 'codex' } as import('../../../shared/types/thread').ConversationThread

test('a lost reply survives a remount and the same batch can only query its receipt', async () => {
  const bridge = mockPlacesBridge(INITIAL_LINES)
  const sendReview = vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce('acknowledged')
  Object.assign(bridge.thread, { sendReview })
  const panel = <PlacesChanges threadId="thread-1" workspaceId="ws-1" reviewThread={recipient} />
  const view = render(panel)
  await screen.findByText('src/app.ts')
  await addLineComment(1, 'new', 'check branch')
  fireEvent.click(screen.getByText(/Revisar lote.*Checkout/))
  expect(sendReview).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /Enviar 1 comentário/ }))
  await screen.findByText(/Entrega não confirmada/)
  expect(useDiffCommentsStore.getState().comments[0].sentAt).toBeUndefined()
  view.unmount()
  render(panel)
  fireEvent.click(await screen.findByText(/Revisar lote.*Checkout/))
  const check = await screen.findByRole('button', { name: 'Verificar entrega' })
  expect(sendReview).toHaveBeenCalledTimes(1)
  fireEvent.click(check)
  await waitFor(() => expect(useDiffCommentsStore.getState().comments[0].sentAt).toBeTruthy())
  const [id, text, options] = sendReview.mock.calls[0]
  expect(options.checkOnly).toBe(false)
  expect(sendReview.mock.calls[1]).toEqual([id, text, { ...options, checkOnly: true }])
  expect(sendReview).toHaveBeenCalledTimes(2)
})

test('a replacement note does not inherit a late receipt', async () => {
  const bridge = mockPlacesBridge(INITIAL_LINES)
  let finish!: (receipt: string) => void
  const sendReview = vi.fn(() => new Promise<string>(resolve => { finish = resolve }))
  Object.assign(bridge.thread, { sendReview })
  render(<PlacesChanges threadId="thread-1" workspaceId="ws-1" reviewThread={recipient} />)
  await screen.findByText('src/app.ts')
  await addLineComment(1, 'new', 'before')
  fireEvent.click(screen.getByText(/Revisar lote/))
  const send = screen.getByRole('button', { name: /Enviar 1 comentário/ })
  fireEvent.click(send)
  fireEvent.click(send)
  await waitFor(() => expect(sendReview).toHaveBeenCalledTimes(1))
  await act(async () => {
    const note = useDiffCommentsStore.getState().comments[0]
    useDiffCommentsStore.setState({ comments: [{ ...note, body: 'after', delivery: undefined }] })
    finish('acknowledged')
  })
  expect(useDiffCommentsStore.getState().comments[0].sentAt).toBeUndefined()
})
