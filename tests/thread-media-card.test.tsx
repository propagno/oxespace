// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MediaCard } from '../src/components/Media/MediaCard'
import { ThreadMediaGalleryProvider } from '../src/components/Media/ThreadMediaGalleryContext'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('requests a temporary copy only on activation, supports cancellation, and displays the saved preview', async () => {
  const user = userEvent.setup()
  const resolve = vi.fn().mockResolvedValue({ ok: false, outsideScope: true, canImport: true })
  const importTemporaryImage = vi.fn().mockResolvedValueOnce(null)
    .mockRejectedValueOnce(Error('Wrong selection'))
    .mockResolvedValueOnce({ ok: true, mediaUrl: 'oxe-media://local/saved' })
  vi.stubGlobal('oxe', { media: { resolve, importTemporaryImage } })
  render(<MediaCard kind="image" showPreview filePath="C:/Temp/art.png" threadId="t" />)
  const button = screen.getByTestId('media-card')
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false))
  expect(importTemporaryImage).not.toHaveBeenCalled()
  await user.click(button)
  expect(button.querySelector('img')).toBeNull()
  await user.click(button)
  expect(button.querySelector('img')).toBeNull()
  await user.click(button)
  expect(importTemporaryImage).toHaveBeenCalledWith({ target: 'C:/Temp/art.png', threadId: 't' })
  await waitFor(() => expect(button.querySelector('img')?.getAttribute('src')).toBe('oxe-media://local/saved'))
})

it('mounts only the thumbnail until a media reference is activated', async () => {
  const user = userEvent.setup()
  const resolve = vi.fn(async ({ target }: { target: string }) => ({
    ok: true, mediaUrl: 'oxe-media://local/' + target, thumbUrl: 'oxe-media://thumb/' + target
  }))
  vi.stubGlobal('oxe', { media: { resolve } })
  render(
    <ThreadMediaGalleryProvider threadId="t" eventCount={1}>
      <MediaCard kind="video" filePath="clip.mp4" threadId="t" />
      <MediaCard kind="audio" filePath="song.mp3" threadId="t" />
      <MediaCard kind="image" filePath="cover.png" threadId="t" />
    </ThreadMediaGalleryProvider>
  )
  await waitFor(() => expect(document.querySelector('img')?.getAttribute('src')).toBe('oxe-media://thumb/cover.png'))
  expect(document.querySelector('video,audio')).toBeNull()
  expect(resolve).toHaveBeenCalledWith({ target: 'clip.mp4', threadId: 't' })
  await user.tab()
  await user.keyboard('{Enter}')
  const dialog = await screen.findByRole('dialog')
  expect(dialog.querySelector('video')?.controls).toBe(true)
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  await user.click(screen.getByText('song.mp3'))
  expect((await screen.findByRole('dialog')).querySelector('audio')?.controls).toBe(true)
})

it('keeps a broken thumbnail actionable and drops old media on thread changes', async () => {
  const resolve = vi.fn().mockResolvedValueOnce({ ok: true, mediaUrl: 'oxe-media://local/old' })
    .mockResolvedValueOnce({ ok: true, outsideScope: true, mediaUrl: 'oxe-media://local/denied' })
  vi.stubGlobal('oxe', { media: { resolve } })
  const view = render(<MediaCard kind="image" filePath="a.png" threadId="one" />)
  await waitFor(() => expect(document.querySelector('img')).toBeTruthy())
  fireEvent.error(document.querySelector('img')!)
  expect(document.querySelector('img')).toBeNull()
  expect(screen.getByRole('button').hasAttribute('disabled')).toBe(false)
  view.rerender(<MediaCard kind="image" filePath="a.png" threadId="two" />)
  expect(screen.getByRole('button').hasAttribute('disabled')).toBe(true)
  await waitFor(() => expect(screen.getByRole('button').getAttribute('aria-busy')).toBe('false'))
  expect(screen.getByRole('button').hasAttribute('disabled')).toBe(true)
  expect(document.querySelector('img')).toBeNull()
})

it('keeps the filename and disables preview for missing files', async () => {
  vi.stubGlobal('oxe', { media: { resolve: vi.fn().mockResolvedValue({ ok: false, exists: false }) } })
  render(<MediaCard kind="video" filePath="lost.mp4" />)
  await waitFor(() => expect(screen.getByRole('button').getAttribute('aria-busy')).toBe('false'))
  expect(screen.getByRole('button').hasAttribute('disabled')).toBe(true)
  expect(screen.getByText('lost.mp4')).toBeTruthy()
})
