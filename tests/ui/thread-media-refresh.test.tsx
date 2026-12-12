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
