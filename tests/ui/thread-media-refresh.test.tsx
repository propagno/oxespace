import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ThreadMediaGalleryProvider, useThreadMediaGallery } from '../../src/components/Media/ThreadMediaGalleryContext'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function Names() {
  const gallery = useThreadMediaGallery()
  return <output>{gallery?.items.map(item => item.name).join(',')}</output>
}

it('refreshes a same-length revision and clears the previous workspace before the next reply', async () => {
  vi.useFakeTimers()
  const threadGallery = vi.fn().mockResolvedValueOnce([{ name: 'a.png' }]).mockResolvedValueOnce([{ name: 'b.png' }]).mockResolvedValue([])
  vi.stubGlobal('oxe', { media: { threadGallery } })
  const view = (revision: number, workspaceId = 'ws') => (
    <ThreadMediaGalleryProvider threadId="chat" eventCount={1} sync={{ epoch: 'epoch', revision }} workspaceId={workspaceId}>
      <Names />
    </ThreadMediaGalleryProvider>
  )
  const { rerender } = render(view(1))
  await act(() => vi.advanceTimersByTimeAsync(120))
  expect(screen.getByText('a.png')).toBeTruthy()
  rerender(view(2))
  rerender(view(3))
  await act(() => vi.advanceTimersByTimeAsync(120))
  expect(threadGallery).toHaveBeenCalledTimes(2)
  expect(screen.getByText('b.png')).toBeTruthy()
  rerender(view(3, 'other'))
  expect(screen.queryByText('b.png')).toBeNull()
  await act(() => vi.advanceTimersByTimeAsync(120))
  expect(threadGallery).toHaveBeenCalledTimes(3)
})

it('serializes gallery reads across revisions and resumes with the latest after a hidden burst', async () => {
  vi.useFakeTimers()
  let done!: (items: unknown[]) => void
  let visible!: (value: boolean) => void
  const threadGallery = vi.fn().mockReturnValueOnce(new Promise(resolve => { done = resolve }))
    .mockResolvedValueOnce([{ name: 'after.png' }])
    .mockResolvedValueOnce([{ name: 'restored.png' }])
  vi.stubGlobal('oxe', {
    media: { threadGallery },
    diagnostics: { onWindowVisible(cb: typeof visible) { visible = cb } }
  })
  const view = (revision: number) => (
    <ThreadMediaGalleryProvider threadId="thread" eventCount={1} sync={{ epoch: 'e', revision }}>
      <Names />
    </ThreadMediaGalleryProvider>
  )
  const { rerender } = render(view(1))
  await act(() => vi.advanceTimersByTimeAsync(120))
  for (let rev = 2; rev <= 4; rev++) {
    rerender(view(rev))
    await act(() => vi.advanceTimersByTimeAsync(120))
  }
  expect(threadGallery).toHaveBeenCalledOnce()
  await act(async () => { done([]) })
  expect(threadGallery).toHaveBeenCalledTimes(2)
  expect(screen.getByText('after.png')).toBeTruthy()
  visible(false)
  rerender(view(5))
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(threadGallery).toHaveBeenCalledTimes(2)
  await act(async () => { visible(true) })
  expect(threadGallery).toHaveBeenCalledTimes(3)
  expect(screen.getByText('restored.png')).toBeTruthy()
})

it('bounds reads during sustained streaming and promptly checks the final revision', async () => {
  vi.useFakeTimers()
  const threadGallery = vi.fn().mockResolvedValue([])
  vi.stubGlobal('oxe', { media: { threadGallery } })
  const view = (revision: number, running = true) => (
    <ThreadMediaGalleryProvider threadId="chat" running={running} eventCount={1} sync={{ epoch: 'a', revision }}>
      <Names />
    </ThreadMediaGalleryProvider>
  )
  const { rerender } = render(view(1))
  await act(() => vi.advanceTimersByTimeAsync(120))
  for (let revision = 2; revision <= 11; revision++) {
    rerender(view(revision))
    await act(() => vi.advanceTimersByTimeAsync(100))
  }
  expect(threadGallery).toHaveBeenCalledTimes(2)
  rerender(view(12))
  rerender(view(13, false))
  await act(() => vi.advanceTimersByTimeAsync(120))
  expect(threadGallery).toHaveBeenCalledTimes(3)
})

it('ignores a late gallery from an old epoch even when the thread ID is reused', async () => {
  vi.useFakeTimers()
  let finish!: (rows: unknown[]) => void
  const previous = new Promise<unknown[]>(resolve => { finish = resolve })
  const threadGallery = vi.fn().mockReturnValueOnce(previous).mockResolvedValueOnce([]).mockResolvedValueOnce([{ name: 'new.png' }])
  vi.stubGlobal('oxe', { media: { threadGallery } })
  const view = (epoch: string) => (
    <ThreadMediaGalleryProvider threadId="thread" eventCount={1} sync={{ epoch, revision: 1 }}>
      <Names />
    </ThreadMediaGalleryProvider>
  )
  const { rerender } = render(view('one'))
  await act(() => vi.advanceTimersByTimeAsync(120))
  rerender(view('two'))
  expect(threadGallery).toHaveBeenNthCalledWith(2, 'thread', threadGallery.mock.calls[0][1], 'cancel')
  await act(() => vi.advanceTimersByTimeAsync(120))
  await act(async () => { finish([{ name: 'stale.png' }]) })
  expect(screen.queryByText('stale.png')).toBeNull()
  expect(screen.getByText('new.png')).toBeTruthy()
})

it('skips 100 text-only updates and still picks up an image on the same event ID', async () => {
  vi.useFakeTimers()
  const threadGallery = vi.fn().mockResolvedValue([])
  vi.stubGlobal('oxe', { media: { threadGallery } })
  const view = (text: string) => <ThreadMediaGalleryProvider running threadId="chat" eventCount={1}
    events={[{ type: 'message', role: 'assistant', id: 'answer', text }]}><Names /></ThreadMediaGalleryProvider>
  const { rerender } = render(view('initial'))
  await act(() => vi.advanceTimersByTimeAsync(1500))
  for (let i = 0; i < 100; i++) {
    rerender(view(String(i)))
    await act(() => vi.advanceTimersByTimeAsync(1200))
  }
  expect(threadGallery).toHaveBeenCalledOnce()
  rerender(view('result.png'))
  await act(() => vi.advanceTimersByTimeAsync(1200))
  expect(threadGallery).toHaveBeenCalledTimes(2)
})
