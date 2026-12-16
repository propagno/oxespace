// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest'
import { PathScopeContext } from '../src/components/PathMenu/PathLink'
import { cleanup, render, waitFor } from '@testing-library/react'
import '../src/i18n'
import { ThreadMarkdown } from '../src/components/Threads/ThreadMarkdown'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='

describe('images in an answer', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  test.each(['C:/project/renders/final.mp4', 'renders/final.mp4', 'file:///C:/project/renders/final.mp4'])('shows an inline player for %s only after media authorization', async href => {
    const resolve = vi.fn().mockResolvedValue({ ok: true, mediaUrl: 'oxe-media://local/movie' })
    vi.stubGlobal('oxe', { media: { resolve } })
    const scope = { workspaceId: 'w', rootPath: 'C:/project', roots: ['C:/project'], openInOxespace: vi.fn() }
    const { container } = render(
      <PathScopeContext.Provider value={scope}>
        <ThreadMarkdown threadId="t" text={'[**Abrir vídeo**](' + href + ')'} />
      </PathScopeContext.Provider>
    )
    await waitFor(() => expect(container.querySelector('video')?.controls).toBe(true))
    expect(resolve).toHaveBeenCalledWith({ target: 'C:/project/renders/final.mp4', threadId: 't', workspaceId: 'w' })
    const video = container.querySelector('video')!
    expect(video.getAttribute('aria-label')).toBe('Abrir vídeo')
    expect(video.getAttribute('src')).toBe('oxe-media://local/movie')
    expect(video.autoplay).toBe(false)
    expect(video.closest('button')).toBeNull()
  })

  test('never embeds denied videos or remote trackers', async () => {
    const resolve = vi.fn().mockResolvedValue({ ok: false, outsideScope: true })
    vi.stubGlobal('oxe', { media: { resolve } })
    const { container } = render(<ThreadMarkdown threadId="t" text="[Outside](C:/private/clip.mp4) [Site](https://example.com/clip.mp4)" />)
    await waitFor(() => expect(resolve).toHaveBeenCalledTimes(1))
    expect(container.querySelector('video')).toBeNull()
  })

  test('previews a linked raster from the conversation worktree and retains its caption', async () => {
    const resolve = vi.fn().mockResolvedValue({ ok: true, mediaUrl: 'oxe-media://local/full', previewUrl: 'oxe-media://local/preview' })
    vi.stubGlobal('oxe', { media: { resolve } })
    const scope = { workspaceId: 'w', rootPath: 'C:/project', roots: ['C:/worktree', 'C:/project'], openInOxespace: vi.fn() }
    const { container } = render(
      <PathScopeContext.Provider value={scope}>
        <ThreadMarkdown threadId="t" text={'[View artwork](shots/new%20art.png)\n\n[Outside](../other.png)\n\n[Remote](https://example.org/p.png)'} />
      </PathScopeContext.Provider>
    )
    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe('oxe-media://local/preview'))
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledWith({ target: 'C:/worktree/shots/new art.png', threadId: 't', workspaceId: 'w' })
    expect(container.querySelector('[data-testid="media-card"]')?.textContent).toContain('View artwork')
  })

  test.each(['![Preview](C:/project/art%20board.png)', '[Open](C:\\project\\art%20board.png)'])('opens Windows images through the scoped media bridge: %s', async text => {
    const resolve = vi.fn().mockResolvedValue({ ok: true, mediaUrl: 'oxe-media://local/full', previewUrl: 'oxe-media://local/preview' })
    vi.stubGlobal('oxe', { media: { resolve } })
    const { container } = render(<ThreadMarkdown threadId="t" text={text} />)
    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe('oxe-media://local/preview'))
    expect(resolve).toHaveBeenCalledWith({ target: 'C:/project/art board.png', threadId: 't' })
  })

  test('an image the answer carries is drawn', () => {
    const { container } = render(<ThreadMarkdown text={`Here it is:\n\n![a pixel](${PNG})`} />)
    const image = container.querySelector('img.thread-markdown-image')
    expect(image?.getAttribute('src')).toBe(PNG)
    expect(image?.getAttribute('alt')).toBe('a pixel')
  })

  test('an image on the network is not requested: it stays a reference', () => {
    const { container } = render(<ThreadMarkdown text="![tracker](https://example.com/pixel.png?u=secret)" />)
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('[Image: tracker]')
  })

  test('a vector image and a script address are not drawn', () => {
    const { container } = render(<ThreadMarkdown text={'![v](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=) ![s](javascript:alert(1))'} />)
    expect(container.querySelector('img')).toBeNull()
  })
})
