// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Listener = (...args: unknown[]) => void

interface FakeGuest {
  id: number
  listeners: Map<string, Listener[]>
  on: (event: string, listener: Listener) => void
  once: (event: string, listener: Listener) => void
  emit: (event: string, ...args: unknown[]) => void
  isDestroyed: () => boolean
  getURL: () => string
  getTitle: () => string
  isLoading: () => boolean
  canGoBack: ReturnType<typeof vi.fn>
  canGoForward: ReturnType<typeof vi.fn>
  goBack: ReturnType<typeof vi.fn>
  goForward: ReturnType<typeof vi.fn>
  navigationHistory?: {
    canGoBack: ReturnType<typeof vi.fn>
    canGoForward: ReturnType<typeof vi.fn>
    goBack: ReturnType<typeof vi.fn>
    goForward: ReturnType<typeof vi.fn>
  }
  loadURL: ReturnType<typeof vi.fn>
  close: () => void
  setZoomFactor: () => void
  getUserAgent: () => string
  enableDeviceEmulation: () => void
  disableDeviceEmulation: () => void
  setUserAgent: () => void
  isDevToolsOpened: () => boolean
  debugger?: {
    attach: ReturnType<typeof vi.fn>
    detach: ReturnType<typeof vi.fn>
    isAttached: ReturnType<typeof vi.fn>
    sendCommand: ReturnType<typeof vi.fn>
    on: ReturnType<typeof vi.fn>
    removeListener: ReturnType<typeof vi.fn>
  }
}

interface FakeView {
  webContents: FakeGuest
  setBackgroundColor: ReturnType<typeof vi.fn>
  setVisible: ReturnType<typeof vi.fn>
  setBounds: ReturnType<typeof vi.fn>
}

const createdViews: FakeView[] = []
const sentEvents: Array<[string, Record<string, unknown>]> = []
let nextGuestHasNavHistory = true
let nextGuestHasDebugger = false
let windowBounds = { x: 0, y: 0, width: 1000, height: 800 }
let windowZoom = 1

const fakeWindow = {
  id: 11,
  once: () => undefined,
  isDestroyed: () => false,
  getContentBounds: () => windowBounds,
  contentView: { addChildView: () => undefined, removeChildView: () => undefined },
  webContents: {
    getZoomFactor: () => windowZoom,
    send: (channel: string, payload: Record<string, unknown>) => {
      sentEvents.push([channel, payload])
    },
    executeJavaScript: async () => true
  }
}

vi.mock('electron', () => {
  class WebContentsView {
    webContents: FakeGuest
    setBackgroundColor = vi.fn()
    setVisible = vi.fn()
    setBounds = vi.fn()

    constructor() {
      const listeners = new Map<string, Listener[]>()
      let currentUrl = 'http://127.0.0.1:4329/'
      let attached = false
      const dbg = nextGuestHasDebugger
        ? {
            attach: vi.fn(() => { attached = true }),
            detach: vi.fn(() => { attached = false }),
            isAttached: vi.fn(() => attached),
            sendCommand: vi.fn(async () => ({})),
            on: vi.fn(),
            removeListener: vi.fn()
          }
        : undefined
      this.webContents = {
        id: Math.floor(Math.random() * 1e6),
        listeners,
        on: (event: string, listener: Listener) => {
          const list = listeners.get(event) ?? []
          list.push(listener)
          listeners.set(event, list)
        },
        once: (event: string, listener: Listener) => {
          const list = listeners.get(event) ?? []
          list.push(listener)
          listeners.set(event, list)
        },
        emit: (event: string, ...args: unknown[]) => {
          for (const listener of listeners.get(event) ?? []) listener(...args)
        },
        isDestroyed: () => false,
        getURL: () => currentUrl,
        getTitle: () => 'Local Preview',
        isLoading: () => false,
        canGoBack: vi.fn(() => true),
        canGoForward: vi.fn(() => false),
        goBack: vi.fn(),
        goForward: vi.fn(),
        ...(nextGuestHasNavHistory
          ? {
              navigationHistory: {
                canGoBack: vi.fn(() => true),
                canGoForward: vi.fn(() => true),
                goBack: vi.fn(),
                goForward: vi.fn()
              }
            }
          : {}),
        loadURL: vi.fn(async (nextUrl: string) => {
          currentUrl = nextUrl
        }),
        close: () => undefined,
        setZoomFactor: () => undefined,
        getUserAgent: () => 'Mozilla/5.0',
        enableDeviceEmulation: () => undefined,
        disableDeviceEmulation: () => undefined,
        setUserAgent: () => undefined,
        isDevToolsOpened: () => false,
        ...(dbg ? { debugger: dbg } : {})
      }
      createdViews.push(this as unknown as FakeView)
    }
  }
  return {
    app: { getAppPath: () => '/app', isPackaged: false, getPath: () => '/tmp' },
    BrowserWindow: { getAllWindows: () => [fakeWindow], fromWebContents: () => fakeWindow },
    WebContentsView,
    clipboard: {},
    ClipboardItem: class {}
  }
})

