import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { BrowserPreviewBounds, BrowserPreviewMount } from '../../shared/types/browser-preview'
import type { ThreadSnapshot } from '../../shared/types/thread'
import type { Workspace } from '../../shared/types/workspace'
import { NativePreviewHost } from '../../src/components/WebPreview/NativePreviewHost'
import { WorkspacePreviewLifetime } from '../../src/components/Workspace/WorkspacePreviewLifetime'
import { ThreadChangesPanel } from '../../src/components/Threads/ThreadChangesPanel'

const workspace = { id: 'ws', rootPath: '/repo' } as Workspace
const tab: BrowserPreviewMount = {
  workspaceId: 'ws', ownerKey: 'ws', tabId: 'a', url: 'http://localhost:5173/', agentAccess: true, allowExternal: false
}
const mount = vi.fn(async (input: BrowserPreviewMount) => ({ lease: input.ownerKey + '-' + input.tabId }))
const bounds = vi.fn(async (_input: BrowserPreviewBounds) => undefined)
const close = vi.fn(async () => undefined)
const hidden = { sequence: expect.any(Number), x: 0, y: 0, width: 0, height: 0, visible: false }
const background = { ...hidden, backgroundActive: true }
const last = () => bounds.mock.calls.at(-1)?.[0]

// Exercise the real host and its parents without navigation or provider IPC.
vi.mock('../../src/components/WebPreview/WebPreviewPanel', () => ({
  WebPreviewPanel: ({ workspace, threadId }: { workspace: Workspace; threadId?: string }) =>
    <NativePreviewHost active zoom={100} mount={{ ...tab, workspaceId: workspace.id,
      ownerKey: threadId ? 'thread:' + threadId : workspace.id, threadId }} />
}))

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('oxe', { ...window.oxe, browserPreview: { mount, bounds, close, setZoom: vi.fn(async () => undefined) } })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  // Chromium can keep nonzero geometry for a host under content-visibility:hidden.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(10, 20, 300, 200))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function measure() {
  await act(async () => {
    window.dispatchEvent(new Event('resize'))
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  })
}

test('multiple parked conversations share overlay observation and release it after unmount', async () => {
  const observe = vi.spyOn(MutationObserver.prototype, 'observe')
  const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
  const ui = render(<>{Array.from({ length: 8 }, (_, i) =>
    <div key={i} className={i ? 'thread-host-hidden' : ''}>
      <NativePreviewHost active mount={{ ...tab, ownerKey: 'thread:' + i }} zoom={100} />
    </div>)}</>)
  await act(async () => { await Promise.resolve() })
  const observers = observe.mock.calls.filter(([node]) => node === document.body).length
  const scans = vi.spyOn(document, 'querySelectorAll')
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  document.body.append(dialog)
  await Promise.resolve()
  const count = scans.mock.calls.filter(([selector]) => selector.includes('alertdialog')).length
  dialog.remove()
  ui.unmount()
  expect(observers).toBe(1)
  expect(count).toBe(1)
  expect(disconnect).toHaveBeenCalledTimes(1)
  expect(bounds.mock.calls.filter(([payload]) => !payload.visible && !payload.backgroundActive)).toHaveLength(8)
})

test.each(['workspace-host-hidden', 'thread-host-hidden'])('%s hides the native view without closing or bypassing overlays', async className => {
  const view = (switched: boolean, overlay?: string) => <>
    <div className={switched ? className : ''}><NativePreviewHost mount={tab} active zoom={100} /></div>
    {overlay && <div role={overlay} />}
  </>
  const ui = render(view(false))
  await act(async () => { await Promise.resolve() })
  await measure()
  expect(last()).toMatchObject({ visible: true, x: 10, y: 20 })
  const shownSequence = last()!.sequence!
  ui.rerender(view(true))
  await measure()
  expect(last()).toEqual({ ...background, ownerKey: 'ws', tabId: 'a' })
  expect(last()!.sequence).toBeGreaterThan(shownSequence)
  for (const role of ['dialog', 'alertdialog']) {
    ui.rerender(view(true, role))
    await measure()
    expect(last()).toEqual({ ...hidden, ownerKey: 'ws', tabId: 'a' })
    ui.rerender(view(true))
    await measure()
    expect(last()).toMatchObject(background)
  }
  // Returning to Code/Chat must not wait for a frame that may be suspended.
  ui.rerender(view(false))
  await Promise.resolve()
  expect(last()).toMatchObject({ visible: true, width: 300 })
  ui.rerender(view(true))
  await Promise.resolve()
  expect(last()).toMatchObject(background)
  ui.rerender(view(false, 'dialog'))
  await Promise.resolve()
  expect(last()).toEqual({ ...hidden, ownerKey: 'ws', tabId: 'a' })
  ui.rerender(view(false))
  await measure()
  expect(last()).toMatchObject({ visible: true, width: 300 })
  expect(mount).toHaveBeenCalledTimes(1)
  expect(close).not.toHaveBeenCalled()
})

