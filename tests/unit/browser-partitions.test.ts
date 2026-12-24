import { describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { onPreviewPopup, previewSessionFor, securePreviewGuest } from '../../electron/main/services/browser-preview-security'

const fromPartition = vi.hoisted(() => vi.fn((partition: string) => ({
  partition,
  setPermissionRequestHandler: vi.fn(),
  setPermissionCheckHandler: vi.fn(),
  on: vi.fn(),
  webRequest: { onBeforeSendHeaders: vi.fn() }
})))
vi.mock('electron', () => ({ app: {}, session: { fromPartition } }))

describe('Browser profile boundaries', () => {
  it('keeps sessions temporary unless the owner explicitly selects a saved workspace', () => {
    const partition = (owner: string, project?: string) => {
      previewSessionFor(owner, project)
      const [name] = fromPartition.mock.calls.at(-1)!
      const profile = fromPartition.mock.results.at(-1)!.value
      expect(profile.setPermissionCheckHandler.mock.calls[0][0]()).toBe(false)
      expect(profile.setPermissionRequestHandler).toHaveBeenCalledOnce()
      expect(profile.webRequest.onBeforeSendHeaders).toHaveBeenCalledOnce()
      return name
    }
    expect(partition('thread:a')).toBe('oxe-webpreview-thread:a')
    expect(partition('qa:demo')).toBe('oxe-webpreview-qa:demo')
    const first = partition('thread:a', 'workspace')
    expect(first).toMatch(/^persist:oxe-browser-v1-[a-f0-9]{64}$/)
    expect(partition('thread:a', 'workspace')).toBe(first)
    expect(partition('thread:b', 'workspace')).not.toBe(first)
    expect(partition('thread:a', 'different')).not.toBe(first)
    expect(() => partition('../other', 'workspace')).toThrow()
  })

  it('always denies native popups and offers only a same-origin GET without credentials or query', () => {
    const handler = vi.fn()
    const guest = { getURL: () => 'https://demo.test/app', setWindowOpenHandler: handler } as unknown as WebContents
    const offer = vi.fn()
    securePreviewGuest(guest)
    onPreviewPopup(guest, offer)
    const open = handler.mock.calls[0][0]
    for (const url of ['https://other.test/', 'https://demo.test:8443/', 'https://demo.test/?token=value',
      'https://demo.test/#session', 'https://name@demo.test/', 'file:///page', 'about:blank']) {
      expect(open({ url })).toEqual({ action: 'deny' })
    }
    expect(open({ url: 'https://demo.test/submit', postBody: {} })).toEqual({ action: 'deny' })
    expect(offer).not.toHaveBeenCalled()
    expect(open({ url: 'https://demo.test/next' })).toEqual({ action: 'deny' })
    expect(offer).toHaveBeenCalledExactlyOnceWith('https://demo.test/next')
  })
})