vi.mock('../../electron/main/services/browser-preview-security', () => ({
  guestProbeWebPreferences: () => ({}),
  previewSessionFor: () => ({}),
  securePreviewGuest: () => undefined
}))
vi.mock('../../electron/main/ipc/ipc-sender-guard', () => ({ trustPreviewGuest: () => undefined }))
vi.mock('../../electron/main/i18n', () => ({ tMain: (key: string) => key }))
vi.mock('../../electron/main/services/approvals', () => ({ approvalCenter: { ask: vi.fn() } }))

const { BrowserPreviewService, browserPreviewService } = await import('../../electron/main/services/browser-preview.service')
const { PreviewAutomation } = await import('../../electron/main/services/browser-preview/preview-automation')
const { brokerForGuest } = await import('../../electron/main/services/browser-preview/debugger-broker')
const { NativePreviewHost } = await import('../../src/components/WebPreview/NativePreviewHost')
const { useDevServers } = await import('../../src/components/WebPreview/DevServerMenu')

const win = fakeWindow as never

describe('Worker 2 · OxeCode WebPreview & DevServerMenu regressions (C3 + B2)', () => {
  beforeEach(() => {
    createdViews.length = 0
    sentEvents.length = 0
    nextGuestHasNavHistory = true
    nextGuestHasDebugger = false
    windowBounds = { x: 0, y: 0, width: 1000, height: 800 }
    windowZoom = 1
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  describe('C3a & C3b · BrowserPreviewService.bounds clamping, hiding & local preview visibility', () => {
    it('hides immediately when visible=false without throwing on out-of-range bounds', async () => {
      const service = new BrowserPreviewService()
      const session = service.session(win, { ownerKey: 'ws-c3', action: 'open' })
      await service.mount(win, {
        ownerKey: 'ws-c3',
        workspaceId: 'ws-c3',
        tabId: session.activeTabId,
        url: 'http://127.0.0.1:4329/',
        allowExternal: false,
        agentAccess: false
      })
      const view = createdViews.at(-1)!
      view.setVisible.mockClear()
      view.setBounds.mockClear()

      expect(() =>
        service.bounds(win, {
          ownerKey: 'ws-c3',
          tabId: session.activeTabId,
          x: 50_000,
          y: 50_000,
          width: 90_000,
          height: 90_000,
          visible: false
        })
      ).not.toThrow()
      expect(view.setVisible).toHaveBeenCalledWith(false)
      expect(view.setBounds).not.toHaveBeenCalled()
    })

    it('clamps transient resize/DPI/zoom overflow bounds into window content bounds and keeps view visible', async () => {
      windowBounds = { x: 0, y: 0, width: 1000, height: 800 }
      windowZoom = 1.25
      const service = new BrowserPreviewService()
      const session = service.session(win, { ownerKey: 'ws-clamp', action: 'open' })
      await service.mount(win, {
        ownerKey: 'ws-clamp',
        workspaceId: 'ws-clamp',
        tabId: session.activeTabId,
        url: 'http://127.0.0.1:4329/',
        allowExternal: false,
        agentAccess: false
      })
      const view = createdViews.at(-1)!
      view.setVisible.mockClear()
      view.setBounds.mockClear()

      // 600*1.25=750, 450*1.25=563 -> 750+563=1313 > 1000; 100*1.25=125, 700*1.25=875 -> 125+875=1000 > 800.
      service.bounds(win, {
        ownerKey: 'ws-clamp',
        tabId: session.activeTabId,
        x: 600,
        y: 100,
        width: 450,
        height: 700,
        visible: true
      })

      expect(view.setBounds).toHaveBeenCalledWith({ x: 750, y: 125, width: 250, height: 675 })
      expect(view.setVisible).toHaveBeenCalledWith(true)
    })

    it('still rejects genuinely malformed, negative, or huge coordinates when visible=true', async () => {
      const service = new BrowserPreviewService()
      const session = service.session(win, { ownerKey: 'ws-bad', action: 'open' })
      await service.mount(win, {
        ownerKey: 'ws-bad',
        workspaceId: 'ws-bad',
        tabId: session.activeTabId,
        url: 'http://127.0.0.1:4329/',
        allowExternal: false,
        agentAccess: false
      })

      const invalidPayloads = [
        { x: Number.NaN, y: 0, width: 300, height: 200 },
        { x: 0, y: Number.POSITIVE_INFINITY, width: 300, height: 200 },
        { x: -1, y: 0, width: 300, height: 200 },
        { x: 0, y: 0, width: -10, height: 200 },
        { x: 0, y: 0, width: 300, height: -5 },
        { x: 0, y: 0, width: 100_000, height: 200 }
      ]
      for (const rect of invalidPayloads) {
        expect(() =>
          service.bounds(win, { ownerKey: 'ws-bad', tabId: session.activeTabId, ...rect, visible: true })
        ).toThrow('Invalid browser bounds')
      }
    })
  })

  describe('C3a & C3b · NativePreviewHost hidden attribute observation & viewport clamping', () => {
    it('observes ancestor hidden attribute toggles and sends clean zero hidden bounds, then restores visibility', async () => {
      vi.useFakeTimers()
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
      vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
      const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 20, y: 40, width: 500, height: 400, top: 40, left: 20, right: 520, bottom: 440, toJSON: () => ({})
      } as DOMRect)
      ;(HTMLElement.prototype as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true
      vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} })
      const bounds = vi.fn(async () => undefined)
      const previousOxe = (window as unknown as { oxe?: unknown }).oxe
      ;(window as unknown as { oxe: unknown }).oxe = {
        browserPreview: {
          mount: async () => ({ lease: 'lease-1' }),
          bounds,
          setZoom: async () => undefined,
          close: async () => undefined
        }
      }

      try {
        const { container } = render(
          createElement(
            'div',
            { 'data-testid': 'stacked-panel' },
            createElement(NativePreviewHost, {
              mount: {
                ownerKey: 'ws-stack',
                tabId: 'tab-stack',
                url: 'http://127.0.0.1:4329/',
                workspaceId: 'ws-stack',
                allowExternal: false,
                agentAccess: false
              },
              active: true,
              zoom: 100
            })
          )
        )
        await act(async () => { await Promise.resolve(); await Promise.resolve() })
        await act(async () => { vi.advanceTimersByTime(150) })

        expect(bounds.mock.calls.at(-1)?.[0]).toMatchObject({ visible: true, x: 20, y: 40, width: 500, height: 400 })

        // Stacked dock hides the panel via the `hidden` attribute.
        const wrapper = container.firstElementChild as HTMLElement
        await act(async () => {
          wrapper.hidden = true
          await Promise.resolve()
          vi.advanceTimersByTime(150)
        })
        expect(bounds.mock.calls.at(-1)?.[0]).toEqual({
          sequence: expect.any(Number),
          ownerKey: 'ws-stack',
          tabId: 'tab-stack',
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          visible: false
        })

        // Returning to Navegador removes `hidden` -> MutationObserver triggers re-measure and restores visibility.
        await act(async () => {
          wrapper.hidden = false
          await Promise.resolve()
          vi.advanceTimersByTime(150)
        })
        expect(bounds.mock.calls.at(-1)?.[0]).toMatchObject({ visible: true, x: 20, y: 40, width: 500, height: 400 })

        // Zero rect sends clean hidden zero bounds instead of overflowing coordinates.
        rectSpy.mockReturnValue({
          x: 2000, y: 1500, width: 0, height: 0, top: 1500, left: 2000, right: 2000, bottom: 1500, toJSON: () => ({})
        } as DOMRect)
        await act(async () => {
          window.dispatchEvent(new Event('resize'))
          vi.advanceTimersByTime(150)
        })
        expect(bounds.mock.calls.at(-1)?.[0]).toEqual({
          sequence: expect.any(Number),
          ownerKey: 'ws-stack',
          tabId: 'tab-stack',
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          visible: false
        })
      } finally {
        ;(window as unknown as { oxe?: unknown }).oxe = previousOxe
      }
    })
  })

  describe('C3c · console.log / console.warn / console.error capture without CDP duplicates', () => {
    it('emits console events for verbose/info/warning/error and page-error for errors when CDP observe is not attached', async () => {
      const service = new BrowserPreviewService()
      const session = service.session(win, { ownerKey: 'ws-console', action: 'open' })
      await service.mount(win, {
        ownerKey: 'ws-console',
        workspaceId: 'ws-console',
        tabId: session.activeTabId,
        url: 'http://127.0.0.1:4329/',
        allowExternal: false,
        agentAccess: false
      })
      const guest = createdViews.at(-1)!.webContents
      sentEvents.length = 0

      guest.emit('console-message', { level: 'debug', message: 'debug trace', lineNumber: 4, sourceId: 'http://127.0.0.1:4329/app.js' })
      guest.emit('console-message', { level: 'info', message: 'hello log', lineNumber: 10, sourceId: 'http://127.0.0.1:4329/app.js' })
      guest.emit('console-message', { level: 'warning', message: 'careful warn', lineNumber: 15, sourceId: 'http://127.0.0.1:4329/app.js' })
      guest.emit('console-message', { level: 'error', message: 'boom error', lineNumber: 20, sourceId: 'http://127.0.0.1:4329/app.js' })

      const consoleEvents = sentEvents.map(([, payload]) => payload).filter(e => e.type === 'console')
      const pageErrorEvents = sentEvents.map(([, payload]) => payload).filter(e => e.type === 'page-error')

      expect(consoleEvents).toHaveLength(4)
      expect(consoleEvents.map(e => e.row)).toEqual([
        { level: 'info', message: 'debug trace', source: 'http://127.0.0.1:4329/app.js', line: 4 },
        { level: 'info', message: 'hello log', source: 'http://127.0.0.1:4329/app.js', line: 10 },
        { level: 'warning', message: 'careful warn', source: 'http://127.0.0.1:4329/app.js', line: 15 },
        { level: 'error', message: 'boom error', source: 'http://127.0.0.1:4329/app.js', line: 20 }
      ])
      expect(pageErrorEvents).toHaveLength(1)
      expect(pageErrorEvents[0].row).toEqual({
        level: 'error',
        message: 'boom error',
        source: 'http://127.0.0.1:4329/app.js',
        line: 20
      })
    })

    it('suppresses duplicate console events while CDP observe lease is active, while keeping page-error', async () => {
      nextGuestHasDebugger = true
      const service = new BrowserPreviewService()
      const session = service.session(win, { ownerKey: 'ws-cdp', action: 'open' })
      await service.mount(win, {
        ownerKey: 'ws-cdp',
        workspaceId: 'ws-cdp',
        tabId: session.activeTabId,
        url: 'http://127.0.0.1:4329/',
        allowExternal: false,
        agentAccess: false
      })
      const guest = createdViews.at(-1)!.webContents
      const broker = brokerForGuest(guest as never)
      const observeLease = broker.acquire('observe')
      sentEvents.length = 0

      guest.emit('console-message', { level: 'info', message: 'via cdp only', lineNumber: 1, sourceId: 'http://127.0.0.1:4329/app.js' })
      guest.emit('console-message', { level: 'error', message: 'err under cdp', lineNumber: 2, sourceId: 'http://127.0.0.1:4329/app.js' })

      expect(sentEvents.filter(([, e]) => e.type === 'console')).toHaveLength(0)
      expect(sentEvents.filter(([, e]) => e.type === 'page-error')).toHaveLength(1)

      // Once CDP observe releases, console-message resumes emitting console rows.
      observeLease.release()
      sentEvents.length = 0
      guest.emit('console-message', { level: 'info', message: 'after detach', lineNumber: 3, sourceId: 'http://127.0.0.1:4329/app.js' })
      expect(sentEvents.filter(([, e]) => e.type === 'console')).toHaveLength(1)
    })
  })

  describe('B2a · DevServerMenu probes optional files via probePaths before readFile', () => {
    it('only reads files reported as "file" by probePaths and skips missing .claude/launch.json', async () => {
      const probePaths = vi.fn(async () => ['missing', 'file'] as Array<'file' | 'directory' | 'missing'>)
      const readFile = vi.fn(async ({ relativePath }: { relativePath: string }) => {
        if (relativePath === 'package.json') {
          return { content: JSON.stringify({ scripts: { dev: 'vite --port 4329' } }) }
        }
        throw new Error(`Unexpected readFile(${relativePath})`)
      })
      const listTree = vi.fn(async () => [{ name: 'package.json', type: 'file' }])
      const previousOxe = (window as unknown as { oxe?: unknown }).oxe
      ;(window as unknown as { oxe: unknown }).oxe = {
        fs: { probePaths, readFile, listTree },
        terminal: { onData: vi.fn(() => () => undefined), onExit: vi.fn(() => () => undefined) }
      }

      let observedNames: string[] = []
      function ProbeHarness() {
        const dev = useDevServers({ id: 'ws-dev', rootPath: 'C:/repo' }, 'thread-dev')
        observedNames = dev.servers.map(s => s.name)
        return createElement('div', null, observedNames.join(','))
      }

      try {
        render(createElement(ProbeHarness))
        await waitFor(() => expect(observedNames.length).toBeGreaterThan(0))
        expect(probePaths).toHaveBeenCalledWith({
          workspaceId: 'ws-dev',
          rootPath: 'C:/repo',
          relativePaths: ['.claude/launch.json', 'package.json']
        })
        expect(readFile).toHaveBeenCalledTimes(1)
        expect(readFile).toHaveBeenCalledWith({ workspaceId: 'ws-dev', rootPath: 'C:/repo', relativePath: 'package.json' })
      } finally {
        cleanup()
        ;(window as unknown as { oxe?: unknown }).oxe = previousOxe
      }
    })

    it('falls back gracefully to readFile when probePaths is absent in test mocks', async () => {
      const readFile = vi.fn(async ({ relativePath }: { relativePath: string }) => {
        if (relativePath === 'package.json') {
          return { content: JSON.stringify({ scripts: { dev: 'vite' } }) }
        }
        throw new Error('ENOENT')
      })
      const listTree = vi.fn(async () => [])
      const previousOxe = (window as unknown as { oxe?: unknown }).oxe
      ;(window as unknown as { oxe: unknown }).oxe = {
        fs: { readFile, listTree },
        terminal: { onData: vi.fn(() => () => undefined), onExit: vi.fn(() => () => undefined) }
      }

      let observedCount = 0
      function FallbackHarness() {
        const dev = useDevServers({ id: 'ws-fallback', rootPath: 'C:/repo' }, 'thread-fb')
        observedCount = dev.servers.length
        return createElement('div', null, String(observedCount))
      }

      try {
        render(createElement(FallbackHarness))
        await waitFor(() => expect(observedCount).toBeGreaterThan(0))
        expect(readFile).toHaveBeenCalledWith({ workspaceId: 'ws-fallback', rootPath: 'C:/repo', relativePath: '.claude/launch.json' })
        expect(readFile).toHaveBeenCalledWith({ workspaceId: 'ws-fallback', rootPath: 'C:/repo', relativePath: 'package.json' })
      } finally {
        ;(window as unknown as { oxe?: unknown }).oxe = previousOxe
      }
    })
  })

  describe('B2b · navigationHistory preferred over deprecated WebContents navigation methods', () => {
    it('uses guest.navigationHistory in BrowserPreviewService and PreviewAutomation without calling legacy methods', async () => {
      nextGuestHasNavHistory = true
      const owner = 'ws-nav-modern'
      const session = browserPreviewService.session(win, { ownerKey: owner, action: 'open' })
      await browserPreviewService.mount(win, {
        ownerKey: owner,
        workspaceId: owner,
        tabId: session.activeTabId,
        url: 'http://127.0.0.1:4329/',
        allowExternal: false,
        agentAccess: false
      })
      browserPreviewService.bounds(win, {
        ownerKey: owner,
        tabId: session.activeTabId,
        x: 0,
        y: 0,
        width: 500,
        height: 400,
        visible: true
      })
      browserPreviewService.setAccess(win, {
        ownerKey: owner,
        tabId: session.activeTabId,
        agentAccess: true,
        allowExternal: false,
        grant: true
      })
      const guest = createdViews.at(-1)!.webContents

      // snapshot + did-navigate + back + forward
      const snap = browserPreviewService.session(win, { ownerKey: owner, action: 'open' })
      expect(snap.tabs[0]).toMatchObject({ canGoBack: true, canGoForward: true })
      guest.emit('did-navigate', {}, 'http://127.0.0.1:4329/next')
      browserPreviewService.back(win, { ownerKey: owner, tabId: session.activeTabId })
      browserPreviewService.forward(win, { ownerKey: owner, tabId: session.activeTabId })

      const automation = new PreviewAutomation()
      const status = await automation.run(owner, { action: 'status' }, () => undefined)
      expect(status).toMatchObject({ canGoBack: true, canGoForward: true })

      expect(guest.navigationHistory!.canGoBack).toHaveBeenCalled()
      expect(guest.navigationHistory!.canGoForward).toHaveBeenCalled()
      expect(guest.navigationHistory!.goBack).toHaveBeenCalledTimes(1)
      expect(guest.navigationHistory!.goForward).toHaveBeenCalledTimes(1)
      expect(guest.canGoBack).not.toHaveBeenCalled()
      expect(guest.canGoForward).not.toHaveBeenCalled()
      expect(guest.goBack).not.toHaveBeenCalled()
      expect(guest.goForward).not.toHaveBeenCalled()

      browserPreviewService.close(win, { ownerKey: owner, tabId: session.activeTabId })
    })

    it('falls back safely to legacy guest.canGoBack/goBack when navigationHistory is absent', async () => {
      nextGuestHasNavHistory = false
      const service = new BrowserPreviewService()
      const session = service.session(win, { ownerKey: 'ws-nav-legacy', action: 'open' })
      await service.mount(win, {
        ownerKey: 'ws-nav-legacy',
        workspaceId: 'ws-nav-legacy',
        tabId: session.activeTabId,
        url: 'http://127.0.0.1:4329/',
        allowExternal: false,
        agentAccess: false
      })
      const guest = createdViews.at(-1)!.webContents

      service.back(win, { ownerKey: 'ws-nav-legacy', tabId: session.activeTabId })
      expect(guest.canGoBack).toHaveBeenCalled()
      expect(guest.goBack).toHaveBeenCalledTimes(1)
    })
  })
})