test('only the active browser tab in a switched panel can remain active', async () => {
  const view = (active: boolean, blocked: boolean) => <div hidden={blocked}>
    <div hidden data-preview-background=""><NativePreviewHost active={active} mount={tab} zoom={100} /></div>
  </div>
  const ui = render(view(true, false))
  await act(async () => { await Promise.resolve() })
  await measure()
  expect(last()).toMatchObject(background)
  ui.rerender(view(true, true))
  await measure()
  expect(last()).toEqual({ ...hidden, ownerKey: 'ws', tabId: 'a' })
  ui.rerender(view(false, false))
  await measure()
  expect(last()).toEqual({ ...hidden, ownerKey: 'ws', tabId: 'a' })
  expect(close).not.toHaveBeenCalled()
})

test('workspace eviction removes the grid only, and explicit close releases the parked lease', async () => {
  const view = (parked: boolean, open = true) => <WorkspacePreviewLifetime workspace={workspace} previewOnly={parked}
    webPreviewVisible={open} maximizedPaneId={null} onCloseWebPreview={vi.fn()} onRunCommand={vi.fn()}>
    {slot => <div data-testid="grid">{slot}</div>}
  </WorkspacePreviewLifetime>
  const ui = render(view(false))
  const host = await screen.findByTestId('browser-preview-native', {}, { timeout: 10000 })
  ui.rerender(view(true))
  await measure()
  expect(screen.queryByTestId('grid')).toBeNull()
  expect(last()).toEqual({ ...background, ownerKey: 'ws', tabId: 'a' })
  ui.rerender(view(false))
  await measure()
  expect(screen.getByTestId('grid')).toContainElement(host)
  expect(last()).toMatchObject({ visible: true })
  expect(mount).toHaveBeenCalledTimes(1)
  expect(close).not.toHaveBeenCalled()
  ui.rerender(view(true))
  await measure()
  ui.rerender(view(true, false))
  await act(async () => { await Promise.resolve() })
  expect(last()).toEqual({ ...hidden, ownerKey: 'ws', tabId: 'a' })
  expect(close).toHaveBeenCalledExactlyOnceWith({ ownerKey: 'ws', tabId: 'a', lease: 'ws-a' })
})

test('Chat keeps the preview only for the conversation that opened it', async () => {
  const view = (id: string, panel: 'preview' | 'plan') => {
    const snapshot = { thread: { id, workspaceId: 'ws', rootPath: '/repo' }, events: [], pendingRequests: [] } as unknown as ThreadSnapshot
    return <ThreadChangesPanel snapshot={snapshot} workspace={workspace} panel={panel} onClose={vi.fn()} />
  }
  const ui = render(view('one', 'plan'))
  expect(mount).not.toHaveBeenCalled()
  ui.rerender(view('one', 'preview'))
  const host = await screen.findByTestId('browser-preview-native', {}, { timeout: 10000 })
  ui.rerender(view('one', 'plan'))
  await measure()
  expect(last()).toEqual({ ...background, ownerKey: 'thread:one', tabId: 'a' })
  ui.rerender(view('one', 'preview'))
  await measure()
  expect(screen.getByTestId('browser-preview-native')).toBe(host)
  expect(close).not.toHaveBeenCalled()
  ui.rerender(view('two', 'plan'))
  await act(async () => { await Promise.resolve() })
  expect(screen.queryByTestId('browser-preview-native')).toBeNull()
  expect(mount).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledExactlyOnceWith({ ownerKey: 'thread:one', tabId: 'a', lease: 'thread:one-a' })
})
