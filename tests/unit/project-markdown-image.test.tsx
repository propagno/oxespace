import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import '../../src/i18n'
import { ProjectMarkdownImage } from '../../src/components/Threads/ProjectMarkdownImage'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('shares overlapping previews within one workspace and falls back once when the protocol is unavailable', async () => {
  const readBinary = vi.fn(async ({ chatImage }) => ({
    mimeType: 'image/png', size: 5, base64: chatImage === 'inline' ? 'abc' : '',
    previewUrl: chatImage === 'preview' ? 'oxe-media://local/?path=test.png' : undefined
  }))
  vi.stubGlobal('IntersectionObserver', undefined)
  vi.stubGlobal('oxe', { fs: { readBinary } })
  const props = { workspaceId: 'w', rootPath: '/work', file: 'test.png', alt: 'test' }
  const view = render(<><ProjectMarkdownImage {...props} /><ProjectMarkdownImage {...props} />
    <ProjectMarkdownImage {...props} workspaceId="other" /></>)
  const images = await view.findAllByRole('img')
  expect(images).toHaveLength(3)
  expect(readBinary).toHaveBeenCalledTimes(2)
  fireEvent.error(images[0])
  await waitFor(() => expect(view.container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,abc'))
  expect(readBinary).toHaveBeenCalledTimes(3)
})

it('defers reads until intersection and disconnects the shared observer after the last view', async () => {
  const readBinary = vi.fn(async () => ({ mimeType: 'image/png', size: 2, base64: 'abc' }))
  vi.stubGlobal('oxe', { fs: { readBinary } })
  let notify!: (entries: { target: Element; isIntersecting: boolean }[]) => void
  const disconnect = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof notify) { notify = callback }
    observe() {}
    unobserve() {}
    disconnect = disconnect
  })
  const props = { workspaceId: 'w', rootPath: '/work', file: 'test.png', alt: 'test' }
  const view = render(<><ProjectMarkdownImage {...props} /><ProjectMarkdownImage {...props} /></>)
  expect(readBinary).not.toHaveBeenCalled()
  const node = view.container.querySelector('span')!
  await act(async () => notify([{ target: node, isIntersecting: true }]))
  expect(readBinary).toHaveBeenCalledOnce()
  expect(disconnect).not.toHaveBeenCalled()
  view.unmount()
  expect(disconnect).toHaveBeenCalledOnce()
})
