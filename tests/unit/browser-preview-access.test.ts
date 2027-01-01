import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebContentsView } from 'electron'

// T43: main is the authority for agent access to the preview. The window re-sends its state on every tab change, and
// that must never give back what main took away.

const handlers = new Map<string, (event: unknown, value: unknown) => Promise<unknown>>()
const sent: Array<[string, unknown]> = []
let rendererSaysOn = true
const win = {
  id: 1,
  once: () => undefined,
  isDestroyed: () => false,
  getContentBounds: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
  contentView: { addChildView: () => undefined, removeChildView: () => undefined },
  // The window's own flag (data-agent-automation) still says on: the stale renderer state this item is about.
  webContents: { send: (channel: string, event: unknown) => { sent.push([channel, event]) }, executeJavaScript: async () => rendererSaysOn }
}

vi.mock('electron', () => {
  class WebContentsView {
    webContents = {
      on: () => undefined, once: () => undefined, isDestroyed: () => false, getURL: () => 'http://localhost:5173/', getTitle: () => 'App',
      isLoading: () => false, canGoBack: () => false, canGoForward: () => false, loadURL: async () => undefined, close: () => undefined,
      setZoomFactor: () => undefined, getUserAgent: () => 'Mozilla/5.0', enableDeviceEmulation: () => undefined, disableDeviceEmulation: () => undefined, setUserAgent: () => undefined,
      id: Math.floor(Math.random() * 1e6)
    }
    setBackgroundColor(): void {}
    setVisible(): void {}
    setBounds(): void {}
  }
  return { ipcMain: { handle: handlers.set.bind(handlers), on: vi.fn() }, app: { getPath: () => '/app', getAppPath: () => '/app', isPackaged: false }, BrowserWindow: { getAllWindows: () => [win], fromWebContents: () => win }, WebContentsView, clipboard: {}, ClipboardItem: class {} }
})
vi.mock('../../electron/main/services/browser-preview-security', () => ({ guestProbeWebPreferences: () => ({}), previewSessionFor: () => ({}), securePreviewGuest: () => undefined }))
vi.mock('../../electron/main/ipc/ipc-sender-guard', () => ({ trustPreviewGuest: () => undefined }))
vi.mock('../../electron/main/i18n', () => ({ tMain: (key: string) => key }))
vi.mock('../../electron/main/services/approvals', () => ({ approvalCenter: { ask: vi.fn() } }))

const { BrowserPreviewService, browserPreviewService } = await import('../../electron/main/services/browser-preview.service')
const { PreviewAutomation } = await import('../../electron/main/services/browser-preview/preview-automation')
const { previewOperations } = await import('../../electron/main/services/browser-preview/preview-operations')

const window = win as never
const OWNER = 'w1'
const URL = 'http://localhost:5173/'

async function openTab(service: InstanceType<typeof BrowserPreviewService>, action: 'open' | 'new', agentAccess: boolean): Promise<string> {
  const state = service.session(window, { ownerKey: OWNER, action })
  await service.mount(window, { ownerKey: OWNER, workspaceId: OWNER, tabId: state.activeTabId, url: URL, allowExternal: false, agentAccess })
  service.bounds(window, { ownerKey: OWNER, tabId: state.activeTabId, x: 0, y: 0, width: 400, height: 300, visible: true })
  return state.activeTabId
}

/** What the window's effect does after any tab change: re-send its state for every tab, with no grant. */
function rendererResync(service: InstanceType<typeof BrowserPreviewService>, agentAccess: boolean): void {
  for (const tab of service.tabsFor(window, OWNER)) if (tab.url) service.setAccess(window, { ownerKey: OWNER, tabId: tab.id, agentAccess, allowExternal: false })
}

