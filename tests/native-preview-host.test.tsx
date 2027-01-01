import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useThreadStore } from '../src/store/thread.store'
import { useThreadWorkbenchStore } from '../src/store/thread-workbench.store'
import { NativePreviewHost } from '../src/components/WebPreview/NativePreviewHost'

/**
 * #243 (documentation-preview on CI): a dialog over the window marks the native preview covered. When it closes, the
 * preview must be reported visible again even when animation frames are paused (a window without the system's focus,
 * right after a native dialog); otherwise main keeps the preview covered and refuses the agent's next action.
 */
const bounds = vi.fn(async () => undefined)
beforeEach(() => {
  vi.useFakeTimers()
  // Frames never fire, as in a window that lost the system's focus.
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, width: 300, height: 200, top: 0, left: 0, right: 300, bottom: 200, toJSON: () => ({}) } as DOMRect)
  ;(HTMLElement.prototype as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
  bounds.mockClear()
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} })
  ;(window as unknown as { oxe: unknown }).oxe = { browserPreview: { mount: async () => ({ lease: 'l' }), bounds, setZoom: async () => undefined, close: async () => undefined } }
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const lastVisible = (): boolean | undefined => (bounds.mock.calls.at(-1) as unknown as [{ visible: boolean }] | undefined)?.[0].visible

describe('the native preview reports its visibility without animation frames', () => {
  it.each(['thread-host-hidden', 'workspace-host-hidden', 'dialog', 'alertdialog', 'panel'])(
    'hides immediately on %s without a frame or the fallback timer', async reason => {
      const view = (switched: boolean) => <>
        <div className={switched ? reason : ''} data-preview-background="" hidden={switched && reason === 'panel'}>
          <NativePreviewHost mount={{ ownerKey: 'ws', tabId: 'a', url: 'http://localhost:1/', workspaceId: 'ws', agentAccess: false, allowExternal: false }} active zoom={100} />
        </div>
        {switched && reason.endsWith('dialog') && <div role={reason} />}
      </>
      const ui = render(view(false))
      await act(async () => { await Promise.resolve() })
      await act(async () => { vi.advanceTimersByTime(150) })
      expect(lastVisible()).toBe(true)
      ui.rerender(view(true))
      await act(async () => { await Promise.resolve() })
      expect(lastVisible()).toBe(false)
      await act(async () => { vi.advanceTimersByTime(150) })
      expect(lastVisible()).toBe(false)
      ui.rerender(view(false))
      await act(async () => { await Promise.resolve() })
      await act(async () => { vi.advanceTimersByTime(150) })
      expect(lastVisible()).toBe(true)
    })

  it('covered while a dialog is up, and visible again once it closes', async () => {
    render(<NativePreviewHost mount={{ ownerKey: 'ws', tabId: 't1', url: 'http://localhost:1/', workspaceId: 'ws', allowExternal: false, agentAccess: true } as never} active zoom={1} />)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    await act(async () => { vi.advanceTimersByTime(150) })
    expect(lastVisible()).toBe(true)

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    await act(async () => { document.body.append(dialog); await Promise.resolve(); vi.advanceTimersByTime(150) })
    expect(lastVisible()).toBe(false)

    await act(async () => { dialog.remove(); await Promise.resolve(); vi.advanceTimersByTime(150) })
    expect(lastVisible()).toBe(true)
  })

  it('a report main refused is sent again, not deduplicated forever; the rect is clamped to the viewport', async () => {
    let refuse = true
    bounds.mockImplementation(async () => { if (refuse) throw new Error('Invalid browser bounds') })
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({ x: 10, y: 20, width: 5_000, height: 5_000, top: 20, left: 10, right: 5_010, bottom: 5_020, toJSON: () => ({}) } as DOMRect)
    render(<NativePreviewHost mount={{ ownerKey: 'ws', tabId: 't1', url: 'http://localhost:1/', workspaceId: 'ws', allowExternal: false, agentAccess: true } as never} active zoom={1} />)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    await act(async () => { vi.advanceTimersByTime(150); await Promise.resolve() })
    const first = bounds.mock.calls.length
    expect(first).toBeGreaterThan(0)
    const sent = (bounds.mock.calls.at(-1) as unknown as [{ x: number; y: number; width: number; height: number }])[0]
    expect(sent.x + sent.width).toBeLessThanOrEqual(window.innerWidth)
    expect(sent.y + sent.height).toBeLessThanOrEqual(window.innerHeight)
    // Refused: the same report goes again on the next measure.
    refuse = false
    await act(async () => { await Promise.resolve(); vi.advanceTimersByTime(150); await Promise.resolve() })
    expect(bounds.mock.calls.length).toBeGreaterThan(first)
    expect(lastVisible()).toBe(true)
  })
})


describe('thread preview when navigating away', () => {
  it.each(['off', 'no access', 'close', 'expire', 'return'] as const)('honors opt-in and lease lifetime (%s)', async reason => {
    const initial = useThreadStore.getState()
    const workbench = useThreadWorkbenchStore.getState()
    const close = vi.spyOn(window.oxe.browserPreview, 'close')
    const mount = { ownerKey: 'thread:a', threadId: 'a', workspaceId: 'ws', tabId: 'tab',
      agentAccess: reason !== 'no access', allowExternal: false, url: 'http://localhost:1/' }
    try {
      useThreadStore.setState({ selectedId: 'a', threads: [{ id: 'a' } as typeof initial.threads[number]] })
      useThreadWorkbenchStore.setState({ views: { a: { panel: 'preview' } } })
      const ui = render(<NativePreviewHost mount={mount} active zoom={100} observeBackground={reason !== 'off'} />)
      await act(async () => { await Promise.resolve() })
      await act(async () => { vi.advanceTimersByTime(150) })
      expect(lastVisible()).toBe(true)
      useThreadStore.setState({ selectedId: 'b' })
      ui.unmount()
      await Promise.resolve()
      if (reason !== 'off' && reason !== 'no access') {
        expect(close).not.toHaveBeenCalled()
        const reports = vi.mocked(window.oxe.browserPreview.bounds).mock.calls
        expect(reports.at(-1)?.[0]).toMatchObject({ ownerKey: 'thread:a', visible: false, backgroundActive: true })
        expect(reports.at(-1)?.[0].sequence).toBeGreaterThan(reports.at(-2)?.[0].sequence ?? 0)
        if (reason === 'expire') vi.advanceTimersByTime(600_000)
        if (reason === 'return') useThreadStore.setState({ selectedId: 'a' })
        if (reason === 'close') useThreadWorkbenchStore.setState({ views: {} })
        await Promise.resolve()
      }
      expect(close).toHaveBeenCalledTimes(1)
      expect(close).toHaveBeenCalledWith({ ownerKey: 'thread:a', tabId: 'tab', lease: 'l' })
    } finally {
      useThreadStore.setState(initial)
      useThreadWorkbenchStore.setState(workbench)
    }
  })
})
