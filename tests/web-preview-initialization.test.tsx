// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WebPreviewPanel } from '../src/components/WebPreview/WebPreviewPanel'
import type { Workspace } from '../shared/types/workspace'
import type { BrowserPreviewSessionState } from '../shared/types/browser-preview'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
it('does not accept an address until the initial browser tab exists', async () => {
  let ready!: (session: BrowserPreviewSessionState) => void
  const initial = new Promise<BrowserPreviewSessionState>(resolve => { ready = resolve })
  const session = vi.fn(() => initial)
  const onClose = vi.fn()
  const previous = window.oxe
  Object.defineProperty(window, 'oxe', { configurable: true, value: { browserPreview: {
    session, onEvent: () => () => {}, designMode: vi.fn(), setAccess: vi.fn()
  } } })
  try {
    render(<WebPreviewPanel workspace={{ id: 'project', name: 'Project' } as Workspace} onRunCommand={() => {}} onClose={onClose} />)
    const address = screen.getByRole('textbox', { name: 'Preview address' }) as HTMLInputElement
    expect(address.disabled).toBe(true)
    fireEvent.keyDown(address, { key: 'Enter' })
    expect(session).toHaveBeenCalledTimes(1)
    await act(async () => ready({ ownerKey: 'project', activeTabId: 'tab-1', tabs: [{ id: 'tab-1', url: null, loading: false, error: null, canGoBack: false, canGoForward: false }] } as BrowserPreviewSessionState))
    await waitFor(() => expect(address.disabled).toBe(false))
    fireEvent.focus(address)
    const original = address.value
    fireEvent.change(address, { target: { value: 'http://localhost:9000/' } })
    fireEvent.keyDown(address, { key: 'Enter', isComposing: true })
    expect(session).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(address, { key: 'Escape', isComposing: true })
    expect(address.value).toBe('http://localhost:9000/')
    expect(onClose).not.toHaveBeenCalled()
    expect(fireEvent.keyDown(address, { key: 'Escape' })).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
    expect(address.value).toBe(original)
    fireEvent.keyDown(address, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.change(address, { target: { value: 'http://127.0.0.1:4321/' } })
    await act(async () => fireEvent.keyDown(address, { key: 'Enter' }))
    expect(session).toHaveBeenLastCalledWith({ ownerKey: 'project', action: 'navigate', tabId: 'tab-1', url: 'http://127.0.0.1:4321/', allowExternal: false })
  } finally { Object.defineProperty(window, 'oxe', { configurable: true, value: previous }) }
})

it('retries a failed local page in the same project and tab only on request', async () => {
  const url = 'http://127.0.0.1:4321/'
  const state = (error: string | null) => ({
    ownerKey: 'project', activeTabId: 'tab-1',
    tabs: [{ id: 'tab-1', url, loading: false, error, canGoBack: false, canGoForward: false }]
  })
  const session = vi.fn().mockResolvedValueOnce(state('renderer_gone')).mockResolvedValue(state(null))
  const mount = vi.fn(async () => ({ lease: 'fixture' }))
  const previous = window.oxe
  if (!window.ResizeObserver) vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Object.defineProperty(window, 'oxe', { configurable: true, value: { browserPreview: {
    session, mount, close: vi.fn(async () => undefined), bounds: vi.fn(async () => undefined),
    setZoom: vi.fn(async () => undefined), onEvent: () => () => {}, designMode: vi.fn(), setAccess: vi.fn()
  } } })
  try {
    render(<WebPreviewPanel workspace={{ id: 'project', name: 'Project' } as Workspace} onRunCommand={() => {}} onClose={() => {}} />)
    const retry = await screen.findByRole('button', { name: /^(retry|try again)$/i })
    expect(session).toHaveBeenCalledTimes(1)
    fireEvent.click(retry)
    await waitFor(() => expect(retry.isConnected).toBe(false))
    expect(session).toHaveBeenCalledTimes(2)
    expect(session).toHaveBeenLastCalledWith({ ownerKey: 'project', action: 'navigate', tabId: 'tab-1', url, allowExternal: false })
    const address = screen.getByRole('textbox', { name: 'Preview address' }) as HTMLInputElement
    expect(address.value).toBe(url)
    await waitFor(() => expect(mount).toHaveBeenCalledWith(expect.objectContaining({ ownerKey: 'project', tabId: 'tab-1', url, allowExternal: false })))
  } finally {
    await act(async () => cleanup())
    Object.defineProperty(window, 'oxe', { configurable: true, value: previous })
  }
})