describe('T43 · agent access to the preview: main decides, the window asks or reflects', () => {
  beforeEach(() => { sent.length = 0; rendererSaysOn = true })

  it('reports loading until the first URL commits without granting access or exposing the requested URL', async () => {
    const service = browserPreviewService
    const owner = { kind: 'thread' as const, id: 'first-navigation' }
    const ownerKey = 'thread:' + owner.id
    const workspace = 'thread:loading'
    const { activeTabId: tabId } = service.session(window, { ownerKey, action: 'open' }, 'panel')
    await service.mount(window, { ownerKey, threadId: owner.id, workspaceId: workspace,
      tabId, agentAccess: true, allowExternal: false, url: URL })
    service.bounds(window, { ownerKey, tabId, x: 0, y: 0, width: 400, height: 300, visible: true })
    const automation = new PreviewAutomation()
    const status = () => automation.run(workspace, { action: 'status' }, () => undefined, owner)
    const url = vi.spyOn(service.activeFor(workspace, owner)!.guest, 'getURL')
    for (const pending of ['', 'about:blank']) {
      url.mockReturnValue(pending)
      const result = await status()
      expect(result).toMatchObject({ availability: 'loading', tabId: null })
      expect(result).not.toHaveProperty('url')
      await expect(automation.assertAccess(workspace, () => undefined, owner)).rejects.toThrow()
    }
    url.mockRestore()
    expect(service.automationAvailability(workspace, owner)).toBe('ready')
    // Simulate the login detector revoking access after the first check, before the result returns.
    vi.spyOn(service.activeFor(workspace, owner)!.guest, 'getTitle').mockImplementationOnce(() => {
      service.setAccess(window, { ownerKey, tabId, agentAccess: false, allowExternal: false })
      return 'Sensitive page'
    })
    const revoked = await status()
    expect(revoked).toMatchObject({ availability: 'access_required', tabId: null })
    expect(revoked).not.toHaveProperty('title')
    expect(revoked).not.toHaveProperty('url')
    await expect(status()).resolves.toMatchObject({ availability: 'access_required' })
  })

  it('retains the document on thread switches, ignores stale leases and releases explicit closes', async () => {
    const service = new BrowserPreviewService()
    const destroy = vi.fn()
    const addChildView = vi.fn((view: WebContentsView) => { view.webContents.close = destroy })
    const target = { ...win, contentView: { ...win.contentView, addChildView } } as never
    const ownerKey = 'thread:keep'
    const tabId = service.session(target, { ownerKey, action: 'open' }, 'panel').activeTabId
    const input = { ownerKey, threadId: 'keep', workspaceId: 'thread:project', tabId, agentAccess: false, allowExternal: false, url: URL }
    const first = await service.mount(target, input)
    service.close(target, { ownerKey, tabId, lease: first.lease })
    expect(destroy).not.toHaveBeenCalled()
    const second = await service.mount(target, input)
    expect(addChildView).toHaveBeenCalledTimes(1)
    expect(second.lease).not.toEqual(first.lease)
    service.close(target, { ownerKey, tabId, lease: first.lease })
    expect(destroy).not.toHaveBeenCalled()
    service.close(target, { ownerKey, tabId })
    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it('keeps only explicitly observed thread documents live across ten switches, then revokes without resurrection', async () => {
    const service = browserPreviewService
    const automation = new PreviewAutomation()
    const workspaceId = 'thread:qa-project'
    const owner = {kind:'thread' as const,id:'observation'}
    const ownerKey = 'thread:' + owner.id
    const tabId = service.session(window,{ownerKey,action:'open'},'panel').activeTabId
    const mount = {ownerKey,tabId,threadId:owner.id,workspaceId,agentAccess:true,allowExternal:false,url:URL}
    const box = {ownerKey,tabId,x:0,y:0,width:420,height:300,visible:true}
    let {lease} = await service.mount(window,mount)
    service.bounds(window,box)
    const guest = service.activeFor(workspaceId,owner)!.guest
    const close = vi.spyOn(guest,'close')
    service.setAccess(window,{...mount,observeBackground:true})
    const read = () => automation.run(workspaceId,{action:'status'},()=>undefined,owner)
    for (let turn=0; turn<10; turn++) {
      service.close(window,{ownerKey,tabId,lease})
      expect(service.activeFor(workspaceId,owner)).toMatchObject({visible:false,guest})
      expect(service.activeFor(workspaceId,{...owner,id:'elsewhere'})).toBeNull()
      expect(service.activeFor('thread:other',owner)).toBeNull()
      await expect(read()).resolves.toMatchObject({availability:'background',tabId})
      await expect(automation.run(workspaceId,{action:'pressKey',key:'Enter'},()=>undefined,owner)).rejects.toThrow(/background/)
      const next = await service.mount(window,mount)
      service.close(window,{ownerKey,tabId,lease})
      lease = next.lease
      service.bounds(window,box)
      expect(service.activeFor(workspaceId,owner)?.guest).toBe(guest)
    }
    await expect(service.mount(window,{...mount,workspaceId:'thread:other'})).rejects.toThrow(/workspace/)
    service.close(window,{ownerKey,tabId,lease})
    service.setAccess(window,{...mount,paused:true})
    expect(service.automationAvailability(workspaceId,owner)).toBe('paused')
    service.setAccess(window,{...mount,paused:false})
    const signal = previewOperations.signal(guest)
    service.revokeAgentAccess({workspaceId})
    expect(signal.aborted).toBe(true)
    await expect(read()).resolves.toMatchObject({availability:'access_required'})
    await service.mount(window,mount)
    expect(service.activeFor(workspaceId,owner)).toBeNull()
    service.close(window,{ownerKey,tabId})
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('requires separate foreground consent for local background fill and revokes it on pause', async () => {
    const { mayFill } = await import('../../electron/main/services/browser-preview/background-access')
    const service = new BrowserPreviewService()
    const workspaceId = 'thread:qa-project'
    const owner = { kind: 'thread' as const, id: 'qa-fill' }
    const ownerKey = 'thread:' + owner.id
    const tabId = service.session(window, { ownerKey, action: 'open' }, 'panel').activeTabId
    const tab = { ownerKey, tabId, agentAccess: true, allowExternal: false }
    const { lease } = await service.mount(window, { ...tab, threadId: owner.id, workspaceId, url: URL })
    service.bounds(window, { ownerKey, tabId, x: 0, y: 0, width: 420, height: 300, visible: true })
    const guest = service.activeFor(workspaceId, owner)!.guest
    const consent = () => service.setAccess(window, { ...tab, allowBackgroundFill: true })
    expect(consent).toThrow()
    expect(() => service.setAccess(window, { ...tab, observeBackground: true, allowBackgroundFill: true })).toThrow()
    service.setAccess(window, { ...tab, observeBackground: true })
    expect(mayFill(guest)).toBe(false)
    vi.spyOn(guest, 'getURL').mockReturnValueOnce('https://example.test/')
    expect(consent).toThrow()
    consent()
    expect(mayFill(guest)).toBe(true)
    service.close(window, { ownerKey, tabId, lease })
    expect(mayFill(guest)).toBe(true)
    expect(consent).toThrow()
    for (let i = 0; i < 10; i++) {
      const before = previewOperations.signal(guest)
      const mounted = await service.mount(window, { ...tab, threadId: owner.id, workspaceId, url: URL })
      service.bounds(window, { ownerKey, tabId, x: 0, y: 0, width: 420, height: 300, visible: true })
      expect(before.aborted).toBe(true)
      expect(mayFill(guest)).toBe(true)
      service.close(window, { ownerKey, tabId, lease: mounted.lease })
      expect(mayFill(guest)).toBe(true)
    }
    service.setAccess(window, { ...tab, paused: true })
    expect(mayFill(guest)).toBe(false)
    service.setAccess(window, { ...tab, paused: false })
    expect(mayFill(guest)).toBe(false)
    service.close(window, { ownerKey, tabId })
  })

  it('bounds five opted-in parked conversations separately and expires them after 15 minutes', async () => {
    vi.useFakeTimers()
    try {
      const service = new BrowserPreviewService()
      const workspaceId = 'thread:parked'
      const destroy = vi.fn()
      const target = {...win,contentView:{...win.contentView,addChildView(view: WebContentsView) { view.webContents.close=destroy }}} as never
      for (let i=0; i<5; i++) {
        const threadId='live-'+i
        const ownerKey='thread:'+threadId
        const tabId=service.session(target,{ownerKey,action:'open'},'panel').activeTabId
        const tab={ownerKey,tabId,agentAccess:true,allowExternal:false}
        const {lease}=await service.mount(target,{...tab,threadId,workspaceId,url:URL})
        service.bounds(target,{ownerKey,tabId,x:0,y:0,width:420,height:300,visible:true})
        service.setAccess(target,{...tab,observeBackground:true})
        service.close(target,{ownerKey,tabId,lease})
      }
      vi.advanceTimersByTime(11*60_000)
      expect(destroy).not.toHaveBeenCalled()
      for (let i=0; i<5; i++) expect(service.automationAvailability(workspaceId,{kind:'thread',id:'live-'+i})).toBe('background')
      vi.advanceTimersByTime(4*60_000)
      expect(destroy).toHaveBeenCalledTimes(5)
    } finally { vi.useRealTimers() }
  })

  it('evicts the oldest hidden page and expires remaining leases', async () => {
    vi.useFakeTimers()
    try {
      const service = new BrowserPreviewService()
      const destroy = vi.fn()
      const target = { ...win, contentView: { ...win.contentView, addChildView(view: WebContentsView) { view.webContents.close = destroy } } } as never
      for (let i = 0; i < 5; i++) {
        const ownerKey = 'thread:keep' + i
        const tabId = service.session(target, { ownerKey, action: 'open' }, 'panel').activeTabId
        const { lease } = await service.mount(target, { ownerKey, threadId: 'keep' + i, workspaceId: 'thread:project', tabId, agentAccess: false, allowExternal: false, url: URL })
        service.close(target, { ownerKey, tabId, lease })
      }
      expect(destroy).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(600000)
      expect(destroy).toHaveBeenCalledTimes(5)
    } finally { vi.useRealTimers() }
  })

  it('reports an authorized empty tab without closing or disclosing the previous page', async () => {
    const service = browserPreviewService
    const owner = { kind: 'thread' as const, id: 'empty-tab' }
    const ownerKey = 'thread:' + owner.id
    const workspace = 'thread:project'
    const initial = service.session(window, { ownerKey, action: 'open' }, 'panel')
    const tabId = initial.activeTabId
    await service.mount(window, { ownerKey, threadId: owner.id, workspaceId: workspace,
      tabId, agentAccess: true, allowExternal: false, url: URL })
    service.bounds(window, { ownerKey, tabId, x: 0, y: 0, width: 400, height: 300, visible: true })
    const automation = new PreviewAutomation()
    const status = () => automation.run(workspace, { action: 'status' }, () => undefined, owner)
    const result = await automation.run(workspace, { action: 'newTab' }, () => undefined, owner)
    const blank = service.tabsFor(window, ownerKey).find(tab => tab.active)!
    expect(blank.id).not.toEqual(tabId)
    expect(result).toMatchObject({ tabId: blank.id, dispatched: true })
    const state = await status()
    expect(state).toMatchObject({ availability: 'blank', tabId: blank.id, next: expect.stringContaining('selectTab') })
    expect(JSON.stringify(state)).not.toContain(URL)
    rendererSaysOn = false
    await expect(status()).resolves.toMatchObject({ availability: 'closed', tabId: null })
    rendererSaysOn = true
    await automation.run(workspace, { action: 'selectTab', tabId }, () => undefined, owner)
    expect(service.tabsFor(window, ownerKey).find(tab => tab.active)?.id).toBe(tabId)
    service.bounds(window, { ownerKey, tabId, x: 0, y: 0, width: 400, height: 300, visible: true })
    await automation.run(workspace, { action: 'selectTab', tabId: blank.id }, () => undefined, owner)
    await expect(automation.run(workspace, { action: 'closeTab', tabId: blank.id },
      () => ({ access: 'full-access', rootPath: '/project' }), owner)).resolves.toMatchObject({ dispatched: true })
    expect(service.tabsFor(window, ownerKey).some(tab => tab.id === blank.id)).toBe(false)
    expect(service.tabsFor(window, ownerKey).find(tab => tab.active)?.id).toBe(tabId)
  })

  it('isolates native visibility, background consent and stale operations across two windows', async () => {
    const { BrowserWindow } = await import('electron')
    const ownerKey = 'native-window-test'
    const service = browserPreviewService
    const automation = new PreviewAutomation()
    const create = async (id: number) => {
      let minimized = false
      const events = new Map<string, () => void>()
      const target = {...win,id,isMinimized:()=>minimized,isVisible:()=>true,
        on:(name:string,fn:()=>void)=>events.set(name,fn),
        once:(name:string,fn:()=>void)=>events.set(name,fn)} as never
      const tabId = service.session(target,{ownerKey,action:'open'},'panel').activeTabId
      const input = {ownerKey,tabId,agentAccess:true,allowExternal:false}
      await service.mount(target,{...input,workspaceId:ownerKey,url:URL})
      service.bounds(target,{ownerKey,tabId,x:0,y:0,width:400,height:300,visible:true})
      return {target,tabId,input,close:()=>events.get('closed')!(),minimize:(value:boolean)=>{
        minimized = value
        events.get(value?'minimize':'restore')!()
      }}
    }
    const first = await create(41)
    const second = await create(42)
    const windows = vi.spyOn(BrowserWindow,'getAllWindows').mockReturnValue([first.target,second.target])
    const run = (action:string) => automation.run(ownerKey,{action} as never,()=>undefined)
    try {
      expect(service.activeFor(ownerKey)).toBeNull()
      await expect(run('newTab')).rejects.toThrow(/ambiguous/)
      first.minimize(true)
      const active = service.activeFor(ownerKey)!
      expect(active.tabId).toBe(second.tabId)
      await expect(run('tabs')).resolves.toMatchObject({tabs:[{id:second.tabId}]})
      const signal = previewOperations.signal(active.guest)
      second.minimize(true)
      expect(signal.aborted).toBe(true)
      expect(service.activeFor(ownerKey)).toBeNull()
      await expect(run('newTab')).rejects.toThrow()
      await expect(service.captureClipboard(second.target,second.input)).rejects.toThrow(/visible/)
      expect(()=>service.setAccess(first.target,{...first.input,observeBackground:true})).toThrow()
      second.minimize(false)
      service.setAccess(second.target,{...second.input,observeBackground:true})
      first.close()
      second.minimize(true)
      expect(service.activeFor(ownerKey)).toMatchObject({visible:false,tabId:second.tabId})
      await expect(automation.assertAccess(ownerKey,()=>undefined)).resolves.toBeUndefined()
      await expect(run('newTab')).rejects.toThrow()
      const read = previewOperations.signal(active.guest)
      second.minimize(false)
      expect(read.aborted).toBe(true)
      expect(service.activeFor(ownerKey)?.visible).toBe(true)
      second.minimize(true)
      service.setAccess(second.target,{...second.input,observeBackground:false})
      await expect(automation.assertAccess(ownerKey,()=>undefined)).rejects.toThrow(/background/)
      expect(service.tabsFor(second.target,ownerKey)).toHaveLength(1)
    } finally {
      windows.mockRestore()
      first.close()
      second.close()
    }
  })

  it('ends pending work and closes all native pages owned by a closed window only', async () => {
    const service = new BrowserPreviewService()
    const guests: WebContentsView['webContents'][] = []
    const closed: Array<() => void> = []
    const makeWindow = (id: number) => ({
      ...win, id, once: (_: string, cb: () => void) => closed.push(cb),
      contentView: { addChildView: (view: WebContentsView) => guests.push(view.webContents) }
    }) as never
    const first = makeWindow(20)
    const second = makeWindow(21)
    for (const target of [first, first, second]) {
      const tabId = service.session(target, { ownerKey: OWNER, action: 'new' }).activeTabId
      await service.mount(target, { ownerKey: OWNER, workspaceId: OWNER, tabId, url: URL, allowExternal: false, agentAccess: false })
    }
    const signals = guests.map(guest => previewOperations.signal(guest))
    const calls = guests.map(guest => vi.spyOn(guest, 'close'))
    closed[0]()
    expect(calls.map(fn => fn.mock.calls.length)).toEqual([1, 1, 0])
    expect(signals.map(signal => signal.aborted)).toEqual([true, true, false])
    closed[1]()
    expect(calls.map(fn => fn.mock.calls.length)).toEqual([1, 1, 1])
  })

  it('closes the orphaned guest on a shell renderer crash and requires explicit recovery', async () => {
    const service = new BrowserPreviewService()
    const closeGuest = vi.fn()
    const listeners = new Map<string, () => void>()
    const target = {
      ...win, webContents: { ...win.webContents, on: (name: string, cb: () => void) => listeners.set(name, cb) },
      contentView: { ...win.contentView, addChildView(view: WebContentsView) { view.webContents.close = closeGuest } }
    } as never
    const open = () => service.session(target, { ownerKey: OWNER, action: 'open' }, 'panel')
    const tabId = open().activeTabId
    const input = { ownerKey: OWNER, workspaceId: OWNER, tabId, url: URL + 'reset/private?code=secret#access', allowExternal: false, agentAccess: true }
    await service.mount(target, input)
    expect(open().agentAccess).toBe(true)
    listeners.get('render-process-gone')?.()
    expect(closeGuest).toHaveBeenCalledTimes(1)
    expect(open()).toMatchObject({ agentAccess: false, tabs: [{ id: tabId, error: 'renderer_gone', loading: false,
      title: 'localhost:5173', url: URL, canGoBack: false, canGoForward: false }] })
    expect(JSON.stringify(open())).not.toContain('secret')
    await expect(service.mount(target, input)).rejects.toThrow(/explicit navigation/)
    const next = service.session(target, { ownerKey: OWNER, action: 'navigate', tabId, url: URL }, 'panel')
    expect(next.activeTabId).not.toBe(tabId)
    await service.mount(target, { ...input, url: URL, tabId: next.activeTabId })
    expect(open().agentAccess).toBe(false)
  })

  it('a late position update cannot reveal a crashed document or its callback URL', async () => {
    const service = new BrowserPreviewService()
    const events = new Map<string, (...args: unknown[]) => void>()
    const visible = vi.fn()
    const target = { ...win, contentView: { ...win.contentView, addChildView(view: WebContentsView) {
      view.setVisible = visible
      Object.assign(view.webContents, { on: (name: string, callback: () => void) => events.set(name,callback) })
    } } } as never
    const tabId = service.session(target, { ownerKey: OWNER, action: 'open' }, 'panel').activeTabId
    await service.mount(target, { ownerKey: OWNER, workspaceId: OWNER, tabId,
      url: URL + 'callback/private?code=secret#token', agentAccess: true, allowExternal: false })
    const bounds = { ownerKey: OWNER, tabId, x: 0, y: 0, width: 400, height: 300, visible: true }
    service.bounds(target, { ...bounds, sequence: 1 })
    expect(visible).toHaveBeenLastCalledWith(true)
    events.get('page-title-updated')!({}, 'Private title')
    events.get('render-process-gone')!()
    service.bounds(target, { ...bounds, sequence: 2 })
    events.get('page-title-updated')!({}, 'Late title')
    expect(visible).toHaveBeenLastCalledWith(false)
    expect(service.hasAgentAccess(target,OWNER)).toBe(false)
    expect(service.tabsFor(target,OWNER)).toMatchObject([{ url: URL, title: 'localhost:5173', loading: false }])
  })

  it('returns the mount lease before navigation finishes and ignores late failures after disposal', async () => {
    const service = new BrowserPreviewService()
    let fail!: (error: Error) => void
    const loading = new Promise<void>((_, reject) => { fail = reject })
    const closeGuest = vi.fn()
    const target = { ...win, contentView: { ...win.contentView, addChildView(view: WebContentsView) {
      view.webContents.loadURL = () => loading
      view.webContents.close = closeGuest
    } } } as never
    const tabId = service.session(target, { ownerKey: OWNER, action: 'open' }).activeTabId
    const mount = service.mount(target, { ownerKey: OWNER, workspaceId: OWNER, tabId, url: URL + 'slow', allowExternal: false, agentAccess: false })
    const result = await Promise.race([mount, new Promise<null>(resolve => setTimeout(() => resolve(null), 50))])
    if (result) service.close(target, { ownerKey: OWNER, tabId, lease: result.lease })
    const count = sent.length
    fail(new Error('aborted'))
    await mount
    expect(closeGuest).toHaveBeenCalledTimes(1)
    expect(sent).toHaveLength(count)
  })

  it('keeps one close listener per window and releases only sessions no other window owns', () => {
    const service = new BrowserPreviewService()
    const callbacks: Array<() => void> = []
    const makeWindow = (id: number) => ({
      ...win, id, once: (name: string, callback: () => void) => {
        if (name === 'closed') callbacks.push(callback)
      }
    }) as never
    const first = makeWindow(10)
    const second = makeWindow(11)
    const open = (target: typeof window, ownerKey: string) => service.session(target, { ownerKey, action: 'open' })
    const initial = Array.from({length: 24}, (_, index) => open(first, 'thread:' + index))
    const shared = open(second, 'thread:0')
    expect(callbacks).toHaveLength(2)
    callbacks[0]()
    expect(open(second, 'thread:0').activeTabId).toBe(shared.activeTabId)
    expect(service.sessionId('thread:0')).toBe(initial[0].sessionId)
    expect(service.sessionId('thread:1')).not.toBe(initial[1].sessionId)
    callbacks[1]()
    expect(service.sessionId('thread:0')).not.toBe(shared.sessionId)
  })

  it('scopes a dev server hint to the originating tab and drops it after manual navigation', () => {
    const service=new BrowserPreviewService()
    const ownerKey='thread:alpha'
    const tabId=service.session(window,{ownerKey,action:'open'},'panel').activeTabId
    const nav = {ownerKey,action:'navigate' as const,tabId,url:URL,fromDevServer:true}
    service.session(window,nav,'panel')
    expect(service.isServerTab(window,ownerKey,tabId,URL+'route')).toBe(true)
    expect(service.isServerTab(window,ownerKey,tabId,'http://localhost:5200')).toBe(false)
    expect(service.isServerTab(window,'thread:beta',tabId,URL)).toBe(false)
    service.session(window,{ownerKey,action:'new'},'panel')
    expect(service.isServerTab(window,ownerKey,tabId,URL)).toBe(false)
    service.session(window,{ownerKey,action:'select',tabId},'panel')
    service.session(window,{...nav,fromDevServer:undefined},'panel')
    expect(service.isServerTab(window,ownerKey,tabId,URL)).toBe(false)
  })

  it('reopens only saved origins after restart, preserving the live toggle without replacing a page', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oxe-site-restart-'))
    const {app} = await import('electron')
    const getPath = vi.spyOn(app,'getPath').mockReturnValue(dir)
    try {
      const ownerKey = OWNER
      const workspaceId = OWNER
      const first = new BrowserPreviewService()
      const tabId = first.session(window,{ownerKey,action:'open'},'panel').activeTabId
      const input = {ownerKey,tabId,origin:URL.slice(0,-1),action:'savedSite' as const,operation:'save' as const}
      await expect(first.savedSite(window,input)).rejects.toThrow()
      await first.profile(window,{ownerKey,workspaceId,tabId,choice:'saved'})
      await first.mount(window,{ownerKey,workspaceId,tabId,url:URL,allowExternal:false,agentAccess:false})
      await expect(first.savedSite(window,{...input,origin:'https://other.test'})).rejects.toThrow()
      await expect(first.savedSite(window,{...input,ownerKey:'other'})).rejects.toThrow()
      await expect(first.savedSite(window,{...input,tabId:'stale'})).rejects.toThrow()
      expect((await first.savedSite(window,input)).savedOrigins).toEqual([input.origin])
      const { RoutineSites } = await import('../../electron/main/services/browser-preview/routine-sites')
      const prefs = new RoutineSites(dir,workspaceId,ownerKey)
      await prefs.load()
      const external = 'https://example.test'
      await prefs.saveOrigin(external,true)
      const next = new BrowserPreviewService()
      const blank = next.session(window,{ownerKey,action:'open'},'panel')
      expect(blank.savedOrigins).toBeUndefined()
      const reopen = {...input,tabId:blank.activeTabId,operation:'reopen' as const}
      const saved = await next.profile(window,{ownerKey,workspaceId,tabId:reopen.tabId,choice:'saved'})
      expect(saved.tabs[0].url).toBeNull()
      expect(saved.savedOrigins).toEqual([input.origin,external])
      await expect(next.savedSite(window,{...reopen,origin:'https://other.test'})).rejects.toThrow()
      next.setAccess(window,{ownerKey,tabId:reopen.tabId,agentAccess:true,grant:true,allowExternal:false})
      expect(next.hasAgentAccess(window,ownerKey)).toBe(true)
      await expect(next.savedSite(window,{...reopen,origin:external})).rejects.toThrow(/External/)
      expect(next.hasAgentAccess(window,ownerKey)).toBe(true)
      const opened = await next.savedSite(window,reopen)
      expect(opened).toMatchObject({agentAccess:true,tabs:[{id:reopen.tabId,url:URL}]})
      const second = await next.savedSite(window,reopen)
      expect(second.tabs).toHaveLength(2)
      expect(second.activeTabId).not.toBe(reopen.tabId)
      const active = {...reopen,tabId:second.activeTabId}
      await next.savedSite(window,{...active,operation:'forget'})
      await expect(next.savedSite(window,active)).rejects.toThrow()
    } finally {
      getPath.mockRestore()
      await rm(dir,{recursive:true,force:true})
    }
  })

  it('keeps the active toggle across profile selection and honors explicit revocation', async () => {
    const service = new BrowserPreviewService()
    const ownerKey = OWNER, workspaceId = OWNER
    const tabId = service.session(window,{ownerKey,action:'open'},'panel').activeTabId
    const input = {ownerKey,workspaceId,tabId,choice:'saved' as const}
    await expect(service.profile(window,{...input,slot:'other' as never})).rejects.toThrow()
    expect(await service.profile(window,{...input,slot:'admin'})).toMatchObject({profileSlot:'admin',agentAccess:true})
    const allow = {ownerKey,tabId,agentAccess:true,allowExternal:false,grant:true,mode:'autonomous' as const}
    service.setAccess(window,{ownerKey,tabId,agentAccess:false,allowExternal:false})
    expect(await service.profile(window,{...input,slot:'reseller'})).toMatchObject({profileSlot:'reseller',agentAccess:false})
    const mount = () => service.mount(window,{ownerKey,workspaceId,tabId,url:URL,allowExternal:false,agentAccess:false})
    await mount()
    expect(service.hasAgentAccess(window,ownerKey)).toBe(false)
    service.setAccess(window,allow)
    await mount()
    expect(service.hasAgentAccess(window,ownerKey)).toBe(true)
    service.revokeAgentAccess({ownerKey})
    await mount()
    expect(service.hasAgentAccess(window,ownerKey)).toBe(false)
    await expect(service.profile(window,input)).rejects.toThrow()
  })

  it('requires a clean panel for saved profiles and defaults to enabled', async()=>{
    const service=new BrowserPreviewService()
    const ownerKey=OWNER
    const tabId=service.session(window,{ownerKey,action:'open'},'panel').activeTabId
    const option={ownerKey,workspaceId:ownerKey,tabId,choice:'saved' as const}
    await expect(service.profile(window,{...option,workspaceId:'other'})).rejects.toThrow()
    expect(await service.profile(window,option)).toMatchObject({savedProfile:true,agentAccess:true})
    expect(service.hasAgentAccess(window,ownerKey)).toBe(true)
    await service.profile(window,{...option,choice:'temporary'})
    expect(service.session(window,{ownerKey,action:'open'}).savedProfile).toBeUndefined()
    service.session(window,{ownerKey,action:'new'})
    await expect(service.profile(window,option)).rejects.toThrow()
  })

  it('requires manual access after a delayed login and drops stale observations across tab switches', async () => {
    const service = new BrowserPreviewService()
    const events = new Map<string, () => void>()
    const pending: Array<(login: boolean) => void> = []
    let guest!: WebContentsView['webContents']
    const target = { ...win, contentView: { ...win.contentView, addChildView(view: WebContentsView) {
      guest = view.webContents
      Object.assign(guest, {
        on: (name: string, cb: () => void) => events.set(name, cb),
        executeJavaScriptInIsolatedWorld: async (_id: number, [{ code }]: Array<{code:string}>) =>
          code.includes('MutationObserver') ? new Promise<boolean>(resolve => pending.push(resolve)) : undefined
      })
    } } } as never
    const open = () => service.session(target, { ownerKey: OWNER, action: 'open' }, 'panel')
    const tabId = open().activeTabId
    const access = { ownerKey: OWNER, tabId, agentAccess: true, allowExternal: false }
    await service.mount(target, { ...access, workspaceId: OWNER, url: URL })
    events.get('dom-ready')!()
    service.session(target,{ ownerKey: OWNER, action: 'new' })
    service.session(target,{ ownerKey: OWNER, action: 'select', tabId })
    expect(pending).toHaveLength(2)
    pending[0](true)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(open().agentAccess).toBe(true)
    service.bounds(target, { ownerKey: OWNER, tabId, x: 0, y: 0, width: 400, height: 300, visible: true })
    service.setAccess(target, { ...access, observeBackground: true })
    const signal = previewOperations.signal(guest)
    pending[1](true)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(signal.aborted).toBe(true)
    expect(service.allowsBackground(target,OWNER)).toBe(false)
    expect(service.activeFor(OWNER)).toBeNull()
    expect(sent).toContainEqual(['browser-preview:event', expect.objectContaining({ type: 'login', tabId })])
    expect(service.setAccess(target,access).agentAccess).toBe(false)
    expect(service.setAccess(target,{ ...access, grant: true }).agentAccess).toBe(true)
    expect(pending).toHaveLength(3)
    pending[2](false)
  })

  it('keeps the same operation across an approval sheet but cancels it when switching workspaces', async () => {
    const service = new BrowserPreviewService()
    const tabId = await openTab(service,'open',false)
    service.setAccess(window,{ownerKey:OWNER,tabId,agentAccess:true,allowExternal:false,grant:true})
    const guest = service.activeFor(OWNER)!.guest
    const pending = previewOperations.signal(guest)
    const box = {ownerKey:OWNER,tabId,x:0,y:0,width:400,height:300}
    service.bounds(window,{...box,visible:false})
    expect(service.activeFor(OWNER)).toBeNull()
    service.bounds(window,{...box,visible:true})
    expect(service.activeFor(OWNER)?.guest).toBe(guest)
    expect(pending.aborted).toBe(false)
    service.bounds(window,{...box,visible:false,backgroundActive:true})
    expect(pending.aborted).toBe(true)
    const hidden = previewOperations.signal(guest)
    service.bounds(window,{...box,visible:true})
    expect(hidden.aborted).toBe(true)
  })

  it('requires explicit background consent and removes it at End',async()=>{
    const service=new BrowserPreviewService()
    const tabId=await openTab(service,'open',false)
    const input={ownerKey:OWNER,tabId,agentAccess:true,allowExternal:false}
    expect(()=>service.setAccess(window,{...input,observeBackground:true})).toThrow()
    service.setAccess(window,{...input,grant:true})
    expect(service.allowsBackground(window,OWNER)).toBe(false)
    service.setAccess(window,{...input,observeBackground:true})
    expect(service.allowsBackground(window,OWNER)).toBe(true)
    service.setAccess(window,{...input,agentAccess:false})
    service.setAccess(window,{...input,grant:true})
    expect(service.allowsBackground(window,OWNER)).toBe(false)
  })

  it('changes the mode only with an active grant and keeps manual control after revocation', async()=>{
    const service=new BrowserPreviewService()
    const tabId=await openTab(service,'open',false)
    const input={ownerKey:OWNER,tabId,agentAccess:true,allowExternal:false}
    expect(()=>service.setAccess(window,{...input,mode:'autonomous'})).toThrow()
    service.setAccess(window,{...input,grant:true,mode:'assisted'})
    expect(service.isAssisted(window,OWNER)).toBe(true)
    expect(service.session(window,{ownerKey:OWNER,action:'open'}).mode).toBe('assisted')
    expect(()=>service.setAccess(window,{...input,mode:'autonomous',paused:true})).toThrow()
    service.setAccess(window,{...input,mode:'autonomous'})
    expect(service.isAssisted(window,OWNER)).toBe(false)
    service.setAccess(window,{...input,agentAccess:false})
    expect(()=>service.setAccess(window,{...input,mode:'assisted'})).toThrow()
    expect(service.hasAgentAccess(window,OWNER)).toBe(false)
  })

  it('lists pages through IPC without creating a session or changing background access and revocation', async () => {
    const { registerBrowserPreviewIpc } = await import('../../electron/main/ipc/browser-preview.ipc')
    const { IPC_CHANNELS } = await import('../../shared/types/ipc')
    registerBrowserPreviewIpc()
    const channels = IPC_CHANNELS.browserPreview
    const invoke = (channel: string, input: unknown) => handlers.get(channel)!({ sender: win.webContents }, input)
    const ownerKey = 'thread:outputs'
    const saved = {ownerKey,tabId:'a',action:'savedSite',operation:'save',origin:'https://example.test'}
    for (const invalid of [{origin:URL+'?token=x'},{origin:'file:///tmp'},{operation:'grant'},{tabId:null}]) {
      await expect(async () => invoke(channels.session,{...saved,...invalid})).rejects.toThrow()
    }
    const active = () => browserPreviewService.activeFor('ws-outputs', { kind: 'thread', id: 'outputs' })
    const read = () => invoke(channels.listTabs, { ownerKey })
    const open = () => invoke(channels.session, { ownerKey, action: 'open' })
    const service = browserPreviewService

    await expect(invoke(channels.listTabs, { ownerKey: ' ' })).rejects.toThrow()
    await expect(invoke(channels.listTabs, { ownerKey, action: 'open', grant: true })).resolves.toEqual([])
    await expect(read()).resolves.toEqual([])
    expect(service.tabsFor(window, ownerKey)).toEqual([])
    expect(service.hasAgentAccess(window, ownerKey)).toBe(false)
    expect(sent).toHaveLength(0)

    await expect(open()).resolves.toMatchObject({ agentAccess: true, allowExternal: true })
    await expect(read()).resolves.toEqual([])
    const tabId = service.tabsFor(window, ownerKey)[0].id
    await service.mount(window, { ownerKey, threadId: 'outputs', workspaceId: 'ws-outputs', tabId, url: URL, agentAccess: true, allowExternal: true })
    service.bounds(window, { ownerKey, tabId, x: 0, y: 0, width: 0, height: 0, visible: false, backgroundActive: true })
    expect(active()?.tabId).toBe(tabId)
    sent.length = 0
    await expect(read()).resolves.toEqual([{ id: tabId, url: URL }])
    expect(active()?.tabId).toBe(tabId)
    expect(sent).toHaveLength(0)

    expect(service.revokeAgentAccess({ ownerKey })).toBe(1)
    await expect(read()).resolves.toEqual([{ id: tabId, url: URL }])
    expect(active()).toBeNull()
    await expect(open()).resolves.toMatchObject({ agentAccess: false })
  })

  it('starts the Browser panel with both switches on and respects subsequent opt-outs', async () => {
    const service = new BrowserPreviewService()
    const open = () => service.session(window, { ownerKey: OWNER, action: 'open' }, 'panel')
    const first = open()
    expect(first).toMatchObject({ agentAccess: true, allowExternal: true })
    const tabId = await openTab(service, 'open', true)
    expect(service.activeFor(OWNER)?.tabId).toBe(tabId)
    service.setAccess(window, { ownerKey: OWNER, tabId, agentAccess: false, allowExternal: false })
    expect(open()).toMatchObject({ agentAccess: false, allowExternal: false })
    expect(service.loadState(OWNER, 'https://example.org/')).toBe('failed')
    rendererResync(service, true)
    expect(service.activeFor(OWNER)).toBeNull()
    expect(service.session(window, { ownerKey: 'thread:other', action: 'open' }, 'panel').agentAccess).toBe(true)
    expect(open().agentAccess).toBe(false)
  })

  it('does not restore default access after revocation or grant it to an internal tab creation', () => {
    const service = new BrowserPreviewService()
    const input = { ownerKey: OWNER, action: 'open' as const }
    service.session(window, input, 'panel')
    expect(service.revokeAgentAccess({ workspaceId: OWNER })).toBe(1)
    expect(service.session(window, input, 'panel').agentAccess).toBe(false)
    expect(service.session(window, { ownerKey: 'internal', action: 'new' }).agentAccess).toBe(false)
  })

  it('the window cannot turn access on by itself: only the person\'s grant does', async () => {
    const service = new BrowserPreviewService()
    const tab = await openTab(service, 'open', true)
    expect(service.hasAgentAccess(window, OWNER)).toBe(false)
    expect(service.activeFor(OWNER)).toBeNull()
    expect(service.setAccess(window, { ownerKey: OWNER, tabId: tab, agentAccess: true, allowExternal: false })).toEqual({ agentAccess: false })
    expect(service.setAccess(window, { ownerKey: OWNER, tabId: tab, agentAccess: true, allowExternal: false, grant: true })).toEqual({ agentAccess: true })
    expect(service.activeFor(OWNER)?.tabId).toBe(tab)
    // Turning it off from the window always applies.
    expect(service.setAccess(window, { ownerKey: OWNER, tabId: tab, agentAccess: false, allowExternal: false })).toEqual({ agentAccess: false })
    expect(service.activeFor(OWNER)).toBeNull()
  })

  it('a revoke reaches an owner with no open tab, so reopening the panel does not bring access back (review M1)', async () => {
    const service = new BrowserPreviewService()
    const tab = await openTab(service, 'open', true)
    service.setAccess(window, { ownerKey: OWNER, tabId: tab, agentAccess: true, allowExternal: false, grant: true })
    service.session(window, { ownerKey: OWNER, action: 'close', tabId: tab })
    expect(service.revokeAgentAccess({ workspaceId: OWNER })).toBe(1)
    // The panel opens again with the window's "on" still set, mounting a tab and re-sending.
    const reopened = await openTab(service, 'new', true)
    rendererResync(service, true)
    expect(service.hasAgentAccess(window, OWNER)).toBe(false)
    expect(service.activeFor(OWNER)).toBeNull()
    expect(service.setAccess(window, { ownerKey: OWNER, tabId: reopened, agentAccess: true, allowExternal: false })).toEqual({ agentAccess: false })
  })

  it('a grant made before any tab mounted is cleared by a workspace revoke (its workspace is not known yet)', () => {
    const service = new BrowserPreviewService()
    service.session(window, { ownerKey: 'thread:t1', action: 'open' })
    service.setAccess(window, { ownerKey: 'thread:t1', tabId: '00000000-0000-0000-0000-000000000000', agentAccess: true, allowExternal: false, grant: true })
    expect(service.hasAgentAccess(window, 'thread:t1')).toBe(true)
    expect(service.revokeAgentAccess({ workspaceId: OWNER })).toBe(1)
    expect(service.hasAgentAccess(window, 'thread:t1')).toBe(false)
  })

  it('a revoke from main holds through tab changes and the window\'s re-sends, until the person grants again', async () => {
    const service = browserPreviewService
    const first = await openTab(service, 'open', true)
    service.setAccess(window, { ownerKey: OWNER, tabId: first, agentAccess: true, allowExternal: false, grant: true })
    const automation = new PreviewAutomation()
    expect(await automation.run(OWNER, { action: 'tabs' } as never, () => undefined)).toMatchObject({ tabs: [{ id: first }] })

    expect(service.revokeAgentAccess({ workspaceId: OWNER })).toBe(1)
    // The window is told, so its toggle shows off.
    expect(sent).toContainEqual(['browser-preview:event', expect.objectContaining({ ownerKey: OWNER, type: 'access', agentAccess: false })])

    // The tab list changes (a new tab, mounted with the window's stale "on"), and the window re-sends its state.
    const second = await openTab(service, 'new', true)
    rendererResync(service, true)
    expect(service.hasAgentAccess(window, OWNER)).toBe(false)
    expect(service.activeFor(OWNER)).toBeNull()
    await expect(automation.run(OWNER, { action: 'tabs' } as never, () => undefined)).rejects.toThrow('enable Agent documentation access')
    await expect(automation.assertAccess(OWNER, () => undefined)).rejects.toThrow('enable Agent documentation access')

    // The person turns it on again: the next call runs.
    service.setAccess(window, { ownerKey: OWNER, tabId: second, agentAccess: true, allowExternal: false, grant: true })
    expect(await automation.run(OWNER, { action: 'tabs' } as never, () => undefined)).toMatchObject({ tabs: [{ id: first }, { id: second }] })
    expect(service.activeFor(OWNER)?.tabId).toBe(second)
  })
})

describe('OXE-442 · per-owner preview access and settings survive tab close and chat switches', () => {
  beforeEach(() => { sent.length = 0 })

  it('preserves agentAccess, allowExternal, autoVerify, zoom, and device across close/reopen while isolating other chats', async () => {
    const service = new BrowserPreviewService()
    const threadA = 'thread:chat-a'
    const threadB = 'thread:chat-b'
    const stateA = service.session(window, { ownerKey: threadA, action: 'open' })
    const tabA = stateA.activeTabId
    await service.mount(window, { ownerKey: threadA, workspaceId: OWNER, threadId: 'chat-a', tabId: tabA, url: 'https://example.com/', allowExternal: true, agentAccess: false })
    service.bounds(window, { ownerKey: threadA, tabId: tabA, x: 0, y: 0, width: 400, height: 300, visible: true })
    expect(service.setAccess(window, { ownerKey: threadA, tabId: tabA, agentAccess: true, allowExternal: true, autoVerify: false, grant: true })).toEqual({ agentAccess: true })
    service.setZoom(window, { ownerKey: threadA, tabId: tabA, zoom: 120 })
    await service.setDevice(window, { ownerKey: threadA, tabId: tabA, deviceId: 'pixel-8', rotated: true })

    // Switching away unmounts NativePreviewHost and closes the live WebContentsView, keeping session state.
    service.close(window, { ownerKey: threadA, tabId: tabA })
    expect(service.activeFor(OWNER, { kind: 'thread', id: 'chat-a' })).toBeNull()

    // Another chat starts clean and never inherits Thread A's grants or display settings.
    const openedB = service.session(window, { ownerKey: threadB, action: 'open' })
    expect(openedB.agentAccess).toBe(false)
    expect(openedB.allowExternal).toBe(false)
    expect(openedB.autoVerify).toBeUndefined()
    expect(openedB.zoom).toBeUndefined()
    expect(openedB.deviceId).toBeUndefined()

    // Returning to Thread A returns all persisted settings from main.
    const reopenedA = service.session(window, { ownerKey: threadA, action: 'open' })
    expect(reopenedA.agentAccess).toBe(true)
    expect(reopenedA.allowExternal).toBe(true)
    expect(reopenedA.autoVerify).toBe(false)
    expect(reopenedA.zoom).toBe(120)
    expect(reopenedA.deviceId).toBe('pixel-8')
    expect(reopenedA.rotated).toBe(true)

    // Remounting Thread A with its hydrated settings keeps access and respects saved autoVerify=false.
    await service.mount(window, { ownerKey: threadA, workspaceId: OWNER, threadId: 'chat-a', tabId: tabA, url: URL, allowExternal: true, agentAccess: true })
    service.bounds(window, { ownerKey: threadA, tabId: tabA, x: 0, y: 0, width: 400, height: 300, visible: true })
    expect(service.hasAgentAccess(window, threadA)).toBe(true)
    expect(service.activeFor(OWNER, { kind: 'thread', id: 'chat-a' })).toMatchObject({ tabId: tabA, external: true })
    expect(service.autoVerifyNote('chat-a')).toBeNull()

    // Turning autoVerify back on updates both tab and ownerSettings.
    expect(service.setAccess(window, { ownerKey: threadA, tabId: tabA, agentAccess: true, allowExternal: true, autoVerify: true })).toEqual({ agentAccess: true })
    expect(service.autoVerifyNote('chat-a')).toContain('http://localhost:5173/')
    expect(service.session(window, { ownerKey: threadA, action: 'open' }).autoVerify).toBe(true)
  })

  it('T43: revoking agent access while away makes session(open) report agentAccess=false while keeping non-grant settings', async () => {
    const service = new BrowserPreviewService()
    const threadA = 'thread:chat-revoke'
    const tabA = service.session(window, { ownerKey: threadA, action: 'open' }).activeTabId
    await service.mount(window, { ownerKey: threadA, workspaceId: OWNER, threadId: 'chat-revoke', tabId: tabA, url: 'https://example.com/', allowExternal: true, agentAccess: false })
    service.setAccess(window, { ownerKey: threadA, tabId: tabA, agentAccess: true, allowExternal: true, grant: true })
    service.close(window, { ownerKey: threadA, tabId: tabA })

    expect(service.revokeAgentAccess({ ownerKey: threadA })).toBe(1)

    const reopened = service.session(window, { ownerKey: threadA, action: 'open' })
    expect(reopened.agentAccess).toBe(false)
    expect(reopened.allowExternal).toBe(true)
    expect(service.setAccess(window, { ownerKey: threadA, tabId: tabA, agentAccess: true, allowExternal: true })).toEqual({ agentAccess: false })
    expect(service.hasAgentAccess(window, threadA)).toBe(false)
  })

  it('persists allowExternal, autoVerify, zoom, and device even before any URL mounts, while still refusing ungranted agentAccess (T43)', async () => {
    const service = new BrowserPreviewService()
    const threadPre = 'thread:chat-pre'
    const tabId = service.session(window, { ownerKey: threadPre, action: 'open' }).activeTabId

    // No tab mounted yet: settings save, but agentAccess cannot be raised without grant:true.
    expect(service.setAccess(window, { ownerKey: threadPre, tabId, agentAccess: true, allowExternal: true, autoVerify: false })).toEqual({ agentAccess: false })
    service.setZoom(window, { ownerKey: threadPre, tabId, zoom: 130 })
    await service.setDevice(window, { ownerKey: threadPre, tabId, deviceId: 'iphone-15', rotated: false })

    const reopened = service.session(window, { ownerKey: threadPre, action: 'open' })
    expect(reopened.agentAccess).toBe(false)
    expect(reopened.allowExternal).toBe(true)
    expect(reopened.autoVerify).toBe(false)
    expect(reopened.zoom).toBe(130)
    expect(reopened.deviceId).toBe('iphone-15')
    expect(reopened.rotated).toBe(false)
  })
})
